"use client";

import { posChange, posTotals, quickCash, type PosPaymentKind } from "@erp/shared";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { money } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { Modal, toast } from "../feedback";
import { RefSelect } from "../ref-select";
import {
  errorText,
  newClientUid,
  type Catalog,
  type CatalogProduct,
  type PosOrder,
  type SessionSummary,
} from "./common";
import { Receipt } from "./receipt";

interface CartLine {
  key: string;
  product: CatalogProduct;
  quantity: number;
  discount: number;
  lot: { id: string; name: string } | null;
}
interface PayLine {
  methodId: string;
  amount: string;
}

/**
 * Layar kasir: cari/pindai (pemindai barcode = keyboard + Enter), grid produk per kategori, keranjang, bayar
 * (beberapa metode, nominal cepat, kembalian), faktur opsional, lalu struk.
 */
export function Register({ sessionId }: { sessionId: string }) {
  const { l, locale } = useI18n();
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<PosOrder | null>(null);
  const [showCart, setShowCart] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const m = (v: string | number) => money(v, locale, 0);

  const load = useCallback(async () => {
    try {
      const s = await api<SessionSummary>(`/pos/sessions/${sessionId}`);
      setSession(s);
      if (s.state === "open") setCatalog(await api<Catalog>(`/pos/configs/${s.config.id}/catalog`));
    } catch (e) {
      setError(errorText(e));
    }
  }, [sessionId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!paying && !receipt) search.current?.focus();
  }, [paying, receipt, cart.length]);

  const categories = useMemo(
    () =>
      [...new Set((catalog?.products ?? []).map((p) => p.category).filter((c): c is string => !!c))].sort(),
    [catalog],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (catalog?.products ?? [])
      .filter((p) => !category || p.category === category)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.barcode === query.trim(),
      )
      .slice(0, 120);
  }, [catalog, query, category]);

  const totals = useMemo(() => {
    if (!catalog) return null;
    return posTotals(
      cart.map((c) => ({
        quantity: c.quantity,
        priceUnit: c.product.price,
        discount: c.discount,
        taxIds: c.product.taxIds,
      })),
      catalog.taxes,
      { includeTax: catalog.config.pricesIncludeTax, decimals: catalog.currency.decimals },
    );
  }, [cart, catalog]);
  // Dengan faktur, total dihitung seperti faktur (bisa selisih pembulatan beberapa rupiah).
  const invoiceTotal = useMemo(() => {
    if (!catalog || !cart.length) return 0;
    return Number(
      posTotals(
        cart.map((c) => ({
          quantity: c.quantity,
          priceUnit: c.product.price,
          discount: c.discount,
          taxIds: c.product.taxIds,
        })),
        catalog.taxes,
        { includeTax: catalog.config.pricesIncludeTax, invoice: true, decimals: catalog.currency.decimals },
      ).amountTotal,
    );
  }, [cart, catalog]);

  const add = (product: CatalogProduct, lot: { id: string; name: string } | null = null) => {
    if (product.tracking !== "none" && product.productType === "storable" && !lot) {
      toast.info(
        l(`Pindai nomor lot/serial ${product.name}`, `Scan the lot/serial number of ${product.name}`),
      );
      return;
    }
    setCart((c) => {
      const key = `${product.id}:${lot?.id ?? ""}`;
      const found = c.find((x) => x.key === key);
      if (found && product.tracking === "serial") {
        toast.error(l("Nomor serial sudah di keranjang", "Serial number already in the cart"));
        return c;
      }
      return found
        ? c.map((x) => (x.key === key ? { ...x, quantity: x.quantity + 1 } : x))
        : [...c, { key, product, quantity: 1, discount: 0, lot }];
    });
    setQuery("");
  };

  async function onSearch(e: FormEvent) {
    e.preventDefault();
    const code = query.trim();
    if (!code || !catalog) return;
    const exact = catalog.products.find(
      (p) => p.barcode === code || p.sku.toLowerCase() === code.toLowerCase(),
    );
    if (exact) return add(exact);
    if (visible.length === 1) return add(visible[0]!);
    try {
      const r = await api<{ productId: string; lot: { id: string; name: string } | null }>(
        `/pos/barcode?code=${encodeURIComponent(code)}`,
      );
      const p = catalog.products.find((x) => x.id === r.productId);
      if (p) add(p, r.lot);
    } catch (err) {
      if (!visible.length) toast.error(errorText(err));
    }
  }

  const update = (key: string, patch: Partial<CartLine>) =>
    setCart((c) => c.map((x) => (x.key === key ? { ...x, ...patch } : x)).filter((x) => x.quantity > 0));

  if (error) return <p className="error">{error}</p>;
  if (!session) return <p className="muted">{l("Memuat…", "Loading…")}</p>;
  if (session.state !== "open")
    return (
      <p>
        {l("Sesi kasir sudah ditutup.", "The register session is closed.")}{" "}
        <Link href="/pos">{l("Kembali ke kasir", "Back to registers")}</Link>
      </p>
    );
  if (!catalog) return <p className="muted">{l("Memuat katalog…", "Loading catalog…")}</p>;

  const count = cart.reduce((a, c) => a + c.quantity, 0);
  return (
    <div className="pos-screen">
      <section className="pos-products">
        <div className="pos-top">
          <form onSubmit={onSearch} className="pos-search">
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={l("Cari atau pindai barcode…", "Search or scan a barcode…")}
              aria-label={l("Cari atau pindai barcode", "Search or scan a barcode")}
              autoComplete="off"
            />
          </form>
          <Link href={`/pos/sessions/${session.id}`} className="button">
            {session.name} · {l("Tutup kasir", "Close register")}
          </Link>
        </div>
        {categories.length > 0 && (
          <div className="pos-cats" role="tablist">
            <button type="button" className={!category ? "active" : ""} onClick={() => setCategory(null)}>
              {l("Semua", "All")}
            </button>
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                className={category === c ? "active" : ""}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>
        )}
        <div className="pos-grid">
          {visible.map((p) => (
            <button key={p.id} type="button" className="pos-tile" onClick={() => add(p)}>
              <span className="pos-tile-name">{p.name}</span>
              <span className="muted small">{p.sku}</span>
              <strong>{m(p.price)}</strong>
              {p.stock !== null && (
                <span className={`small ${p.stock <= 0 ? "pos-out" : "muted"}`}>
                  {l("Stok", "Stock")} {p.stock.toLocaleString(locale === "id" ? "id-ID" : "en-US")}
                </span>
              )}
            </button>
          ))}
          {!visible.length && <p className="muted">{l("Produk tidak ditemukan.", "No products found.")}</p>}
        </div>
      </section>

      <aside className={`pos-cart${showCart ? " open" : ""}`} aria-label={l("Keranjang", "Cart")}>
        <button type="button" className="pos-cart-toggle" onClick={() => setShowCart((v) => !v)}>
          {l("Keranjang", "Cart")} ({count}) · {m(totals?.amountTotal ?? 0)}
        </button>
        <ul className="pos-lines">
          {cart.map((c, i) => (
            <li key={c.key}>
              <div className="pos-line-head">
                <strong>{c.product.name}</strong>
                <span>{m(totals?.lines[i]?.total ?? 0)}</span>
              </div>
              {c.lot && <div className="muted small">{c.lot.name}</div>}
              <div className="pos-line-edit">
                <button
                  type="button"
                  aria-label={l("Kurangi", "Decrease")}
                  onClick={() => update(c.key, { quantity: c.quantity - 1 })}
                >
                  −
                </button>
                <input
                  className="num"
                  inputMode="decimal"
                  aria-label={l("Jumlah", "Quantity")}
                  value={c.quantity}
                  onChange={(e) => {
                    const v = Number(e.target.value.replace(",", "."));
                    if (Number.isFinite(v)) update(c.key, { quantity: v });
                  }}
                />
                <button
                  type="button"
                  aria-label={l("Tambah", "Increase")}
                  disabled={c.product.tracking === "serial"}
                  onClick={() => update(c.key, { quantity: c.quantity + 1 })}
                >
                  +
                </button>
                <span className="muted small">× {m(c.product.price)}</span>
                <label className="pos-disc">
                  <span className="muted small">{l("Disk %", "Disc %")}</span>
                  <input
                    className="num"
                    inputMode="decimal"
                    value={c.discount || ""}
                    onChange={(e) =>
                      update(c.key, { discount: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })
                    }
                  />
                </label>
                <button type="button" className="link danger" onClick={() => update(c.key, { quantity: 0 })}>
                  {l("Hapus", "Remove")}
                </button>
              </div>
            </li>
          ))}
          {!cart.length && <li className="muted">{l("Keranjang kosong.", "The cart is empty.")}</li>}
        </ul>
        <div className="pos-total">
          {totals && Number(totals.amountTax) !== 0 && (
            <div className="muted small">
              {l("DPP", "Tax base")} {m(totals.amountUntaxed)} · {l("PPN", "VAT")} {m(totals.amountTax)}
              {catalog.config.pricesIncludeTax ? l(" (termasuk)", " (included)") : ""}
            </div>
          )}
          <div className="pos-total-row">
            <span>{l("Total", "Total")}</span>
            <strong>{m(totals?.amountTotal ?? 0)}</strong>
          </div>
          <div className="pos-actions">
            <button type="button" disabled={!cart.length} onClick={() => setCart([])}>
              {l("Batal", "Clear")}
            </button>
            <button type="button" className="primary" disabled={!cart.length} onClick={() => setPaying(true)}>
              {l("Bayar", "Pay")}
            </button>
          </div>
        </div>
      </aside>

      {paying && totals && (
        <PayDialog
          catalog={catalog}
          total={Number(totals.amountTotal)}
          invoiceTotal={invoiceTotal}
          onClose={() => setPaying(false)}
          onSubmit={async (payments, partnerId, invoice) => {
            const order = await api<PosOrder>("/pos/orders", {
              method: "POST",
              body: {
                sessionId,
                clientUid: newClientUid(),
                partnerId: partnerId || null,
                invoice,
                lines: cart.map((c) => ({
                  productId: c.product.id,
                  lotId: c.lot?.id ?? null,
                  quantity: c.quantity,
                  discount: c.discount,
                })),
                payments: payments.map((p) => ({ methodId: p.methodId, amount: Number(p.amount) })),
              },
            });
            setPaying(false);
            setCart([]);
            setReceipt(order);
            setCatalog((cat) =>
              cat
                ? {
                    ...cat,
                    products: cat.products.map((p) => {
                      const sold = cart
                        .filter((c) => c.product.id === p.id)
                        .reduce((a, c) => a + c.quantity, 0);
                      return sold && p.stock !== null ? { ...p, stock: p.stock - sold } : p;
                    }),
                  }
                : cat,
            );
          }}
        />
      )}
      {receipt && (
        <Modal
          open
          title={l("Transaksi berhasil", "Sale completed")}
          onClose={() => setReceipt(null)}
          footer={
            <>
              <button type="button" onClick={() => window.print()}>
                {l("Cetak struk", "Print receipt")}
              </button>
              <button type="button" className="primary" autoFocus onClick={() => setReceipt(null)}>
                {l("Transaksi baru", "New sale")}
              </button>
            </>
          }
        >
          {Number(receipt.amountChange) > 0 && (
            <p className="pos-change">
              {l("Kembalian", "Change")} <strong>{m(receipt.amountChange)}</strong>
            </p>
          )}
          <Receipt order={receipt} />
        </Modal>
      )}
    </div>
  );
}

