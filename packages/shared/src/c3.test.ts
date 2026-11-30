import { describe, expect, it } from "vitest";
import { loanSchedule } from "./loan.js";
import { bulkShiftSchema, rotationSegments } from "./shift-rotation.js";

describe("rotasi shift", () => {
  const pattern = [
    { scheduleId: "pagi", days: 3 },
    { scheduleId: "malam", days: 3 },
  ];
  it("pola berulang digabung per segmen; offset menggeser awal", () => {
    expect(rotationSegments({ pattern, from: "2026-12-01", to: "2026-12-08" })).toEqual([
      { scheduleId: "pagi", dateFrom: "2026-12-01", dateTo: "2026-12-03" },
      { scheduleId: "malam", dateFrom: "2026-12-04", dateTo: "2026-12-06" },
      { scheduleId: "pagi", dateFrom: "2026-12-07", dateTo: "2026-12-08" },
    ]);
    expect(rotationSegments({ pattern, from: "2026-12-01", to: "2026-12-04", offset: 3 })).toEqual([
      { scheduleId: "malam", dateFrom: "2026-12-01", dateTo: "2026-12-03" },
      { scheduleId: "pagi", dateFrom: "2026-12-04", dateTo: "2026-12-04" },
    ]);
    expect(rotationSegments({ pattern, from: "2026-12-05", to: "2026-12-01" })).toEqual([]);
  });
  it("validasi penugasan massal", () => {
    const base = {
      departmentId: "00000000-0000-4000-8000-000000000001",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    };
    expect(bulkShiftSchema.safeParse({ ...base, scheduleId: base.departmentId }).success).toBe(true);
    expect(bulkShiftSchema.safeParse(base).success).toBe(false);
    expect(
      bulkShiftSchema.safeParse({ ...base, scheduleId: base.departmentId, dateTo: "2028-01-01" }).success,
    ).toBe(false);
  });
});

describe("jadwal angsuran pinjaman", () => {
  const sum = (rows: { principal: string }[]) => rows.reduce((s, r) => s + Number(r.principal), 0);
  it("flat: bunga tetap, pokok lunas di akhir tenor", () => {
    const rows = loanSchedule({ principal: 12_000_000, method: "flat", rate: 12, tenor: 12 });
    expect(rows).toHaveLength(12);
    expect(rows[0]).toMatchObject({ principal: "1000000", interest: "120000", payment: "1120000" });
    expect(rows.every((r) => r.interest === "120000")).toBe(true);
    expect(sum(rows)).toBe(12_000_000);
    expect(rows.at(-1)!.balance).toBe("0");
  });
  it("anuitas: angsuran tetap, bunga menurun, pokok tepat lunas", () => {
    const rows = loanSchedule({ principal: 10_000_000, method: "annuity", rate: 12, tenor: 10 });
    expect(rows[0]).toMatchObject({ interest: "100000", payment: "1055821" });
    expect(Number(rows[1]!.interest)).toBeLessThan(Number(rows[0]!.interest));
    expect(sum(rows)).toBe(10_000_000);
    expect(rows.at(-1)!.balance).toBe("0");
  });
  it("tanpa bunga: cicilan tetap, sisa di angsuran terakhir", () => {
    const rows = loanSchedule({ principal: 1_000_000, method: "none", installment: 400_000 });
    expect(rows.map((r) => r.payment)).toEqual(["400000", "400000", "200000"]);
  });
});
