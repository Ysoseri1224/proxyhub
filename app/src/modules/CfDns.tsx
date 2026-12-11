import { useState } from "react";
import { cfDnsDelete, cfDnsSave, cfRouteDelete, cfRouteSave, type CfAssetsResp, type CfDnsRecord } from "../api";
import { getErrorMessage } from "../util";

interface Props {
  data: CfAssetsResp;
  reload: () => Promise<void>;
}

interface DnsDraft {
  id: string | null;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
  priority: string;
  comment: string;
}

interface RouteDraft {
  id: string | null;
  pattern: string;
  script: string;
}

const TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "CAA", "SRV", "NS"];
const PROXYABLE = ["A", "AAAA", "CNAME"];

function emptyDns(zone: string): DnsDraft {
  return { id: null, type: "CNAME", name: `.${zone}`, content: "", proxied: true, ttl: 1, priority: "", comment: "" };
}

function toDraft(r: CfDnsRecord): DnsDraft {
  return {
    id: r.id, type: r.type, name: r.name, content: r.content, proxied: Boolean(r.proxied),
    ttl: r.ttl ?? 1, priority: r.priority != null ? String(r.priority) : "", comment: r.comment ?? "",
  };
}

export function CfDns({ data, reload }: Props) {
  const zone = data.zone;
  const [dns, setDns] = useState<DnsDraft | null>(null);
  const [route, setRoute] = useState<RouteDraft | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function run(task: () => Promise<string>): Promise<void> {
    setBusy(true);
    try {
      setMsg(await task());
      await reload();
    } catch (e: unknown) {
      setMsg(`失败:${getErrorMessage(e)}`);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  function saveDns(): void {
    if (!dns) return;
    const rec: Record<string, unknown> = {
      type: dns.type, name: dns.name.trim(), content: dns.content.trim(), ttl: dns.ttl,
      comment: dns.comment.trim() || null,
    };
    if (PROXYABLE.includes(dns.type)) rec.proxied = dns.proxied;
    if (dns.type === "MX" && dns.priority) rec.priority = Number(dns.priority);
    void run(async () => {
      const r = await cfDnsSave(zone.id, dns.id, rec);
      setDns(null);
      return `已保存并读回校验:${r.type} ${r.name} → ${r.content}`;
    });
  }

  function saveRoute(): void {
    if (!route) return;
    void run(async () => {
      const r = await cfRouteSave(zone.id, route.id, route.pattern, route.script);
      setRoute(null);
      return `已保存并读回校验:${r.pattern} → ${r.script}`;
    });
  }

  /** 删除按钮:第一次点击进入确认状态,第二次才执行。 */
  function DeleteButton({ id, onDelete }: { id: string; onDelete: () => void }) {
    return confirm === id ? (
      <span className="row">
        <button className="danger" disabled={busy} onClick={onDelete}>确认删除</button>
        <button onClick={() => setConfirm(null)}>取消</button>
      </span>
    ) : (
      <button className="danger" onClick={() => setConfirm(id)}>删除</button>
    );
  }

  const records = [...data.dns].sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));

  return (
    <div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="row">
          <h3 style={{ margin: 0 }}>DNS 记录({records.length})</h3>
          <span className="spacer" />
          <button className="primary" onClick={() => setDns(emptyDns(zone.name))}>新增记录</button>
        </div>
        {dns && (
          <div className="card" style={{ marginTop: 10 }}>
            <div className="row">
              <select value={dns.type} onChange={(e) => setDns({ ...dns, type: e.target.value })} disabled={dns.id != null}>
                {TYPES.map((t) => <option key={t}>{t}</option>)}
              </select>
              <input style={{ width: 220 }} placeholder="名称,如 app.ysoseri.us" value={dns.name}
                onChange={(e) => setDns({ ...dns, name: e.target.value })} />
              <input style={{ width: 280 }} placeholder="内容 / 目标" value={dns.content}
                onChange={(e) => setDns({ ...dns, content: e.target.value })} />
              {dns.type === "MX" && (
                <input style={{ width: 70 }} placeholder="优先级" value={dns.priority}
                  onChange={(e) => setDns({ ...dns, priority: e.target.value })} />
              )}
              {PROXYABLE.includes(dns.type) && (
                <label><input type="checkbox" checked={dns.proxied}
                  onChange={(e) => setDns({ ...dns, proxied: e.target.checked })} /> 经 Cloudflare 代理</label>
              )}
              <select value={dns.ttl} onChange={(e) => setDns({ ...dns, ttl: Number(e.target.value) })}>
                <option value={1}>TTL 自动</option>
                <option value={300}>5 分钟</option>
                <option value={3600}>1 小时</option>
                <option value={86400}>1 天</option>
              </select>
              <input style={{ width: 200 }} placeholder="备注(写入 Cloudflare)" value={dns.comment}
                onChange={(e) => setDns({ ...dns, comment: e.target.value })} />
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="primary" disabled={busy} onClick={saveDns}>{dns.id ? "保存修改" : "创建"}</button>
              <button onClick={() => setDns(null)}>取消</button>
            </div>
          </div>
        )}
        <table style={{ marginTop: 10 }}>
          <thead><tr><th>类型</th><th>名称</th><th>内容</th><th>代理</th><th></th></tr></thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.type}</td>
                <td className="mono">{r.name}</td>
                <td className="mono" style={{ wordBreak: "break-all" }}>
                  {r.priority != null && r.type === "MX" ? `${r.priority} ` : ""}{r.content.length > 90 ? r.content.slice(0, 90) + "…" : r.content}
                  {r.comment && <div style={{ color: "var(--text-dim)" }}>{r.comment}</div>}
                </td>
                <td>{PROXYABLE.includes(r.type) && <span className={`pill ${r.proxied ? "ok" : "dim"}`}>{r.proxied ? "代理" : "仅 DNS"}</span>}</td>
                <td>
                  {r.meta?.read_only ? (
                    <span className="pill dim">自动管理</span>
                  ) : (
                    <span className="row">
                      <button onClick={() => setDns(toDraft(r))}>编辑</button>
                      <DeleteButton id={`dns:${r.id}`} onDelete={() => void run(() => cfDnsDelete(zone.id, r.id))} />
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>Worker 路由({data.routes.length})</h3>
          <span className="spacer" />
          <button className="primary" onClick={() => setRoute({ id: null, pattern: `${zone.name}/`, script: data.workers[0]?.id ?? "" })}>
            新增路由
          </button>
        </div>
        {route && (
          <div className="row" style={{ marginTop: 10 }}>
            <input style={{ width: 320 }} placeholder="规则,如 ysoseri.us/app*" value={route.pattern}
              onChange={(e) => setRoute({ ...route, pattern: e.target.value })} />
            <span>→</span>
            <select value={route.script} onChange={(e) => setRoute({ ...route, script: e.target.value })}>
              {data.workers.map((w) => <option key={w.id}>{w.id}</option>)}
            </select>
            <button className="primary" disabled={busy} onClick={saveRoute}>{route.id ? "保存修改" : "创建"}</button>
            <button onClick={() => setRoute(null)}>取消</button>
          </div>
        )}
        <table style={{ marginTop: 10 }}>
          <thead><tr><th>规则</th><th>Worker</th><th></th></tr></thead>
          <tbody>
            {[...data.routes].sort((a, b) => a.pattern.localeCompare(b.pattern)).map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.pattern}</td>
                <td className="mono">{r.script ?? "(无,绕过 Worker)"}</td>
                <td>
                  <span className="row">
                    <button onClick={() => setRoute({ id: r.id, pattern: r.pattern, script: r.script ?? "" })}>编辑</button>
                    <DeleteButton id={`route:${r.id}`} onDelete={() => void run(() => cfRouteDelete(zone.id, r.id))} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="toast">
          Worker 自定义域({data.domains.map((d) => `${d.hostname} → ${d.service}`).join("、") || "无"})由 Worker 的配置维护,这里只读。
          每次修改前的原值记录在 ~/.config/proxyhub/cf-changes.jsonl。
        </p>
      </div>
      <div className="toast">{msg}</div>
    </div>
  );
}
