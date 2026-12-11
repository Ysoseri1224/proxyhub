// Cloudflare 线上资产:实时读取账户内全部资源,本地备注,DNS 记录与 Worker 路由的增删改。
// 资源清单以 Cloudflare API 为准;用途、仓库、技术栈等说明保存在 ~/.config/proxyhub/cf-notes.json。
// 每次写操作前把原记录追加到 ~/.config/proxyhub/cf-changes.jsonl,写后读回校验。
use crate::cloudflare::cf_api;
use crate::common::{home, write_file};
use serde_json::{json, Map, Value};
use std::io::Write;

fn notes_path() -> String {
    format!("{}/.config/proxyhub/cf-notes.json", home())
}

fn changes_path() -> String {
    format!("{}/.config/proxyhub/cf-changes.jsonl", home())
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 调用 API 并解出 result;失败时带上 Cloudflare 返回的错误码。
fn api_result(method: &str, path: &str, body: Option<&str>) -> Result<Value, String> {
    let raw = cf_api(method, path, body)?;
    let v: Value = serde_json::from_str(&raw).map_err(|_| format!("响应不是 JSON:{}", raw.chars().take(160).collect::<String>()))?;
    if v["success"].as_bool() == Some(true) {
        return Ok(v["result"].clone());
    }
    let errs: Vec<String> = v["errors"]
        .as_array()
        .map(|a| a.iter().map(|e| format!("{} {}", e["code"], e["message"].as_str().unwrap_or(""))).collect())
        .unwrap_or_default();
    Err(if errs.is_empty() { "Cloudflare 返回失败".into() } else { errs.join("; ") })
}

fn first_zone() -> Result<(String, String, String), String> {
    let zones = api_result("GET", "/zones?per_page=50", None)?;
    let list = zones.as_array().ok_or("没有可用的域名")?;
    let z = list
        .iter()
        .find(|z| z["name"] == "ysoseri.us")
        .or_else(|| list.first())
        .ok_or("账户下没有域名")?;
    Ok((
        z["id"].as_str().unwrap_or_default().to_string(),
        z["name"].as_str().unwrap_or_default().to_string(),
        z["account"]["id"].as_str().unwrap_or_default().to_string(),
    ))
}

/// 读取全部资产。各类资源独立读取,单类失败记在 errors 里,不影响其他类别。
pub fn assets() -> Result<Value, String> {
    let (zone_id, zone_name, account) = first_zone()?;
    let z = zone_id.as_str();
    let a = account.as_str();
    let sections: Vec<(&str, String)> = vec![
        ("dns", format!("/zones/{z}/dns_records?per_page=500")),
        ("routes", format!("/zones/{z}/workers/routes")),
        ("domains", format!("/accounts/{a}/workers/domains")),
        ("workers", format!("/accounts/{a}/workers/scripts")),
        ("pages", format!("/accounts/{a}/pages/projects?per_page=50")),
        ("d1", format!("/accounts/{a}/d1/database?per_page=100")),
        ("r2", format!("/accounts/{a}/r2/buckets")),
        ("kv", format!("/accounts/{a}/storage/kv/namespaces?per_page=100")),
        ("tunnels", format!("/accounts/{a}/cfd_tunnel?is_deleted=false")),
        ("access", format!("/accounts/{a}/access/apps")),
        ("email", format!("/zones/{z}/email/routing/rules")),
    ];
    let results: Vec<(String, Result<Value, String>)> = std::thread::scope(|s| {
        let handles: Vec<_> = sections
            .iter()
            .map(|(k, p)| (k.to_string(), s.spawn(move || api_result("GET", p, None))))
            .collect();
        handles
            .into_iter()
            .map(|(k, h)| (k, h.join().unwrap_or_else(|_| Err("读取线程异常".into()))))
            .collect()
    });
    let mut out = Map::new();
    let mut errors = Map::new();
    for (k, r) in results {
        match r {
            Ok(v) => {
                // R2 的列表包在 buckets 里
                let v = if k == "r2" { v["buckets"].clone() } else { v };
                out.insert(k, if v.is_null() { json!([]) } else { v });
            }
            Err(e) => {
                out.insert(k.clone(), json!([]));
                errors.insert(k, json!(e));
            }
        }
    }
    out.insert("zone".into(), json!({ "id": zone_id, "name": zone_name, "account": account }));
    out.insert("errors".into(), Value::Object(errors));
    out.insert("notes".into(), read_notes());
    out.insert("fetchedAt".into(), json!(now()));
    Ok(Value::Object(out))
}

#[tauri::command]
pub async fn cf_assets() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(assets).await.map_err(|e| e.to_string())?
}

