import { Decimal } from "decimal.js";

export type BillingCycle = "monthly" | "yearly";
export type EffectiveStatus =
  "trialing" | "active" | "complimentary" | "past_due" | "cancelling" | "expired" | "suspended";

export interface SubscriptionState {
  status: "trialing" | "active" | "cancelled" | "suspended";
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Diberikan gratis oleh admin platform; `complimentaryUntil` null = tanpa batas waktu. */
  complimentary?: boolean;
  complimentaryUntil?: Date | null;
}

const DAY = 86_400_000;

/**
 * Status langganan efektif saat ini (tanpa perlu penjadwal mengubah baris): uji coba/periode yang lewat
 * menjadi `past_due` selama masa toleransi lalu `expired`; langganan yang dibatalkan berakhir di akhir periode.
 */
export function effectiveStatus(sub: SubscriptionState, now: Date, graceDays: number): EffectiveStatus {
  if (sub.status === "suspended") return "suspended";
  if (sub.complimentary && (!sub.complimentaryUntil || sub.complimentaryUntil > now)) return "complimentary";
  if (sub.status === "trialing") return sub.trialEndsAt && sub.trialEndsAt > now ? "trialing" : "expired";
  const end = sub.currentPeriodEnd;
  if (!end) return "expired";
  if (sub.status === "cancelled" || sub.cancelAtPeriodEnd) return end > now ? "cancelling" : "expired";
  if (end > now) return "active";
  return end.getTime() + graceDays * DAY > now.getTime() ? "past_due" : "expired";
}

/** Tenant hanya bisa membaca (tidak menulis data) saat langganan berakhir atau ditangguhkan. */
export const isWritable = (status: EffectiveStatus) => status !== "expired" && status !== "suspended";

/**
 * Akhir periode: `start` + 1 bulan/tahun. `anchorDay` = tanggal jatuh tempo asli (mis. 31) agar periode yang dipotong
 * di bulan pendek (31 Jan → 28 Feb) kembali ke tanggal aslinya di periode berikutnya (→ 31 Mar), tidak terus bergeser.
 */
export function addPeriod(start: Date, cycle: BillingCycle, anchorDay?: number): Date {
  const months = cycle === "yearly" ? 12 : 1;
  const d = new Date(start);
  const day = anchorDay ?? d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Harga langganan + PPN 12% dengan DPP nilai lain 11/12 (efektif 11%), dibulatkan ke rupiah. */
export function billingAmounts(price: Decimal.Value) {
  const amount = new Decimal(price).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const tax = amount.times(11).div(12).times("0.12").toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return { amount: amount.toFixed(2), tax: tax.toFixed(2), total: amount.plus(tax).toFixed(2) };
}

/** Awal periode baru & masa tambahan saat tagihan langganan dibayar. */
export interface PaidPeriodInput {
  paidAt: Date;
  /** Akhir periode berjalan yang sudah dibayar; null = belum pernah / uji coba. */
  currentEnd: Date | null;
  graceDays: number;
  samePlan: boolean;
  /** Harga per hari paket lama & baru (untuk mengonversi sisa masa saat ganti paket). */
  oldDailyPrice: Decimal.Value;
  newDailyPrice: Decimal.Value;
}

/**
 * Paket sama: periode berlanjut dari akhir periode berjalan, termasuk bila dibayar dalam masa tenggang. Ganti paket:
 * paket baru mulai saat dibayar dan nilai sisa masa paket lama menjadi tambahan hari paket baru (`bonusMs`).
 */
export function paidPeriodStart(p: PaidPeriodInput): { start: Date; bonusMs: number } {
  const end = p.currentEnd;
  if (!end || end.getTime() + p.graceDays * DAY <= p.paidAt.getTime()) return { start: p.paidAt, bonusMs: 0 };
  if (p.samePlan) return { start: end, bonusMs: 0 };
  const left = end.getTime() - p.paidAt.getTime();
  if (left <= 0) return { start: p.paidAt, bonusMs: 0 };
  const oldPrice = new Decimal(p.oldDailyPrice);
  const newPrice = new Decimal(p.newDailyPrice);
  // Paket tanpa harga (ditentukan admin): sisa masa dipertahankan apa adanya.
  const ratio = oldPrice.lte(0) || newPrice.lte(0) ? new Decimal(1) : oldPrice.div(newPrice);
  return { start: p.paidAt, bonusMs: ratio.times(left).toDecimalPlaces(0).toNumber() };
}
