import { useState } from "react";
import { cfNoteSet, cfOpenUrl, type CfAssetsResp, type CfNote } from "../api";
import { getErrorMessage } from "../util";

interface Props {
  data: CfAssetsResp;
  onChanged: (d: CfAssetsResp) => void;
}

interface Item {
  key: string; // 备注键,如 worker:travel
  name: string;
  detail: string;
  console?: string;
}

const NOTE_FIELDS: { k: keyof CfNote; label: string }[] = [
  { k: "title", label: "名称" },
  { k: "purpose", label: "用途" },
  { k: "repo", label: "仓库" },
  { k: "stack", label: "技术栈" },
  { k: "status", label: "状态" },
];

function hostOf(pattern: string): string {
  return pattern.split("/")[0].replace(/^\*\.?/, "");
}

/** 汇总每个主机名上的 DNS、自定义域、路由、Pages 与 Access。 */
function buildHosts(d: CfAssetsResp) {
  const hosts = new Set<string>();
  d.dns.filter((r) => ["A", "AAAA", "CNAME"].includes(r.type)).forEach((r) => hosts.add(r.name));
  d.domains.forEach((x) => hosts.add(x.hostname));
  d.routes.forEach((r) => hosts.add(hostOf(r.pattern)));
  return [...hosts].sort().map((h) => ({
    host: h,
    dns: d.dns.filter((r) => r.name === h && ["A", "AAAA", "CNAME"].includes(r.type)),
    domain: d.domains.find((x) => x.hostname === h),
    routes: d.routes.filter((r) => hostOf(r.pattern) === h),
    pages: d.pages.filter((p) => p.domains?.includes(h)),
    access: d.access.filter((a) => (a.self_hosted_domains ?? [a.domain ?? ""]).some((x) => x.startsWith(h + "/") || x === h)),
  }));
}

