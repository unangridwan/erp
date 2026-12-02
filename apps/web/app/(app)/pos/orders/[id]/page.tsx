"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { errorText, type PosOrder } from "../../../../../components/pos/common";
import { Receipt } from "../../../../../components/pos/receipt";
import { RelatedDocuments } from "../../../../../components/related-documents";
import { api } from "../../../../../lib/api";
import { useI18n } from "../../../../../lib/i18n";

/** Detail transaksi kasir: struk (bisa dicetak ulang) dan dokumen terkait (pengiriman, faktur, sesi). */
export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const { l } = useI18n();
  const [order, setOrder] = useState<PosOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<PosOrder>(`/pos/orders/${id}`).then(setOrder, (e) => setError(errorText(e)));
  }, [id]);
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
          <button type="button" onClick={() => window.print()}>
            {l("Cetak ulang struk", "Reprint receipt")}
          </button>
        </div>
      </header>
      <section className="panel">
        <Receipt order={order} />
      </section>
      <RelatedDocuments model="pos_order" id={order.id} />
    </>
  );
}
