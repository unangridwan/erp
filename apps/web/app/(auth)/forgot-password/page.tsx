"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { useHydrated } from "../../../lib/use-hydrated";

/** Minta tautan atur ulang kata sandi. Jawabannya sama, terdaftar atau tidak, agar akun tidak bisa ditebak. */
export default function ForgotPasswordPage() {
  const { t, l } = useI18n();
  const [tenant, setTenant] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  useEffect(() => {
    setTenant(new URLSearchParams(window.location.search).get("tenant") ?? "");
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/password/forgot", {
        method: "POST",
        body: Object.fromEntries(new FormData(e.currentTarget)),
      });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <form className="panel" onSubmit={onSubmit}>
        <h1>{l("Lupa kata sandi", "Forgot password")}</h1>
        {sent ? (
          <p role="status">
            {l(
              "Bila akun itu terdaftar, tautan atur ulang sudah dikirim ke emailnya. Tautan berlaku 60 menit.",
              "If that account exists, a reset link has been sent to its email. The link is valid for 60 minutes.",
            )}
          </p>
        ) : (
          <>
            <label className="field">
              <span>{t("auth.tenant")}</span>
              <input
                name="tenantSlug"
                required
                value={tenant}
                autoComplete="organization"
                onChange={(e) => setTenant(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{t("auth.email")}</span>
              <input name="email" type="email" required autoComplete="email" />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy || !hydrated}>
              {busy ? t("auth.processing") : l("Kirim tautan", "Send link")}
            </button>
          </>
        )}
        <p>
          <Link href="/login">{l("Kembali ke halaman masuk", "Back to sign in")}</Link>
        </p>
      </form>
    </main>
  );
}