/// 命令行入口:`app --cf-assets`,输出资产 JSON(只含资源元数据,不含凭据)。
pub fn headless_assets() {
    crate::common::ensure_path();
    match assets() {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
        Err(e) => eprintln!("读取 Cloudflare 资产失败:{e}"),
    }
}

// ---------- 本地备注 ----------

fn read_notes() -> Value {
    std::fs::read_to_string(notes_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}))
}

/// 保存一条备注。key 形如 `worker:travel`、`host:blog.ysoseri.us`;note 为空对象时删除该条。
#[tauri::command]
pub fn cf_note_set(key: String, note: Value) -> Result<Value, String> {
    let mut all = read_notes();
    let map = all.as_object_mut().ok_or("备注文件格式错误")?;
    let empty = note
        .as_object()
        .map(|o| o.values().all(|v| v.as_str().map(|s| s.trim().is_empty()).unwrap_or(v.is_null())))
        .unwrap_or(true);
    if empty {
        map.remove(&key);
    } else {
        map.insert(key, note);
    }
    let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    write_file(&notes_path(), &text)?;
    Ok(all)
}

// ---------- 变更留痕 ----------

fn log_change(action: &str, target: &str, before: &Value, after: &Value) -> Result<(), String> {
    let line = json!({ "at": now(), "action": action, "target": target, "before": before, "after": after });
    let path = changes_path();
    if let Some(dir) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("无法写入变更记录:{e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("无法写入变更记录:{e}"))
}

// ---------- DNS ----------

const DNS_FIELDS: [&str; 6] = ["type", "name", "content", "proxied", "ttl", "comment"];

fn dns_body(rec: &Value) -> Result<Value, String> {
    let mut b = Map::new();
    for f in DNS_FIELDS {
        if !rec[f].is_null() {
            b.insert(f.into(), rec[f].clone());
        }
    }
    for f in ["type", "name", "content"] {
        if b.get(f).and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true) {
            return Err(format!("缺少字段 {f}"));
        }
    }
    if let Some(p) = rec["priority"].as_u64() {
        b.insert("priority".into(), json!(p));
    }
    Ok(Value::Object(b))
}

fn get_dns(zone_id: &str, id: &str) -> Result<Value, String> {
    api_result("GET", &format!("/zones/{zone_id}/dns_records/{id}"), None)
}

/// 新建(id 为空)或修改 DNS 记录;写后读回比对 type/content/proxied。
pub fn dns_save(zone_id: &str, id: Option<&str>, record: &Value) -> Result<Value, String> {
    let body = dns_body(record)?;
    let text = body.to_string();
    let (before, saved) = match id.filter(|s| !s.is_empty()) {
        Some(id) => {
            let before = get_dns(zone_id, id)?;
            if before["meta"]["read_only"].as_bool() == Some(true) {
                return Err("这条记录由 Worker 自定义域或其他服务自动管理,只读".into());
            }
            let r = api_result("PATCH", &format!("/zones/{zone_id}/dns_records/{id}"), Some(&text))?;
            (before, r)
        }
        None => (Value::Null, api_result("POST", &format!("/zones/{zone_id}/dns_records"), Some(&text))?),
    };
    let new_id = saved["id"].as_str().ok_or("Cloudflare 未返回记录 ID")?;
    let check = get_dns(zone_id, new_id)?;
    for f in ["type", "content"] {
        if !body[f].is_null() && check[f] != body[f] {
            return Err(format!("读回校验失败:{f} 为 {} ,期望 {}", check[f], body[f]));
        }
    }
    if !body["proxied"].is_null() && check["proxied"] != body["proxied"] {
        return Err(format!("读回校验失败:proxied 为 {}", check["proxied"]));
    }
    log_change(if before.is_null() { "dns.create" } else { "dns.update" }, check["name"].as_str().unwrap_or(""), &before, &check)?;
    Ok(check)
}

/// 删除 DNS 记录;删后读回确认已不存在。
pub fn dns_delete(zone_id: &str, id: &str) -> Result<String, String> {
    let before = get_dns(zone_id, id)?;
    if before["meta"]["read_only"].as_bool() == Some(true) {
        return Err("这条记录由 Worker 自定义域或其他服务自动管理,只读".into());
    }
    api_result("DELETE", &format!("/zones/{zone_id}/dns_records/{id}"), None)?;
    if get_dns(zone_id, id).is_ok() {
        return Err("删除后读回仍存在,请稍后刷新确认".into());
    }
    log_change("dns.delete", before["name"].as_str().unwrap_or(""), &before, &Value::Null)?;
    Ok(format!("已删除 {} {}", before["type"].as_str().unwrap_or(""), before["name"].as_str().unwrap_or("")))
}

