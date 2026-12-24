"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, session } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";

/** Token dibawa di fragment URL (#token=…) agar tidak terkirim ke server/log. */
export default function ResetPasswordPage() {
  const { t, l } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
    setToken(value);
    setMissing(!value);
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setError(null);
    if (data.get("password") !== data.get("repeat"))
      return setError(l("Kata sandi tidak sama", "Passwords do not match"));
    setBusy(true);
    try {
      await api("/auth/password/reset", { method: "POST", body: { token, password: data.get("password") } });
      session.clear();
      setDone(true);
    } catch (err) {
      const field = err instanceof ApiError ? err.fieldErrors.password : undefined;
      setError(field ?? (err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <form className="panel" onSubmit={onSubmit}>
        <h1>{l("Atur ulang kata sandi", "Reset password")}</h1>
        {done && (
          <p role="status">
            {l(
              "Kata sandi disimpan. Silakan masuk dengan kata sandi baru.",
              "Password saved. Please sign in with your new password.",
            )}
          </p>
        )}
        {missing && (
          <p className="error" role="alert">
            {l("Tautan tidak valid. Minta tautan baru.", "This link is invalid. Request a new one.")}
          </p>
        )}
        {token && !done && (
          <>
            <label className="field">
              <span>{l("Kata sandi baru", "New password")}</span>
              <input name="password" type="password" minLength={10} required autoComplete="new-password" />
            </label>
            <label className="field">
              <span>{l("Ulangi kata sandi baru", "Repeat new password")}</span>
              <input name="repeat" type="password" minLength={10} required autoComplete="new-password" />
            </label>
            <button className="primary" disabled={busy}>
              {busy ? t("auth.processing") : l("Simpan kata sandi", "Save password")}
            </button>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <p>
          {done ? (
            <Link href="/login">{t("auth.login")}</Link>
          ) : (
            <Link href="/forgot-password">{l("Minta tautan baru", "Request a new link")}</Link>
          )}
        </p>
      </form>
    </main>
  );
}
