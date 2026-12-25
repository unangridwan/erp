import { ApiError } from "../../lib/api";

export const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

export interface CatalogProduct {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  category: string | null;
  productType: "storable" | "consumable" | "service";
  tracking: "none" | "lot" | "serial";
  price: number;
  taxIds: string[];
  stock: number | null;
}

export interface Catalog {
  company?: { name: string; npwp: string | null; street: string | null; city: string | null };
  config: {
    id: string;
    name: string;
    pricesIncludeTax: boolean;
    receiptHeader: string | null;
    receiptFooter: string | null;
  };
  currency: { code: string; decimals: number };
  taxes: { id: string; name: string; amount: string; baseRatio: string }[];
  methods: { id: string; name: string; kind: "cash" | "bank" | "qris" | "card" | "transfer" }[];
  products: CatalogProduct[];
}

export interface PosOrder {
  id: string;
  name: string;
  orderedAt: string;
  state: "paid" | "invoiced";
  session: string;
  refundOf?: string | null;
  refundOfId?: string | null;
  /** Sisa jumlah per baris yang masih bisa diretur. */
  refundable?: Record<string, number>;
  /** Transaksi offline yang belum terkirim ke server. */
  pending?: boolean;
  sessionId: string;
  partner: string | null;
  amountUntaxed: string;
  amountTax: string;
  amountTotal: string;
  amountPaid: string;
  amountChange: string;
  pickingId: string | null;
  invoiceMoveId: string | null;
  lines: {
    id: string;
    productId?: string;
    name: string;
    quantity: string;
    priceUnit: string;
    discount: string;
    priceSubtotal: string;
    priceTax: string;
    priceTotal: string;
    lot: string | null;
  }[];
  payments: { id: string; name: string; kind: string; amount: string }[];
  receipt: {
    company: { name: string; npwp: string | null; street: string | null; city: string | null } | undefined;
    configName: string;
    header: string | null;
    footer: string | null;
    pricesIncludeTax: boolean;
  };
}

export interface SessionSummary {
  id: string;
  name: string;
  state: "open" | "closed";
  userId: string;
  openedAt: string;
  closedAt: string | null;
  openingCash: string;
  countedCash: string | null;
  difference: string | null;
  moveId: string | null;
  config: { id: string; name: string };
  orders: number;
  invoiced: number;
  amountTotal: number;
  amountUntaxed: number;
  amountTax: number;
  byMethod: { methodId: string; name: string; kind: string; amount: number }[];
  cashMoves: { id: string; kind: "in" | "out"; amount: string; reason: string; createdAt: string }[];
  cashIn: number;
  cashOut: number;
  expectedCash: number;
}

/** Id transaksi buatan kasir (dikirim ulang aman). */
export const newClientUid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Koneksi putus / API tak terjangkau, termasuk 502–504 dari proxy (bukan penolakan server): transaksinya mungkin sudah
 * tersimpan, jadi dikirim ulang dengan `clientUid` yang sama.
 */
export const isNetworkError = (e: unknown) =>
  (e instanceof ApiError && [0, 502, 503, 504].includes(e.status)) ||
  (typeof navigator !== "undefined" && navigator.onLine === false);
