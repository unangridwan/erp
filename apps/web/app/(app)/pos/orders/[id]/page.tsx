"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { errorText, newClientUid, type PosOrder } from "../../../../../components/pos/common";
import { Receipt } from "../../../../../components/pos/receipt";
import { RelatedDocuments } from "../../../../../components/related-documents";
import { useMe } from "../../../../../components/me-context";
import { api } from "../../../../../lib/api";
import { money } from "../../../../../lib/format";
import { useI18n } from "../../../../../lib/i18n";
import { can } from "../../../../../lib/resources";
import { NumberInput } from "../../../../../components/number-input";

interface RegisterRow {
  id: string;
  name: string;
  session: { id: string; name: string; userId: string } | null;
}

/** Detail transaksi kasir: struk (cetak ulang), retur dari struk, dan dokumen terkait. */
export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const { l, locale } = useI18n();
  const me = useMe();
  const router = useRouter();
  const [order, setOrder] = useState<PosOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refundUid = useRef("");
  const [refund, setRefund] = useState<Record<string, string> | null>(null);
  const [session, setSession] = useState<{
    id: string;
    name: string;
    methods: { id: string; name: string }[];
  } | null>(null);
  const [methodId, setMethodId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<PosOrder>(`/pos/orders/${id}`).then(setOrder, (e) => setError(errorText(e)));
  }, [id]);

  const refundable = order?.refundable ?? {};
  const canRefund =
    can(me.permissions, "pos.write") &&
    !!order &&
    !order.refundOf &&
    order.state === "paid" &&
    Object.values(refundable).some((v) => v > 0);

  async function startRefund() {
    setError(null);
    try {
      const regs = await api<RegisterRow[]>("/pos/registers");
      const mine = regs.find((r) => r.session?.userId === me.userId);
      if (!mine?.session) {
        setError(
          l(
            "Buka sesi kasir Anda dulu untuk melayani retur.",
            "Open your register session first to process a return.",
          ),
        );
        return;
      }
      const cat = await api<{ methods: { id: string; name: string; kind: string }[] }>(
        `/pos/configs/${mine.id}/catalog`,
      );
      setSession({ id: mine.session.id, name: mine.session.name, methods: cat.methods });
      setMethodId(cat.methods.find((m) => m.kind === "cash")?.id ?? cat.methods[0]?.id ?? "");
      setRefund({});
      refundUid.current = newClientUid();
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Nilai pengembalian = proporsi total baris asal.
  const amount = useMemo(() => {
    if (!order || !refund) return 0;
    return order.lines.reduce((a, ln) => {
      const q = Number(refund[ln.id] || 0);
      return a + (q && Number(ln.quantity) ? (Number(ln.priceTotal) * q) / Number(ln.quantity) : 0);
    }, 0);
  }, [order, refund]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!order || !refund || !session) return;
    setBusy(true);
    setError(null);
    try {
      const lines = Object.entries(refund)
        .map(([lineId, q]) => ({ lineId, quantity: Number(q) }))
        .filter((x) => x.quantity > 0);
      const preview = await api<PosOrder>(`/pos/orders/${order.id}/refund`, {
        method: "POST",
        body: {
          sessionId: session.id,
          clientUid: refundUid.current,
          reason: reason || null,
          lines,
          payments: [{ methodId }],
        },
      });
      router.push(`/pos/orders/${preview.id}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  if (!order)
    return error ? <p className="error">{error}</p> : <p className="muted">{l("Memuat…", "Loading…")}</p>;
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>
            <Link href="/pos/orders">{l("Transaksi kasir", "Register sales")}</Link> / {order.name}
          </h1>
        </div>
        <div className="cp-right">
          {canRefund && !refund && (
            <button type="button" onClick={startRefund}>
              {l("Retur", "Return")}
            </button>
          )}
          <button type="button" onClick={() => window.print()}>
            {l("Cetak ulang struk", "Reprint receipt")}
          </button>
        </div>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {refund && session && (
        <form className="panel stack" onSubmit={submit}>
          <h2>
            {l("Retur barang", "Return items")} · {session.name}
          </h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{l("Barang", "Item")}</th>
                  <th className="num">{l("Bisa diretur", "Returnable")}</th>
                  <th className="num">{l("Diretur", "Return qty")}</th>
                </tr>
              </thead>
              <tbody>
                {order.lines
                  .filter((ln) => (refundable[ln.id] ?? 0) > 0)
                  .map((ln) => (
                    <tr key={ln.id}>
                      <td>{ln.name}</td>
                      <td className="num">{refundable[ln.id]}</td>
                      <td className="num">
                        <NumberInput
                          className="num"
                          inputMode="decimal"
                          aria-label={l(`Jumlah retur ${ln.name}`, `Return quantity ${ln.name}`)}
                          value={refund[ln.id] ?? ""}
                          onChange={(e) => setRefund({ ...refund, [ln.id]: e.target.value })}
                        />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="inline-panel">
            <label className="field">
              <span>{l("Kembalikan dana lewat", "Refund via")}</span>
              <select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
                {session.methods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{l("Alasan", "Reason")}</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <p>
            {l("Perkiraan dana dikembalikan", "Estimated refund")}{" "}
            <strong>{money(Math.round(amount), locale, 0)}</strong>
          </p>
          <div className="form-actions">
            <button className="primary" disabled={busy || amount <= 0}>
              {l("Proses retur", "Process return")}
            </button>
            <button type="button" onClick={() => setRefund(null)}>
              {l("Batal", "Cancel")}
            </button>
          </div>
        </form>
      )}
      <section className="panel">
        <Receipt order={order} />
      </section>
      <RelatedDocuments model="pos_order" id={order.id} />
    </>
  );
}
