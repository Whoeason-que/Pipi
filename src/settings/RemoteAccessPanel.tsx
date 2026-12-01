import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../errors.ts";
import { useI18n } from "../i18n";
import ConfirmModal from "../components/ConfirmModal";
import { Switch } from "../components/Switch";
import { Notice } from "../components/Notice";
import { useCopyFeedback } from "../components/use-copy";
import { invoke } from "../platform";
import type { RemoteAccessConfig, RemoteAccessStatus } from "../types";
import { remoteAccessPresentation } from "./remote-status";

export default function RemoteAccessPanel() {
  const { t } = useI18n();
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [config, setConfig] = useState<RemoteAccessConfig | null>(null);
  const [port, setPort] = useState("1421");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const initialized = useRef(false);

  useEffect(() => {
    if (busy) return;
    let active = true;
    const refresh = async () => {
      try {
        const next = await invoke("remote_access_status");
        if (!active) return;
        setStatus(next);
        if (!initialized.current) {
          initialized.current = true;
          setConfig(next.config);
          setPort(String(next.config.port));
        }
      } catch (reason) { if (active) setError(errorMessage(reason)); }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [busy]);

  const act = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try { await action(); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  };

  /** 轮换 token：错误直接抛给 ConfirmModal，失败时不关闭确认框。 */
  const rotateToken = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      setToken(null);
      setToken(await invoke("remote_access_token", { rotate: true }));
      setNotice(t("remoteAccess.rotated"));
    } finally {
      setBusy(false);
    }
  };

  if (!status || !config) return <section className="surface settings-block" role="status">
    {error ?? t("common.loading")}
  </section>;

  const dirty = port !== String(status.config.port)
    || config.startWithApp !== status.config.startWithApp || config.publicUrl !== status.config.publicUrl
    || config.tunnelTokenFile !== status.config.tunnelTokenFile;
  const presentation = remoteAccessPresentation(status);

  return <div className="remote-access-panel">
    <section className="surface settings-block">
      <div className="remote-status-row">
        <div>
          <span className={`badge ${presentation.state === "running" ? "ok" : "neutral"}`}>
            {t(`remoteAccess.${presentation.state}`)}
          </span>
          <p className="hint">{status.localRunning
            ? `${status.connectedClients} ${t("remoteAccess.clients")}` : t("remoteAccess.offHint")}</p>
          <p className="hint">{t("remoteAccess.localService")}: {t(status.localRunning ? "remoteAccess.on" : "remoteAccess.stopped")}
            {" · "}Cloudflare Tunnel: {t(status.tunnelConnected ? "remoteAccess.connected"
              : status.tunnelRunning ? "remoteAccess.connecting" : "remoteAccess.stopped")}</p>
        </div>
        <button className={presentation.active ? "btn" : "btn primary"} disabled={busy || (dirty && !presentation.active)}
          onClick={() => void act(async () => {
            setStatus(await invoke("set_remote_access_enabled", { enabled: !presentation.active }));
          })}>
          {t(presentation.active ? "remoteAccess.stop" : "remoteAccess.start")}
        </button>
      </div>
      {status.localUrl && <div className="remote-address-row">
        <span className="mono">{status.localUrl}</span>
        <CopyLinkButton text={status.localUrl} label={t("common.copy")} />
      </div>}
      <p className="hint">{t("remoteAccess.lifecycle")}</p>
      {dirty && <p className="hint">{t("remoteAccess.saveFirst")}</p>}
    </section>

    <form className="surface settings-block remote-config" onSubmit={(event) => {
      event.preventDefault();
      void act(async () => {
        const parsed = Number(port);
        if (!/^\d+$/.test(port) || !Number.isInteger(parsed) || parsed < 1 || parsed > 65535)
          throw new Error(t("remoteAccess.invalidPort"));
        const next = await invoke("configure_remote_access", { config: {
          ...config, port: parsed, tunnelTokenFile: config.tunnelTokenFile.trim(), publicUrl: config.publicUrl.trim().replace(/\/$/, ""),
        } });
        setStatus(next); setConfig(next.config); setPort(String(next.config.port));
        setNotice(t("remoteAccess.saved"));
      });
    }}>
      <label className="field"><span className="label">{t("remoteAccess.port")}</span>
        <input type="number" inputMode="numeric" min="1" max="65535" required value={port}
          disabled={busy} onChange={(event) => setPort(event.target.value)} />
      </label>
      <Switch
        checked={config.startWithApp}
        disabled={busy}
        onCheckedChange={(startWithApp) => setConfig({ ...config, startWithApp })}
        label={t("remoteAccess.autoStart")}
      />
      <label className="field"><span className="label">{t("remoteAccess.publicUrl")}</span>
        <input type="url" placeholder="https://pipi.example.com" value={config.publicUrl}
          disabled={busy} onChange={(event) => setConfig({ ...config, publicUrl: event.target.value })} />
      </label>
      <label className="field"><span className="label">{t("remoteAccess.tunnelTokenFile")}</span>
        <input type="text" placeholder="/path/to/tunnel.token" value={config.tunnelTokenFile}
          disabled={busy} onChange={(event) => setConfig({ ...config, tunnelTokenFile: event.target.value })} />
      </label>
      <p className="hint">{t("remoteAccess.tunnelHint")}</p>
      <div className="remote-actions">
        <button type="submit" className="btn primary" disabled={busy || !dirty}>{t("common.save")}</button>
        {status.config.publicUrl && <CopyLinkButton text={status.config.publicUrl} label={t("remoteAccess.copyPublicUrl")} />}
      </div>
    </form>

    <section className="surface settings-block">
      <span className="label">{t("remoteAccess.token")}</span>
      <p className="hint">{t("remoteAccess.tokenHint")}</p>
      {token && <label className="field"><span className="sr-only">{t("remoteAccess.token")}</span>
        <input readOnly className="mono remote-token" value={token} onFocus={(event) => event.target.select()} />
      </label>}
      <div className="remote-actions">
        <button className="link" disabled={busy} onClick={() => {
          if (token) setToken(null);
          else void act(async () => setToken(await invoke("remote_access_token", { rotate: false })));
        }}>{t(token ? "remoteAccess.hideToken" : "remoteAccess.showToken")}</button>
        {token && <CopyLinkButton text={token} label={t("common.copy")} />}
        <button className="link danger" disabled={busy} onClick={() => setConfirmRotate(true)}>{t("remoteAccess.rotate")}</button>
      </div>
      {confirmRotate && <ConfirmModal
        title={t("remoteAccess.rotate")}
        message={t("remoteAccess.rotateConfirm")}
        confirmLabel={t("common.confirm")}
        busyLabel={t("common.working")}
        onConfirm={rotateToken}
        onCancel={() => setConfirmRotate(false)}
      />}
    </section>
    {(error || status.lastError) && <Notice compact tone="danger">{error ?? status.lastError}</Notice>}
    {notice && <p className="hint" role="status">{notice}</p>}
  </div>;
}

function CopyLinkButton({ text, label }: { text: string; label: string }) {
  const copy = useCopyFeedback();
  return (
    <button type="button" className="link" onClick={() => void copy.copy(text)}>
      {copy.state === "idle" ? label : copy.label}
    </button>
  );
}
