import { describe, expect, it } from "vitest";
import { businessDayOf, businessDayEnd, businessDayStart, businessToday } from "./business-date.js";

describe("tanggal bisnis (WIB)", () => {
  it("pukul 00.00–07.00 WIB sudah hari berikutnya walau UTC masih kemarin", () => {
    expect(businessToday(new Date("2026-03-31T16:59:59Z"))).toBe("2026-03-31");
    expect(businessToday(new Date("2026-03-31T17:00:00Z"))).toBe("2026-04-01");
    // Tanggal dokumen (T00:00:00Z) tetap di harinya.
    expect(businessToday(new Date("2026-04-01T00:00:00Z"))).toBe("2026-04-01");
  });

  it("cap waktu dikonversi, tanggal polos apa adanya", () => {
    expect(businessDayOf("2026-03-31T17:30:00.000Z")).toBe("2026-04-01");
    expect(businessDayOf(new Date("2026-03-31T17:30:00Z"))).toBe("2026-04-01");
    expect(businessDayOf("2026-04-01")).toBe("2026-04-01");
    expect(businessDayOf(null)).toBe("");
  });

  it("awal & akhir hari untuk menyaring cap waktu", () => {
    expect(businessDayStart("2026-04-01").toISOString()).toBe("2026-03-31T17:00:00.000Z");
    expect(businessDayEnd("2026-04-01").toISOString()).toBe("2026-04-01T16:59:59.999Z");
  });
});
