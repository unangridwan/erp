import { Decimal } from "decimal.js";
import { z } from "zod";
import { computeInvoice, type TaxRule } from "./accounting.js";

/**
 * Kasir (POS). Harga di kasir umumnya **termasuk pajak** (harga label = yang dibayar); DPP & PPN dipecah dari harga
 * bruto per baris sehingga total struk selalu sama dengan jumlah harga label. Bila pembeli meminta faktur, transaksi
 * dihitung seperti faktur biasa (`computeInvoice`, harga satuan sebelum pajak) agar sama persis dengan fakturnya.
 */
export const POS_PAYMENT_KIND_VALUES = ["cash", "bank", "qris", "card", "transfer"] as const;
export type PosPaymentKind = (typeof POS_PAYMENT_KIND_VALUES)[number];
export const POS_PAYMENT_KIND_LABEL: Record<PosPaymentKind, [string, string]> = {
  cash: ["Tunai", "Cash"],
  bank: ["Debit/transfer bank", "Bank debit/transfer"],
  qris: ["QRIS", "QRIS"],
  card: ["Kartu kredit", "Credit card"],
  transfer: ["Transfer", "Transfer"],
};

export interface PosLineInput {
  quantity: Decimal.Value;
  priceUnit: Decimal.Value;
  /** Diskon persen 0–100. */
  discount?: Decimal.Value;
  taxIds?: string[];
}

export interface PosLineTotal {
  /** DPP (sebelum pajak). */
  subtotal: string;
  tax: string;
  total: string;
}

export interface PosTotals {
  lines: PosLineTotal[];
  /** Pajak per tarif (untuk jurnal: PPN Keluaran per akun pajak). */
  taxes: { taxId: string; amount: string }[];
  amountUntaxed: string;
  amountTax: string;
  amountTotal: string;
}

const D = (v: Decimal.Value) => new Decimal(v);
const round = (v: Decimal, decimals: number) => v.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
/** Tarif efektif satu pajak: tarif × rasio DPP (PPN 12% DPP 11/12 = 11%). */
const effective = (t: TaxRule) => {
  const [num, den] = D(t.baseRatio).toFraction(1000) as [Decimal, Decimal];
  return D(t.amount).times(num).div(den).div(100);
};

/** Tarif efektif gabungan pajak baris (PPN 12% DPP 11/12 → 0,11). */
export function posTaxRate(taxIds: string[] | undefined, taxes: TaxRule[]) {
  return [...new Set(taxIds ?? [])].reduce((sum, id) => {
    const t = taxes.find((x) => x.id === id);
    if (!t) throw new Error(`Pajak ${id} tidak dikenal`);
    return sum.plus(effective(t));
  }, new Decimal(0));
}

/** Harga satuan sebelum pajak dari harga termasuk pajak (2 desimal) — dipakai baris faktur kasir. */
export const posPriceExcluded = (price: Decimal.Value, taxIds: string[] | undefined, taxes: TaxRule[]) =>
  D(price).div(posTaxRate(taxIds, taxes).plus(1)).toDecimalPlaces(2);

/**
 * Total transaksi kasir.
 * - `includeTax` (bawaan kasir): bruto baris = qty × harga × (1 − diskon); DPP = bruto ÷ (1 + tarif efektif), pajak =
 *   bruto − DPP. Total struk = jumlah bruto.
 * - `invoice` atau harga belum termasuk pajak: dihitung persis seperti faktur (`computeInvoice`); untuk harga termasuk
 *   pajak, harga satuan diubah dulu ke harga sebelum pajak (2 desimal).
 */
