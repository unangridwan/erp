"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { API_URL } from "../../../lib/api";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";

interface Info {
  /** Kosong bila tautan berkata sandi: identitas dokumen tidak ditampilkan sebelum kata sandi benar. */
  title: string | null;
  number: string | null;
  company: string;
  fileName: string | null;
  size: number | null;
  mime: string | null;
  version: number | null;
  protected: boolean;
  expiresAt: string | null;
  downloadsLeft: number | null;
}

const size = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Nama file dari header unduhan (UTF-8 lebih dulu, lalu nama biasa). */
function fileNameFrom(header: string | null) {
  const utf8 = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) return decodeURIComponent(utf8);
  return header?.match(/filename="?([^";]+)"?/i)?.[1] ?? "dokumen";
}

/** Halaman unduh dokumen lewat tautan berbagi (tanpa login), dengan kata sandi bila diatur pengirim. */
export default function SharePage() {
  const { token } = useParams<{ token: string }>();
  const { l, locale } = useI18n();
  const [info, setInfo] = useState<Info | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/public/dms/share/${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (r.ok) return setInfo((await r.json()) as Info);
        setFailed(
          r.status === 410
            ? l(
                "Tautan sudah kedaluwarsa atau batas unduhannya tercapai.",
                "The link has expired or reached its download limit.",
              )
            : l("Tautan tidak ditemukan atau sudah dicabut.", "The link was not found or has been revoked."),
        );
      })
      .catch(() => setFailed(l("Server tidak bisa dihubungi.", "The server cannot be reached.")));
  }, [token, l]);

  async function download(e: FormEvent) {
    e.preventDefault();
    if (!info) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`${API_URL}/public/dms/share/${encodeURIComponent(token)}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: password || null }),
      });
      if (!r.ok) {
        setError(
          r.status === 403
            ? l("Kata sandi salah.", "Incorrect password.")
            : r.status === 410
              ? l(
                  "Tautan sudah kedaluwarsa atau batas unduhannya tercapai.",
                  "The link has expired or reached its download limit.",
                )
              : r.status === 429
                ? l("Terlalu banyak percobaan. Coba lagi nanti.", "Too many attempts. Try again later.")
                : l("Dokumen tidak bisa diunduh.", "The document cannot be downloaded."),
        );
        return;
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = info.fileName ?? fileNameFrom(r.headers.get("Content-Disposition"));
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDone(true);
      if (info.downloadsLeft !== null) setInfo({ ...info, downloadsLeft: info.downloadsLeft - 1 });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="verify-card">
      <section className="panel stack">
        <h1>{l("Dokumen dibagikan", "Shared document")}</h1>
        {failed && (
          <p className="error" role="alert">
            {failed}
          </p>
        )}
        {!info && !failed && <p className="muted">{l("Memuat…", "Loading…")}</p>}
        {info && (
          <>
            <div>
              <strong>{info.title ?? l("Dokumen berkata sandi", "Password-protected document")}</strong>
              <div className="muted small">
                {info.company}
                {info.number && ` · ${info.number} · ${l("versi", "version")} ${info.version}`}
              </div>
            </div>
            {info.fileName && (
              <p>
                {info.fileName} <span className="muted small">{size(info.size ?? 0)}</span>
              </p>
            )}
            <p className="muted small">
              {info.expiresAt && `${l("Berlaku s.d.", "Valid until")} ${formatDate(info.expiresAt, locale)}`}
              {info.downloadsLeft !== null &&
                ` · ${l("sisa unduhan", "downloads left")}: ${info.downloadsLeft}`}
            </p>
            <form className="stack" onSubmit={download}>
              {info.protected && (
                <label className="field">
                  <span>{l("Kata sandi", "Password")}</span>
                  <input
                    type="password"
                    required
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              )}
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary" disabled={busy || info.downloadsLeft === 0}>
                {busy ? l("Mengunduh…", "Downloading…") : l("Unduh dokumen", "Download document")}
              </button>
              {done && <p className="muted small">{l("Unduhan dimulai.", "Download started.")}</p>}
            </form>
          </>
        )}
      </section>
    </main>
  );
}