function PayDialog({
  catalog,
  total: retailTotal,
  invoiceTotal,
  onClose,
  onSubmit,
}: {
  catalog: Catalog;
  total: number;
  invoiceTotal: number;
  onClose: () => void;
  onSubmit: (payments: PayLine[], partnerId: string, invoice: boolean) => Promise<void>;
}) {
  const { l, locale } = useI18n();
  const m = (v: string | number) => money(v, locale, 0);
  const cashId = catalog.methods.find((x) => x.kind === "cash")?.id ?? catalog.methods[0]!.id;
  const [lines, setLines] = useState<PayLine[]>([{ methodId: cashId, amount: String(retailTotal) }]);
  const [partnerId, setPartnerId] = useState("");
  const [invoice, setInvoice] = useState(false);
  const total = invoice ? invoiceTotal : retailTotal;
  useEffect(() => {
    // Ganti mode faktur: sesuaikan nominal satu-satunya baris bila masih sama dengan total lama.
    setLines((ls) =>
      ls.length === 1 && [retailTotal, invoiceTotal].includes(Number(ls[0]!.amount))
        ? [{ ...ls[0]!, amount: String(total) }]
        : ls,
    );
  }, [total, retailTotal, invoiceTotal]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = (id: string) => catalog.methods.find((x) => x.id === id)?.kind as PosPaymentKind;
  const check = posChange(
    total,
    lines.map((p) => ({ amount: Number(p.amount) || 0, cash: kind(p.methodId) === "cash" })),
  );
  const paid = Number(check.paid);
  const setAmount = (i: number, v: string) =>
    setLines((ls) => ls.map((x, j) => (j === i ? { ...x, amount: v } : x)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (check.error) return setError(check.error);
    setBusy(true);
    setError(null);
    try {
      await onSubmit(
        lines.filter((p) => Number(p.amount) !== 0),
        partnerId,
        invoice,
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      wide
      title={`${l("Bayar", "Pay")} ${m(total)}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            {l("Kembali", "Back")}
          </button>
          <button type="submit" form="pos-pay" className="primary" disabled={busy || !!check.error}>
            {busy ? l("Memproses…", "Processing…") : l("Selesaikan", "Complete")}
          </button>
        </>
      }
    >
      <form id="pos-pay" className="stack" onSubmit={submit}>
        {lines.map((p, i) => (
          <div key={i} className="pos-pay-line">
            <select
              aria-label={l("Metode", "Method")}
              value={p.methodId}
              onChange={(e) =>
                setLines((ls) => ls.map((x, j) => (j === i ? { ...x, methodId: e.target.value } : x)))
              }
            >
              {catalog.methods.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <input
              className="num"
              inputMode="decimal"
              aria-label={l("Nominal", "Amount")}
              value={p.amount}
              autoFocus={i === lines.length - 1}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setAmount(i, e.target.value.replace(/[^\d.]/g, ""))}
            />
            {lines.length > 1 && (
              <button
                type="button"
                className="link danger"
                onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
              >
                {l("Hapus", "Remove")}
              </button>
            )}
          </div>
        ))}
        {kind(lines.at(-1)!.methodId) === "cash" && (
          <div className="pos-quick">
            {quickCash(Math.max(0, total - (paid - (Number(lines.at(-1)!.amount) || 0)))).map((v) => (
              <button key={v} type="button" onClick={() => setAmount(lines.length - 1, String(v))}>
                {m(v)}
              </button>
            ))}
          </div>
        )}
        {lines.length < catalog.methods.length && (
          <button
            type="button"
            className="link"
            onClick={() => {
              const next = catalog.methods.find((x) => !lines.some((p) => p.methodId === x.id))!;
              setLines((ls) => [...ls, { methodId: next.id, amount: String(Math.max(0, total - paid)) }]);
            }}
          >
            + {l("Metode lain (bayar terpisah)", "Another method (split payment)")}
          </button>
        )}
        <div className="pos-pay-sum">
          <span>
            {l("Dibayar", "Paid")} {m(paid)}
          </span>
          <strong className={check.error ? "error" : ""}>
            {check.error ? check.error : `${l("Kembalian", "Change")} ${m(check.change)}`}
          </strong>
        </div>
        <details>
          <summary>{l("Pelanggan & faktur", "Customer & invoice")}</summary>
          <div className="inline-panel">
            <label className="field">
              <span>{l("Pelanggan", "Customer")}</span>
              <RefSelect
                name="partnerId"
                resource="partners"
                display="name"
                value={partnerId}
                onChange={setPartnerId}
              />
            </label>
            <label className="check">
              <input type="checkbox" checked={invoice} onChange={(e) => setInvoice(e.target.checked)} />
              {l("Buatkan faktur", "Issue an invoice")}
            </label>
          </div>
        </details>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