export function posTotals(
  lines: PosLineInput[],
  taxes: TaxRule[],
  opts: { includeTax: boolean; invoice?: boolean; decimals?: number },
): PosTotals {
  const decimals = opts.decimals ?? 0;
  const byId = new Map(taxes.map((t) => [t.id, t]));
  const rateOf = (ids: string[] = []) => posTaxRate(ids, taxes);
  const fmt = (v: Decimal) => v.toFixed(decimals);

  if (!opts.includeTax || opts.invoice) {
    const prepared = lines.map((l) => ({
      ...l,
      priceUnit: opts.includeTax ? posPriceExcluded(l.priceUnit, l.taxIds, taxes) : l.priceUnit,
    }));
    const inv = computeInvoice(prepared, taxes, decimals);
    // Pajak per baris (untuk tampilan): bagi pajak tiap tarif proporsional terhadap dasar baris.
    const lineTax = prepared.map(() => new Decimal(0));
    for (const t of inv.taxes) {
      const idx = prepared.map((l, i) => ((l.taxIds ?? []).includes(t.taxId) ? i : -1)).filter((i) => i >= 0);
      const base = D(t.base);
      let left = D(t.amount);
      idx.forEach((i, k) => {
        const share =
          k === idx.length - 1 || base.isZero()
            ? left
            : round(D(t.amount).times(inv.lines[i]!.subtotal).div(base), decimals);
        lineTax[i] = lineTax[i]!.plus(share);
        left = left.minus(share);
      });
    }
    return {
      lines: inv.lines.map((l, i) => ({
        subtotal: l.subtotal,
        tax: fmt(lineTax[i]!),
        total: fmt(D(l.subtotal).plus(lineTax[i]!)),
      })),
      taxes: inv.taxes.map((t) => ({ taxId: t.taxId, amount: t.amount })),
      amountUntaxed: inv.amountUntaxed,
      amountTax: inv.amountTax,
      amountTotal: inv.amountTotal,
    };
  }

  const perTax = new Map<string, Decimal>();
  const out = lines.map((l) => {
    const gross = round(
      D(l.quantity)
        .times(l.priceUnit)
        .times(D(100).minus(l.discount ?? 0))
        .div(100),
      decimals,
    );
    const ids = [...new Set(l.taxIds ?? [])];
    const rate = rateOf(ids);
    const subtotal = round(gross.div(rate.plus(1)), decimals);
    const tax = gross.minus(subtotal);
    // Pecah pajak baris per tarif (sisa pembulatan ke tarif terakhir).
    let left = tax;
    ids.forEach((id, k) => {
      const share =
        k === ids.length - 1 || rate.isZero()
          ? left
          : round(tax.times(effective(byId.get(id)!)).div(rate), decimals);
      perTax.set(id, (perTax.get(id) ?? new Decimal(0)).plus(share));
      left = left.minus(share);
    });
    return { subtotal, tax, total: gross };
  });
  const sum = (k: "subtotal" | "tax" | "total") => out.reduce((a, l) => a.plus(l[k]), new Decimal(0));
  return {
    lines: out.map((l) => ({ subtotal: fmt(l.subtotal), tax: fmt(l.tax), total: fmt(l.total) })),
    taxes: [...perTax.entries()].map(([taxId, amount]) => ({ taxId, amount: fmt(amount) })),
    amountUntaxed: fmt(sum("subtotal")),
    amountTax: fmt(sum("tax")),
    amountTotal: fmt(sum("total")),
  };
}

/**
 * Kembalian: kelebihan bayar hanya boleh dari tunai. Non-tunai yang melebihi sisa tagihan ditolak (`error`).
 * Untuk retur (total negatif) semua pembayaran bernilai negatif dan tidak ada kembalian.
 */
export function posChange(
  total: Decimal.Value,
  payments: { amount: Decimal.Value; cash: boolean }[],
): { paid: string; change: string; error: string | null } {
  const t = D(total);
  const paid = payments.reduce((a, p) => a.plus(p.amount), new Decimal(0));
  const nonCash = payments.filter((p) => !p.cash).reduce((a, p) => a.plus(p.amount), new Decimal(0));
  if (t.isNegative()) {
    const ok = paid.equals(t);
    return {
      paid: paid.toFixed(2),
      change: "0.00",
      error: ok ? null : "Pengembalian dana harus sama dengan total retur",
    };
  }
  if (paid.lt(t)) return { paid: paid.toFixed(2), change: "0.00", error: "Pembayaran kurang dari total" };
  if (nonCash.gt(t))
    return { paid: paid.toFixed(2), change: "0.00", error: "Pembayaran non-tunai melebihi total" };
  return { paid: paid.toFixed(2), change: paid.minus(t).toFixed(2), error: null };
}

/** Kas seharusnya di laci: saldo awal + tunai diterima − kembalian + kas masuk − kas keluar. */
export function expectedCash(input: {
  opening: Decimal.Value;
  cashPayments: Decimal.Value;
  change: Decimal.Value;
  cashIn: Decimal.Value;
  cashOut: Decimal.Value;
}) {
  return D(input.opening)
    .plus(input.cashPayments)
    .minus(input.change)
    .plus(input.cashIn)
    .minus(input.cashOut)
    .toFixed(2);
}

