"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { errorText } from "../../../../components/pos/common";
import { api } from "../../../../lib/api";
import { money } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";

interface Row {
  id: string;
  name: string;
  state: "open" | "closed";
  openedAt: string;
  closedAt: string | null;
  config: string;
  user: string | null;
  orders: number;
  total: number;
  difference: string | null;
}

/** Daftar sesi kasir (kasir melihat sesinya sendiri; pengelola melihat semua). */
export default function SessionsPage() {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Row[]>("/pos/sessions").then(setRows, (e) => setError(errorText(e)));
  }, []);
  const dt = (v: string | null) =>
    v
      ? new Date(v).toLocaleString(locale === "id" ? "id-ID" : "en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "—";
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>{l("Sesi kasir", "Register sessions")}</h1>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {!rows ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{l("Sesi", "Session")}</th>
                <th>{l("Kasir", "Register")}</th>
                <th>{l("Petugas", "Cashier")}</th>
                <th>{l("Dibuka", "Opened")}</th>
                <th>{l("Ditutup", "Closed")}</th>
                <th className="num">{l("Transaksi", "Sales")}</th>
                <th className="num">{l("Total", "Total")}</th>
                <th className="num">{l("Selisih kas", "Cash diff.")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/pos/sessions/${r.id}`}>{r.name}</Link>
                    {r.state === "open" && <span className="badge warn"> {l("Terbuka", "Open")}</span>}
                  </td>
                  <td>{r.config}</td>
                  <td>{r.user}</td>
                  <td>{dt(r.openedAt)}</td>
                  <td>{dt(r.closedAt)}</td>
                  <td className="num">{r.orders}</td>
                  <td className="num">{money(r.total, locale, 0)}</td>
                  <td className="num">{r.difference === null ? "—" : money(r.difference, locale, 0)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    {l("Belum ada sesi.", "No sessions yet.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