#[tauri::command]
pub async fn cf_dns_save(zone_id: String, id: Option<String>, record: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || dns_save(&zone_id, id.as_deref(), &record))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cf_dns_delete(zone_id: String, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || dns_delete(&zone_id, &id)).await.map_err(|e| e.to_string())?
}

// ---------- Worker 路由 ----------

fn list_routes(zone_id: &str) -> Result<Vec<Value>, String> {
    Ok(api_result("GET", &format!("/zones/{zone_id}/workers/routes"), None)?
        .as_array()
        .cloned()
        .unwrap_or_default())
}

/// 新建或修改 Worker 路由(pattern → script);写后读回确认。
pub fn route_save(zone_id: &str, id: Option<&str>, pattern: &str, script: &str) -> Result<Value, String> {
    let (pattern, script) = (pattern.trim(), script.trim());
    if pattern.is_empty() || script.is_empty() {
        return Err("路由规则和 Worker 都不能为空".into());
    }
    let body = json!({ "pattern": pattern, "script": script }).to_string();
    let routes = list_routes(zone_id)?;
    let id = id.filter(|s| !s.is_empty());
    let before = id
        .and_then(|i| routes.iter().find(|r| r["id"] == i).cloned())
        .unwrap_or(Value::Null);
    if id.is_some() && before.is_null() {
        return Err("找不到要修改的路由,请先刷新".into());
    }
    let saved = match id {
        Some(i) => api_result("PUT", &format!("/zones/{zone_id}/workers/routes/{i}"), Some(&body))?,
        None => api_result("POST", &format!("/zones/{zone_id}/workers/routes"), Some(&body))?,
    };
    let new_id = saved["id"].as_str().map(String::from).or_else(|| id.map(String::from)).ok_or("Cloudflare 未返回路由 ID")?;
    let check = list_routes(zone_id)?
        .into_iter()
        .find(|r| r["id"] == new_id.as_str())
        .ok_or("读回校验失败:路由不存在")?;
    if check["pattern"] != pattern || check["script"] != script {
        return Err(format!("读回校验失败:{} → {}", check["pattern"], check["script"]));
    }
    log_change(if before.is_null() { "route.create" } else { "route.update" }, pattern, &before, &check)?;
    Ok(check)
}

pub fn route_delete(zone_id: &str, id: &str) -> Result<String, String> {
    let before = list_routes(zone_id)?
        .into_iter()
        .find(|r| r["id"] == id)
        .ok_or("找不到要删除的路由,请先刷新")?;
    api_result("DELETE", &format!("/zones/{zone_id}/workers/routes/{id}"), None)?;
    if list_routes(zone_id)?.iter().any(|r| r["id"] == id) {
        return Err("删除后读回仍存在,请稍后刷新确认".into());
    }
    log_change("route.delete", before["pattern"].as_str().unwrap_or(""), &before, &Value::Null)?;
    Ok(format!("已删除路由 {}", before["pattern"].as_str().unwrap_or("")))
}

#[tauri::command]
pub async fn cf_route_save(zone_id: String, id: Option<String>, pattern: String, script: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || route_save(&zone_id, id.as_deref(), &pattern, &script))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cf_route_delete(zone_id: String, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || route_delete(&zone_id, &id)).await.map_err(|e| e.to_string())?
}

/// 打开某项资源在 Cloudflare 控制台中的页面。
#[tauri::command]
pub fn cf_open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://dash.cloudflare.com/") {
        return Err("只允许打开 Cloudflare 控制台地址".into());
    }
    crate::common::sh("open", &[&url]).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 真实 API 读写自检:在 zone 下建一条临时 TXT 记录,修改、删除并读回。
    // 运行:cargo test cf_live_selftest -- --ignored --nocapture
    #[test]
    #[ignore]
    fn cf_live_selftest() {
        let (zone, name, _) = first_zone().expect("zone");
        let host = format!("_proxyhub-selftest.{name}");
        let rec = json!({ "type": "TXT", "name": host, "content": "\"proxyhub selftest 1\"", "ttl": 60 });
        let created = dns_save(&zone, None, &rec).expect("create");
        let id = created["id"].as_str().unwrap().to_string();
        let upd = json!({ "type": "TXT", "name": host, "content": "\"proxyhub selftest 2\"", "ttl": 60 });
        let updated = dns_save(&zone, Some(&id), &upd).expect("update");
        assert_eq!(updated["content"], "\"proxyhub selftest 2\"");
        println!("{}", dns_delete(&zone, &id).expect("delete"));
        let v = assets().expect("assets");
        assert!(v["errors"].as_object().unwrap().is_empty(), "errors: {}", v["errors"]);
    }
}