/** Nominal cepat di layar bayar: uang pas + pecahan rupiah berikutnya di atas total. */
export function quickCash(total: number): number[] {
  const out = new Set<number>([Math.ceil(total)]);
  for (const note of [2000, 5000, 10000, 20000, 50000, 100000]) {
    const v = Math.ceil(total / note) * note;
    if (v > total) out.add(v);
    if (out.size >= 4) break;
  }
  return [...out].sort((a, b) => a - b).slice(0, 4);
}

// ---- Skema ----
const money = z.coerce.number().finite();
const positive = z.coerce.number().finite().min(0);
const uuid = z.string().uuid();
const optionalUuid = uuid.nullish().or(z.literal("").transform(() => null));
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const posConfigSchema = z.object({
  name: z.string().trim().min(1).max(120),
  warehouseId: uuid,
  journalId: optionalUuid,
  pricesIncludeTax: z.boolean().default(true),
  pricelistId: optionalUuid,
  partnerId: optionalUuid,
  branchId: optionalUuid,
  differenceAccountId: optionalUuid,
  receiptHeader: text(500),
  receiptFooter: text(500),
  active: z.boolean().default(true),
});
export type PosConfigInput = z.infer<typeof posConfigSchema>;

export const posPaymentMethodSchema = z.object({
  configId: uuid,
  name: z.string().trim().min(1).max(80),
  kind: z.enum(POS_PAYMENT_KIND_VALUES).default("cash"),
  journalId: uuid,
  sequence: z.coerce.number().int().min(0).max(10000).default(10),
  active: z.boolean().default(true),
});

export const posOpenSessionSchema = z.object({
  configId: uuid,
  openingCash: positive.max(1e13).default(0),
  note: text(500),
});

export const posCashMoveSchema = z.object({
  kind: z.enum(["in", "out"]),
  amount: z.coerce.number().finite().positive().max(1e13),
  reason: z.string().trim().min(1).max(300),
});

export const posCloseSessionSchema = z.object({
  countedCash: positive.max(1e13),
  note: text(500),
});

export const posOrderSchema = z
  .object({
    sessionId: uuid,
    /** Id buatan kasir (sekali per transaksi) — kirim ulang tidak menggandakan. */
    clientUid: z.string().trim().min(8).max(64),
    orderedAt: z.string().datetime({ offset: true }).nullish(),
    partnerId: optionalUuid,
    /** Pembeli meminta faktur: dibuat faktur + pembayaran atas nama pelanggan. */
    invoice: z.boolean().default(false),
    note: text(500),
    lines: z
      .array(
        z.object({
          productId: uuid,
          lotId: optionalUuid,
          quantity: z.coerce
            .number()
            .finite()
            .refine((v) => v !== 0, "Jumlah tidak boleh nol")
            .refine((v) => Math.abs(v) <= 1e7, "Jumlah terlalu besar"),
          /** Harga dari kasir; diabaikan (dipakai harga daftar) kecuali sama dengan harga daftar. */
          priceUnit: positive.optional(),
          discount: z.coerce.number().min(0).max(100).default(0),
        }),
      )
      .min(1, "Keranjang kosong")
      .max(500),
    payments: z
      .array(z.object({ methodId: uuid, amount: money.refine((v) => v !== 0, "Nominal tidak boleh nol") }))
      .min(1, "Pilih metode pembayaran")
      .max(10),
  })
  .superRefine((o, ctx) => {
    if (o.invoice && !o.partnerId)
      ctx.addIssue({ code: "custom", message: "Pilih pelanggan untuk faktur", path: ["partnerId"] });
  });
export type PosOrderInput = z.infer<typeof posOrderSchema>;

/** Retur dari struk: baris asal & jumlah yang dikembalikan; pengembalian dana per metode (nilai positif). */
export const posRefundSchema = z.object({
  sessionId: uuid,
  clientUid: z.string().trim().min(8).max(64),
  orderedAt: z.string().datetime({ offset: true }).nullish(),
  reason: text(300),
  lines: z
    .array(z.object({ lineId: uuid, quantity: z.coerce.number().finite().positive().max(1e7) }))
    .min(1, "Pilih barang yang diretur")
    .max(500),
  payments: z
    .array(
      z.object({
        methodId: uuid,
        /** Kosong (satu metode saja) = seluruh nilai retur. */
        amount: z.coerce.number().finite().positive().optional(),
      }),
    )
    .min(1, "Pilih metode pengembalian dana")
    .max(10),
});
export type PosRefundInput = z.infer<typeof posRefundSchema>;
