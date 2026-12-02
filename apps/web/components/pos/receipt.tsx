"use client";

import { money } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { PosOrder } from "./common";

/** Struk kasir (lebar kertas 58/80 mm saat dicetak; layar menampilkan pratinjau). */
export function Receipt({ order }: { order: PosOrder }) {
  const { l, locale } = useI18n();
  const m = (v: string | number) => money(v, locale, 0);
  const r = order.receipt;
  const at = new Date(order.orderedAt);
  return (
    <div className="pos-receipt" aria-label={l("Struk", "Receipt")}>
      <div className="center">
        <strong>{r.company?.name}</strong>
        {r.company?.street && <div>{[r.company.street, r.company.city].filter(Boolean).join(", ")}</div>}
        {r.company?.npwp && <div>NPWP {r.company.npwp}</div>}
        {r.header && <div className="pre">{r.header}</div>}
      </div>
      <div className="sep" />
      <div className="row">
        <span>{order.name}</span>
        <span>
          {at.toLocaleDateString(locale === "id" ? "id-ID" : "en-GB")}{" "}
          {at.toLocaleTimeString(locale === "id" ? "id-ID" : "en-GB", { hour: "2-digit", minute: "2-digit" })}
        </span>
      </div>
      <div>
        {r.configName} · {order.session}
      </div>
      {order.partner && <div>{order.partner}</div>}
      <div className="sep" />
      {order.lines.map((ln) => (
        <div key={ln.id} className="item">
          <div>
            {ln.name}
            {ln.lot ? ` (${ln.lot})` : ""}
          </div>
          <div className="row">
            <span>
              {Number(ln.quantity).toLocaleString(locale === "id" ? "id-ID" : "en-US")} × {m(ln.priceUnit)}
              {Number(ln.discount) > 0 && ` −${Number(ln.discount)}%`}
            </span>
            <span>{m(ln.priceTotal)}</span>
          </div>
        </div>
      ))}
      <div className="sep" />
      <div className="row strong">
        <span>{l("TOTAL", "TOTAL")}</span>
        <span>{m(order.amountTotal)}</span>
      </div>
      {Number(order.amountTax) !== 0 && (
        <div className="row small">
          <span>
            {l("DPP", "Tax base")} {m(order.amountUntaxed)} · {l("PPN", "VAT")}
          </span>
          <span>{m(order.amountTax)}</span>
        </div>
      )}
      {order.payments.map((p) => (
        <div key={p.id} className="row">
          <span>{p.name}</span>
          <span>{m(p.amount)}</span>
        </div>
      ))}
      {Number(order.amountChange) > 0 && (
        <div className="row strong">
          <span>{l("Kembali", "Change")}</span>
          <span>{m(order.amountChange)}</span>
        </div>
      )}
      {order.refundOf && (
        <div className="strong">{l(`RETUR atas ${order.refundOf}`, `RETURN of ${order.refundOf}`)}</div>
      )}
      {order.pending && (
        <div className="small">
          {l(
            "Offline — nomor struk resmi dibuat saat tersambung.",
            "Offline — the official receipt number is issued once online.",
          )}
        </div>
      )}
      {order.state === "invoiced" && (
        <div className="small">
          {l("Faktur diterbitkan atas nama pelanggan.", "Invoice issued to the customer.")}
        </div>
      )}
      {r.footer && (
        <>
          <div className="sep" />
          <div className="center pre">{r.footer}</div>
        </>
      )}
    </div>
  );
}
