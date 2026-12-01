"use client";

import { PUSH_GROUP_LABELS, PUSH_GROUPS, type PushGroup } from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { registerServiceWorker } from "../lib/service-worker";

interface PushStatus {
  publicKey: string | null;
  subscriptions: number;
  kinds: PushGroup[];
}

/** Kunci VAPID base64url → Uint8Array untuk `applicationServerKey`. */
function keyBytes(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const supported = () =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/**
 * Notifikasi push web di perangkat ini: aktifkan/matikan (izin browser + langganan lewat service worker), pilih
 * kelompok notifikasi, dan kirim uji.
 */
export function PushSettings() {
  const { l } = useI18n();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setStatus(await api<PushStatus>("/me/push").catch(() => null));
    if (!supported()) return;
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    setSubscribed(!!(await reg?.pushManager.getSubscription()));
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!status) return null;
  if (!supported())
    return (
      <p className="muted small">
        {l(
          "Browser ini tidak mendukung notifikasi push.",
          "This browser does not support push notifications.",
        )}
      </p>
    );
  if (!status.publicKey)
    return (
      <p className="muted small">
        {l(
          "Notifikasi push belum dikonfigurasi admin (kunci VAPID).",
          "Push notifications are not configured by the admin yet (VAPID keys).",
        )}
      </p>
    );

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await fn());
      await refresh();
    } catch (e) {
      setMessage(`${l("Gagal:", "Failed:")} ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const enable = () =>
    run(async () => {
      const permission = await Notification.requestPermission();
      if (permission !== "granted")
        return l("Izin notifikasi ditolak di browser.", "Notification permission was denied in the browser.");
      const reg = (await registerServiceWorker())!;
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(status.publicKey!),
        }));
      await api("/me/push/subscriptions", { method: "POST", body: sub.toJSON() });
      return l("Notifikasi push aktif di perangkat ini.", "Push notifications are on for this device.");
    });
  const disable = () =>
    run(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api("/me/push/subscriptions", { method: "DELETE", body: { endpoint: sub.endpoint } });
        await sub.unsubscribe();
      }
      return l("Notifikasi push dimatikan di perangkat ini.", "Push notifications are off for this device.");
    });
  const test = () =>
    run(async () => {
      const r = await api<{ devices: number; sent: number }>("/me/push/test", { method: "POST" });
      return l(
        `Notifikasi uji dikirim ke ${r.sent} dari ${r.devices} perangkat.`,
        `Test sent to ${r.sent} of ${r.devices} devices.`,
      );
    });
  const toggleKind = (k: PushGroup, on: boolean) =>
    run(async () => {
      const kinds = on ? [...new Set([...status.kinds, k])] : status.kinds.filter((x) => x !== k);
      const current = await api<{ email: boolean }>("/me/notification-settings");
      await api("/me/notification-settings", {
        method: "PUT",
        body: { email: current.email, pushKinds: kinds },
      });
      return null;
    });

  return (
    <details className="push-settings">
      <summary>
        {l("Notifikasi push", "Push notifications")}{" "}
        <small className="muted">
          {subscribed ? l("aktif di perangkat ini", "on for this device") : l("nonaktif", "off")}
        </small>
      </summary>
      <div className="stack">
        <div className="form-actions">
          {subscribed ? (
            <>
              <button type="button" disabled={busy} onClick={test}>
                {l("Kirim uji", "Send test")}
              </button>
              <button type="button" className="link" disabled={busy} onClick={disable}>
                {l("Matikan di perangkat ini", "Turn off for this device")}
              </button>
            </>
          ) : (
            <button type="button" className="primary" disabled={busy} onClick={enable}>
              {l("Aktifkan di perangkat ini", "Turn on for this device")}
            </button>
          )}
        </div>
        <fieldset className="push-kinds">
          <legend className="muted small">{l("Kirim sebagai push", "Send as push")}</legend>
          {PUSH_GROUPS.map((k) => (
            <label key={k} className="check">
              <input
                type="checkbox"
                disabled={busy}
                checked={status.kinds.includes(k)}
                onChange={(e) => toggleKind(k, e.target.checked)}
              />
              <span>{l(...PUSH_GROUP_LABELS[k])}</span>
            </label>
          ))}
        </fieldset>
        {message && (
          <p className="muted small" role="status">
            {message}
          </p>
        )}
      </div>
    </details>
  );
}