export function CfAssets({ data, onChanged }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<CfNote>({});
  const [msg, setMsg] = useState("");
  const acct = data.zone.account;
  const dash = (p: string): string => `https://dash.cloudflare.com/${acct}/${p}`;

  function startEdit(key: string): void {
    setEditing(key);
    setDraft({ ...(data.notes[key] ?? {}) });
  }
  async function saveNote(): Promise<void> {
    if (!editing) return;
    try {
      const notes = await cfNoteSet(editing, draft);
      onChanged({ ...data, notes });
      setMsg(`已保存备注 ${editing}`);
      setEditing(null);
    } catch (e: unknown) {
      setMsg(getErrorMessage(e));
    }
  }

  const notesFor = (key: string): CfNote | undefined => data.notes[key];
  const siteNotes = (host: string): CfNote[] =>
    Object.entries(data.notes)
      .filter(([k]) => k.startsWith(`site:${host}`))
      .map(([, v]) => v);

  function NoteCell({ k }: { k: string }) {
    const n = notesFor(k);
    if (editing === k) {
      return (
        <div style={{ display: "grid", gap: 4 }}>
          {NOTE_FIELDS.map((f) => (
            <input key={f.k} placeholder={f.label} value={draft[f.k] ?? ""}
              onChange={(e) => setDraft({ ...draft, [f.k]: e.target.value })} />
          ))}
          <div className="row">
            <button className="primary" onClick={() => void saveNote()}>保存</button>
            <button onClick={() => setEditing(null)}>取消</button>
          </div>
        </div>
      );
    }
    return (
      <div>
        {n ? (
          <div>
            {n.title && <strong>{n.title} </strong>}
            {n.purpose}
            {(n.repo || n.stack || n.status) && (
              <div className="mono" style={{ color: "var(--text-dim)" }}>
                {[n.repo, n.stack, n.status].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        ) : (
          <span className="pill warn">无备注</span>
        )}
        <button style={{ marginTop: 4 }} onClick={() => startEdit(k)}>编辑备注</button>
      </div>
    );
  }

  const sections: { title: string; items: Item[] }[] = [
    {
      title: "Workers",
      items: data.workers.map((w) => ({
        key: `worker:${w.id}`,
        name: w.id,
        detail: [
          ...data.routes.filter((r) => r.script === w.id).map((r) => r.pattern),
          ...data.domains.filter((x) => x.service === w.id).map((x) => `${x.hostname}(自定义域)`),
          w.modified_on ? `更新于 ${w.modified_on.slice(0, 10)}` : "",
        ].filter(Boolean).join("  ·  "),
        console: dash(`workers/services/view/${w.id}/production`),
      })),
    },
    {
      title: "Pages",
      items: data.pages.map((p) => ({
        key: `pages:${p.name}`,
        name: p.name,
        detail: (p.domains ?? []).join("  ·  "),
        console: dash(`pages/view/${p.name}`),
      })),
    },
    {
      title: "D1 数据库",
      items: data.d1.map((x) => ({
        key: `d1:${x.name}`,
        name: x.name,
        detail: `${x.uuid}${x.created_at ? ` · 创建于 ${x.created_at.slice(0, 10)}` : ""}`,
        console: dash(`workers/d1/databases/${x.uuid}`),
      })),
    },
    {
      title: "R2 存储桶",
      items: data.r2.map((x) => ({
        key: `r2:${x.name}`,
        name: x.name,
        detail: x.creation_date ? `创建于 ${x.creation_date.slice(0, 10)}` : "",
        console: dash(`r2/default/buckets/${x.name}`),
      })),
    },
    {
      title: "KV",
      items: data.kv.map((x) => ({ key: `kv:${x.title}`, name: x.title, detail: x.id, console: dash(`workers/kv/namespaces/${x.id}`) })),
    },
    {
      title: "Tunnel",
      items: data.tunnels.map((x) => ({ key: `tunnel:${x.name}`, name: x.name, detail: `${x.id} · ${x.status ?? ""}`, console: dash("networks/tunnels") })),
    },
  ];

  const hosts = buildHosts(data);

  return (
    <div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3>站点与子域名({hosts.length})</h3>
        <table>
          <thead><tr><th>主机名</th><th>指向</th><th>说明</th></tr></thead>
          <tbody>
            {hosts.map((h) => (
              <tr key={h.host}>
                <td className="mono">
                  {h.host}
                  <div>
                    {h.access.length > 0 && <span className="pill info">Access 保护</span>}
                  </div>
                </td>
                <td className="mono">
                  {h.dns.map((r) => (
                    <div key={r.id}>{r.type} → {r.content}{r.proxied ? " (代理)" : ""}{r.meta?.read_only ? " · 自动管理" : ""}</div>
                  ))}
                  {h.domain && <div>Worker 自定义域 → {h.domain.service}</div>}
                  {h.routes.map((r) => <div key={r.id}>路由 {r.pattern} → {r.script}</div>)}
                  {h.pages.map((p) => <div key={p.name}>Pages → {p.name}</div>)}
                </td>
                <td>
                  {siteNotes(h.host).map((n, i) => (
                    <div key={i} className="mono" style={{ color: "var(--text-dim)" }}>{n.title}{n.stack ? ` · ${n.stack}` : ""}</div>
                  ))}
                  <NoteCell k={`host:${h.host}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sections.map((s) => (
        <div className="card" key={s.title}>
          <h3>{s.title}({s.items.length})</h3>
          <table>
            <thead><tr><th style={{ width: "22%" }}>名称</th><th>关联</th><th style={{ width: "34%" }}>说明</th><th></th></tr></thead>
            <tbody>
              {s.items.map((it) => (
                <tr key={it.key}>
                  <td className="mono">{it.name}</td>
                  <td className="mono" style={{ color: "var(--text-dim)" }}>{it.detail}</td>
                  <td><NoteCell k={it.key} /></td>
                  <td>
                    {it.console && (
                      <button onClick={() => void cfOpenUrl(it.console!).catch((e: unknown) => setMsg(getErrorMessage(e)))}>控制台</button>
                    )}
                  </td>
                </tr>
              ))}
              {s.items.length === 0 && <tr><td colSpan={4} className="toast">无</td></tr>}
            </tbody>
          </table>
        </div>
      ))}
      <div className="toast">{msg}</div>
    </div>
  );
}
