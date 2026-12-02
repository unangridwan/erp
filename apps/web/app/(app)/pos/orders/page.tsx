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
  orderedAt: string;
  state: "paid" | "invoiced";
  amountTotal: number;
  amountTax: number;
  sessionId: string;
  session: string;
  partner: string | null;
  user: string | null;
  refundOfId: string | null;
}

/** Transaksi kasir (struk), bisa disaring per sesi. */
export default function OrdersPage() {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get("sessionId");
    api<Row[]>(`/pos/orders${sessionId ? `?sessionId=${sessionId}` : ""}`).then(setRows, (e) =>
      setError(errorText(e)),
    );
  }, []);
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>{l("Transaksi kasir", "Register sales")}</h1>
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
                <th>{l("Struk", "Receipt")}</th>
                <th>{l("Waktu", "Time")}</th>
                <th>{l("Sesi", "Session")}</th>
                <th>{l("Pelanggan", "Customer")}</th>
                <th>{l("Petugas", "Cashier")}</th>
                <th className="num">{l("PPN", "VAT")}</th>
                <th className="num">{l("Total", "Total")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/pos/orders/${r.id}`}>{r.name}</Link>
                    {r.state === "invoiced" && <span className="badge"> {l("Faktur", "Invoiced")}</span>}
                    {r.refundOfId && <span className="badge warn"> {l("Retur", "Return")}</span>}
                  </td>
                  <td>
                    {new Date(r.orderedAt).toLocaleString(locale === "id" ? "id-ID" : "en-GB", {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </td>
                  <td>
                    <Link href={`/pos/sessions/${r.sessionId}`}>{r.session}</Link>
                  </td>
                  <td>{r.partner ?? "—"}</td>
                  <td>{r.user}</td>
                  <td className="num">{money(r.amountTax, locale, 0)}</td>
                  <td className="num">{money(r.amountTotal, locale, 0)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="muted">
                    {l("Belum ada transaksi.", "No sales yet.")}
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
