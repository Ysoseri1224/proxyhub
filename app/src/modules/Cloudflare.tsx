import { useEffect, useState } from "react";
import { cfAssets, cfOpenConsole, type CfAssetsResp } from "../api";
import { getErrorMessage } from "../util";
import { CfAssets } from "./CfAssets";
import { CfDns } from "./CfDns";
import { CfEmail } from "./CfEmail";

const TABS = [
  { id: "assets", label: "线上资产" },
  { id: "dns", label: "DNS 与路由" },
  { id: "email", label: "邮箱转发" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const CONSOLES = [
  { id: "workers", label: "Workers & Pages" },
  { id: "d1", label: "D1" },
  { id: "r2", label: "R2" },
];

export function Cloudflare() {
  const [tab, setTab] = useState<Tab>("assets");
  const [data, setData] = useState<CfAssetsResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState("");

  async function reload(): Promise<void> {
    setLoading(true);
    setErr("");
    try {
      setData(await cfAssets());
    } catch (error: unknown) {
      setErr(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void reload();
  }, []);

  const failed = data ? Object.entries(data.errors) : [];

  return (
    <div>
      <div className="row">
        <div>
          <h1 className="page-title">Cloudflare</h1>
          <p className="page-sub" style={{ margin: 0 }}>
            {data
              ? `${data.zone.name} · 读取于 ${new Date(data.fetchedAt * 1000).toLocaleTimeString()}`
              : "账户内的线上资产、DNS、Worker 路由与邮箱转发"}
          </p>
        </div>
        <span className="spacer" />
        <button onClick={() => void reload()} disabled={loading}>{loading ? "读取中…" : "刷新"}</button>
        {CONSOLES.map((c) => (
          <button key={c.id} onClick={() => void cfOpenConsole(c.id).then(setToast)}>{c.label}</button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "primary" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {err && (
        <div className="card" style={{ borderColor: "var(--err)", marginTop: 16 }}>
          <strong style={{ color: "var(--err)" }}>⚠ {err}</strong>
        </div>
      )}
      {failed.length > 0 && (
        <div className="card" style={{ borderColor: "var(--warn)", marginTop: 16 }}>
          {failed.map(([k, v]) => (
            <div key={k} className="mono">⚠ {k}:{v}</div>
          ))}
        </div>
      )}

      {tab === "assets" && data && <CfAssets data={data} onChanged={setData} />}
      {tab === "dns" && data && <CfDns data={data} reload={reload} />}
      {tab === "email" && <CfEmail />}
      <div className="toast">{toast}</div>
    </div>
  );
}
