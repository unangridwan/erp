import { describe, expect, it } from "vitest";
import { expectedCash, posChange, posOrderSchema, posTotals, quickCash } from "./pos.js";

const PPN = { id: "ppn", amount: 12, baseRatio: "0.9166666667" };
const uid = "abcdef12-3456";
const id = "00000000-0000-4000-8000-000000000001";

describe("posTotals", () => {
  it("harga termasuk PPN 12% DPP 11/12: total = harga label, DPP = bruto ÷ 1,11", () => {
    const r = posTotals(
      [
        { quantity: 2, priceUnit: 11100, taxIds: ["ppn"] },
        { quantity: 1, priceUnit: 5000, discount: 10, taxIds: ["ppn"] },
        { quantity: 3, priceUnit: 1000 },
      ],
      [PPN],
      { includeTax: true },
    );
    expect(r.lines).toEqual([
      { subtotal: "20000", tax: "2200", total: "22200" },
      { subtotal: "4054", tax: "446", total: "4500" },
      { subtotal: "3000", tax: "0", total: "3000" },
    ]);
    expect(r).toMatchObject({ amountUntaxed: "27054", amountTax: "2646", amountTotal: "29700" });
    expect(r.taxes).toEqual([{ taxId: "ppn", amount: "2646" }]);
  });

  it("dengan faktur: sama dengan perhitungan faktur (harga satuan sebelum pajak)", () => {
    const r = posTotals([{ quantity: 2, priceUnit: 11100, taxIds: ["ppn"] }], [PPN], {
      includeTax: true,
      invoice: true,
    });
    // 11100 / 1,11 = 10000 → DPP 20000, DPP lain 18333, PPN 2200.
    expect(r).toMatchObject({ amountUntaxed: "20000", amountTax: "2200", amountTotal: "22200" });
    expect(r.lines[0]).toEqual({ subtotal: "20000", tax: "2200", total: "22200" });
  });

  it("harga belum termasuk pajak & tanpa pajak (non-PKP)", () => {
    expect(
      posTotals([{ quantity: 1, priceUnit: 10000, taxIds: ["ppn"] }], [PPN], { includeTax: false }),
    ).toMatchObject({
      amountUntaxed: "10000",
      amountTax: "1100",
      amountTotal: "11100",
    });
    expect(posTotals([{ quantity: 4, priceUnit: 2500 }], [], { includeTax: true }).amountTotal).toBe("10000");
  });

  it("retur bernilai negatif", () => {
    const r = posTotals([{ quantity: -1, priceUnit: 11100, taxIds: ["ppn"] }], [PPN], { includeTax: true });
    expect(r).toMatchObject({ amountUntaxed: "-10000", amountTax: "-1100", amountTotal: "-11100" });
  });
});

describe("posChange & kas", () => {
  it("kembalian hanya dari tunai", () => {
    expect(posChange(29700, [{ amount: 50000, cash: true }])).toEqual({
      paid: "50000.00",
      change: "20300.00",
      error: null,
    });
    expect(
      posChange(29700, [
        { amount: 10000, cash: false },
        { amount: 20000, cash: true },
      ]).change,
    ).toBe("300.00");
    expect(posChange(29700, [{ amount: 30000, cash: false }]).error).toMatch(/non-tunai/);
    expect(posChange(29700, [{ amount: 20000, cash: true }]).error).toMatch(/kurang/);
    expect(posChange(-11100, [{ amount: -11100, cash: true }]).error).toBeNull();
  });

  it("kas seharusnya & nominal cepat", () => {
    expect(
      expectedCash({ opening: 200000, cashPayments: 150000, change: 20300, cashIn: 0, cashOut: 50000 }),
    ).toBe("279700.00");
    expect(quickCash(29700)).toEqual([29700, 30000, 40000, 50000]);
    expect(quickCash(100000)).toEqual([100000]);
  });
});

describe("posOrderSchema", () => {
  const base = {
    sessionId: id,
    clientUid: uid,
    lines: [{ productId: id, quantity: 1 }],
    payments: [{ methodId: id, amount: 1000 }],
  };
  it("validasi keranjang, pembayaran, faktur butuh pelanggan", () => {
    expect(posOrderSchema.safeParse(base).success).toBe(true);
    expect(posOrderSchema.safeParse({ ...base, lines: [] }).success).toBe(false);
    expect(posOrderSchema.safeParse({ ...base, lines: [{ productId: id, quantity: 0 }] }).success).toBe(
      false,
    );
    expect(posOrderSchema.safeParse({ ...base, invoice: true }).success).toBe(false);
    expect(posOrderSchema.safeParse({ ...base, invoice: true, partnerId: id }).success).toBe(true);
  });
});
