import { Decimal } from "decimal.js";

export const LOAN_INTEREST_METHODS = ["none", "flat", "annuity"] as const;
export type LoanInterestMethod = (typeof LOAN_INTEREST_METHODS)[number];

export interface LoanScheduleRow {
  n: number;
  principal: string;
  interest: string;
  payment: string;
  balance: string;
}

const rp = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

/**
 * Jadwal angsuran pinjaman karyawan per bulan (rupiah penuh; angsuran terakhir menutup sisa pokok).
 * - `none`: cicilan pokok tetap `installment` sampai lunas, tanpa bunga.
 * - `flat`: pokok/tenor + bunga tetap pokok × bunga tahunan/12.
 * - `annuity`: angsuran tetap P·i/(1−(1+i)^−n); bunga dari sisa pokok (menurun), pokok naik.
 */
export function loanSchedule(input: {
  principal: Decimal.Value;
  method: LoanInterestMethod;
  /** Bunga per tahun (%). */
  rate?: Decimal.Value | null;
  tenor?: number | null;
  installment?: Decimal.Value | null;
}): LoanScheduleRow[] {
  const P = new Decimal(input.principal);
  const rows: LoanScheduleRow[] = [];
  let balance = P;
  if (input.method === "none") {
    const inst = new Decimal(input.installment ?? 0);
    if (inst.lte(0)) return [];
    for (let n = 1; balance.gt(0) && n <= 600; n++) {
      const principal = Decimal.min(inst, balance);
      balance = balance.minus(principal);
      rows.push({
        n,
        principal: principal.toFixed(0),
        interest: "0",
        payment: principal.toFixed(0),
        balance: balance.toFixed(0),
      });
    }
    return rows;
  }
  const n = input.tenor ?? 0;
  if (n <= 0) return [];
  const monthly = new Decimal(input.rate ?? 0).div(100).div(12);
  const flatInterest = rp(P.times(monthly));
  const flatPrincipal = rp(P.div(n));
  const annuity = monthly.isZero()
    ? rp(P.div(n))
    : rp(P.times(monthly).div(new Decimal(1).minus(monthly.plus(1).pow(-n))));
  for (let k = 1; k <= n; k++) {
    const interest = input.method === "flat" ? flatInterest : rp(balance.times(monthly));
    let principal = input.method === "flat" ? flatPrincipal : annuity.minus(interest);
    if (k === n || principal.gt(balance)) principal = balance;
    balance = balance.minus(principal);
    rows.push({
      n: k,
      principal: principal.toFixed(0),
      interest: interest.toFixed(0),
      payment: principal.plus(interest).toFixed(0),
      balance: balance.toFixed(0),
    });
  }
  return rows;
}
