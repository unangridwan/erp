"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { toast } from "../feedback";
import { errorText } from "./common";
import { NumberInput } from "../number-input";

interface Share {
  id: string;
  path: string;
  expiresAt: string | null;
  protected: boolean;
  maxDownloads: number | null;
  downloads: number;
  revokedAt: string | null;
  lastAccessAt: string | null;
  createdAt: string;
  active: boolean;
}

/** Tautan berbagi publik dokumen: buat (masa berlaku, kata sandi, batas unduhan), salin, dan cabut. */
export function SharePanel({ documentId, canShare }: { documentId: string; canShare: boolean }) {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<Share[]>([]);
  const [form, setForm] = useState({ expiresInDays: "7", password: "", maxDownloads: "" });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () => api<Share[]>(`/dms/documents/${documentId}/shares`).then(setRows, () => setRows([])),
    [documentId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const link = (s: Share) => `${window.location.origin}${s.path}`;

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const s = await api<Share>(`/dms/documents/${documentId}/shares`, {
        method: "POST",
        body: {
          expiresInDays: Number(form.expiresInDays) || 7,
          password: form.password || null,
          maxDownloads: form.maxDownloads ? Number(form.maxDownloads) : null,
        },
      });
      await navigator.clipboard?.writeText(link(s)).catch(() => undefined);
      toast.success(l("Tautan dibuat dan disalin", "Link created and copied"));
      setForm({ expiresInDays: "7", password: "", maxDownloads: "" });
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section className="panel stack">
      <h2>{l("Bagikan ke pihak luar", "Share externally")}</h2>
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{l("Tautan", "Link")}</th>
                <th>{l("Berlaku s.d.", "Expires")}</th>
                <th>{l("Unduhan", "Downloads")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.active ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          navigator.clipboard
                            ?.writeText(link(s))
                            .then(() => toast.success(l("Disalin", "Copied")))
                        }
                      >
                        {l("Salin tautan", "Copy link")}
                      </button>
                    ) : (
                      <span className="muted">
                        {s.revokedAt ? l("Dicabut", "Revoked") : l("Tidak aktif", "Inactive")}
                      </span>
                    )}
                    {s.protected && <span className="badge"> {l("sandi", "password")}</span>}
                  </td>
                  <td>{s.expiresAt ? formatDate(s.expiresAt, locale) : "—"}</td>
                  <td>
                    {s.downloads}
                    {s.maxDownloads ? `/${s.maxDownloads}` : ""}
                  </td>
                  <td>
                    {canShare && s.active && (
                      <button
                        type="button"
                        className="link danger"
                        onClick={async () => {
                          await api(`/dms/shares/${s.id}`, { method: "DELETE" }).catch((e) =>
                            setError(errorText(e)),
                          );
                          await load();
                        }}
                      >
                        {l("Cabut", "Revoke")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canShare ? (
        <form className="inline-panel" onSubmit={create}>
          <label className="field">
            <span>{l("Berlaku (hari)", "Valid (days)")}</span>
            <NumberInput
              className="num"
              inputMode="numeric"
              value={form.expiresInDays}
              onChange={(e) => setForm({ ...form, expiresInDays: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Kata sandi (opsional)", "Password (optional)")}</span>
            <input
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Batas unduhan (opsional)", "Download limit (optional)")}</span>
            <NumberInput
              className="num"
              inputMode="numeric"
              value={form.maxDownloads}
              onChange={(e) => setForm({ ...form, maxDownloads: e.target.value })}
            />
          </label>
          <div className="form-actions">
            <button>{l("Buat tautan", "Create link")}</button>
          </div>
        </form>
      ) : (
        <p className="muted small">
          {l("Hanya dokumen yang berlaku yang bisa dibagikan.", "Only active documents can be shared.")}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
