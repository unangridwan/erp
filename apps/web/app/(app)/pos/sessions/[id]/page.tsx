"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { errorText, type SessionSummary } from "../../../../../components/pos/common";
import { RelatedDocuments } from "../../../../../components/related-documents";
import { useMe } from "../../../../../components/me-context";
import { api } from "../../../../../lib/api";
import { queued } from "../../../../../lib/pos-store";
import { money } from "../../../../../lib/format";
import { useI18n } from "../../../../../lib/i18n";
import { NumberInput } from "../../../../../components/number-input";

/** Sesi kasir: ringkasan per metode bayar, kas masuk/keluar, tutup kasir (kas dihitung → selisih). */
export default function SessionPage() {
  const { id } = useParams<{ id: string }>();
  const { l, locale } = useI18n();
  const me = useMe();
  const [s, setS] = useState<SessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counted, setCounted] = useState("");
  const [move, setMove] = useState({ kind: "out", amount: "", reason: "" });
  const m = (v: string | number | null) => money(v ?? 0, locale, 0);
  const [pending, setPending] = useState(0);
  useEffect(() => {
    void queued(id).then((q) => setPending(q.length));
  }, [id]);
  const load = useCallback(
    () => api<SessionSummary>(`/pos/sessions/${id}`).then(setS, (e) => setError(errorText(e))),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  async function close(e: FormEvent) {
    e.preventDefault();
    await run(() =>
      api(`/pos/sessions/${id}/close`, { method: "POST", body: { countedCash: Number(counted) || 0 } }),
    );
  }
  async function cashMove(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api(`/pos/sessions/${id}/cash-moves`, {
        method: "POST",
        body: { kind: move.kind, amount: Number(move.amount), reason: move.reason },
      });
      setMove({ kind: "out", amount: "", reason: "" });
    });
  }

  if (!s)
    return error ? <p className="error">{error}</p> : <p className="muted">{l("Memuat…", "Loading…")}</p>;
  const open = s.state === "open";
  const diff = Number(counted || 0) - s.expectedCash;
  const hasCash = s.byMethod.some((x) => x.kind === "cash");
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>
            <Link href="/pos/sessions">{l("Sesi kasir", "Register sessions")}</Link> / {s.name}
          </h1>
          <span className={`badge ${open ? "warn" : ""}`}>
            {open ? l("Terbuka", "Open") : l("Ditutup", "Closed")}
          </span>
        </div>
        {open && s.userId === me.userId && (
          <div className="cp-right">
            <Link className="button primary" href={`/pos/register/${s.id}`}>
              {l("Kembali ke kasir", "Back to register")}
            </Link>
          </div>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="cards">
        <div className="card">
          <span className="muted small">{l("Transaksi", "Sales")}</span>
          <strong>{s.orders}</strong>
          {s.invoiced > 0 && (
            <span className="muted small">{l(`${s.invoiced} dengan faktur`, `${s.invoiced} invoiced`)}</span>
          )}
        </div>
        <div className="card">
          <span className="muted small">{l("Penjualan", "Revenue")}</span>
          <strong>{m(s.amountTotal)}</strong>
          <span className="muted small">
            {l("PPN", "VAT")} {m(s.amountTax)}
          </span>
        </div>
        {hasCash && (
          <div className="card">
            <span className="muted small">{l("Kas seharusnya", "Expected cash")}</span>
            <strong>{m(s.expectedCash)}</strong>
            <span className="muted small">
              {l("Saldo awal", "Opening")} {m(s.openingCash)}
            </span>
          </div>
        )}
        {!open && hasCash && (
          <div className="card">
            <span className="muted small">{l("Selisih kas", "Cash difference")}</span>
            <strong className={Number(s.difference) < 0 ? "error" : ""}>{m(s.difference)}</strong>
            <span className="muted small">
              {l("Dihitung", "Counted")} {m(s.countedCash)}
            </span>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>{l("Per metode bayar", "By payment method")}</h2>
        <table className="table">
          <tbody>
            {s.byMethod.map((x) => (
              <tr key={x.methodId}>
                <td>{x.name}</td>
                <td className="num">{m(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          <Link href={`/pos/orders?sessionId=${s.id}`}>
            {l("Lihat transaksi sesi ini", "View this session's sales")}
          </Link>
        </p>
      </section>

      {hasCash && (
        <section className="panel">
          <h2>{l("Kas masuk / keluar", "Cash in / out")}</h2>
          {s.cashMoves.length > 0 && (
            <table className="table">
              <tbody>
                {s.cashMoves.map((c) => (
                  <tr key={c.id}>
                    <td>{c.kind === "in" ? l("Masuk", "In") : l("Keluar", "Out")}</td>
                    <td>{c.reason}</td>
                    <td className="num">{m(c.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open && (
            <form className="inline-panel" onSubmit={cashMove}>
              <label className="field">
                <span>{l("Jenis", "Type")}</span>
                <select value={move.kind} onChange={(e) => setMove({ ...move, kind: e.target.value })}>
                  <option value="out">{l("Keluar (setor/ambil)", "Out (deposit/withdraw)")}</option>
                  <option value="in">{l("Masuk (tambah modal)", "In (add float)")}</option>
                </select>
              </label>
              <label className="field">
                <span>{l("Nominal", "Amount")}</span>
                <NumberInput
                  className="num"
                  inputMode="decimal"
                  required
                  value={move.amount}
                  onChange={(e) => setMove({ ...move, amount: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{l("Keterangan", "Reason")}</span>
                <input
                  required
                  value={move.reason}
                  onChange={(e) => setMove({ ...move, reason: e.target.value })}
                />
              </label>
              <div className="form-actions">
                <button>{l("Catat", "Record")}</button>
              </div>
            </form>
          )}
        </section>
      )}

      {open && (
        <section className="panel">
          <h2>{l("Tutup kasir", "Close register")}</h2>
          <form className="inline-panel" onSubmit={close}>
            {hasCash && (
              <label className="field">
                <span>{l("Kas dihitung di laci", "Cash counted in the drawer")}</span>
                <NumberInput
                  className="num"
                  inputMode="decimal"
                  required
                  value={counted}
                  onChange={(e) => setCounted(e.target.value)}
                />
              </label>
            )}
            {hasCash && counted !== "" && (
              <p className={diff === 0 ? "muted" : "error"}>
                {diff === 0
                  ? l("Kas sesuai.", "Cash matches.")
                  : l(`Selisih ${m(diff)} akan dijurnal.`, `A difference of ${m(diff)} will be posted.`)}
              </p>
            )}
            {pending > 0 && (
              <p className="error">
                {l(
                  `${pending} transaksi offline di perangkat ini belum terkirim. Buka layar kasir saat online untuk mengirimnya sebelum menutup.`,
                  `${pending} offline sales on this device are not synced yet. Open the register while online to sync them before closing.`,
                )}
              </p>
            )}
            <div className="form-actions">
              <button className="primary" disabled={pending > 0}>
                {l("Tutup & buat jurnal", "Close & post entry")}
              </button>
            </div>
          </form>
        </section>
      )}
      <RelatedDocuments model="pos_session" id={s.id} />
    </>
  );
}
