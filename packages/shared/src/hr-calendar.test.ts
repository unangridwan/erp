import { describe, expect, it } from "vitest";
import { companyEventSchema, nextAnniversary, upcomingCelebrations } from "./hr-calendar.js";

describe("kalender SDM", () => {
  it("nextAnniversary: tahun ini, lewat ke tahun depan, 29 Februari", () => {
    expect(nextAnniversary("1990-12-05", "2026-12-01")).toBe("2026-12-05");
    expect(nextAnniversary("1990-11-30", "2026-12-01")).toBe("2027-11-30");
    expect(nextAnniversary("1992-02-29", "2027-02-01")).toBe("2027-02-28");
    expect(nextAnniversary("1992-02-29", "2028-02-01")).toBe("2028-02-29");
  });

  it("upcomingCelebrations: ulang tahun tanpa usia, masa kerja ≥ 1 tahun dengan milestone", () => {
    const r = upcomingCelebrations(
      [
        { id: "a", name: "Ani", birthDate: "1990-12-03", joinDate: "2021-12-01" },
        { id: "b", name: "Budi", birthDate: null, joinDate: "2026-12-02" },
        { id: "c", name: "Cici", birthDate: "1985-12-20", joinDate: "2016-12-07" },
      ],
      "2026-12-01",
      7,
    );
    expect(r.birthdays).toEqual([{ employeeId: "a", name: "Ani", date: "2026-12-03" }]);
    expect(r.anniversaries).toEqual([
      { employeeId: "a", name: "Ani", date: "2026-12-01", years: 5, milestone: true },
      { employeeId: "c", name: "Cici", date: "2026-12-07", years: 10, milestone: true },
    ]);
  });

  it("validasi acara: rentang, jam", () => {
    const base = { title: "Rapat", dateFrom: "2026-12-10", dateTo: "2026-12-10" };
    expect(companyEventSchema.safeParse(base).success).toBe(true);
    expect(companyEventSchema.safeParse({ ...base, dateTo: "2026-12-09" }).success).toBe(false);
    expect(companyEventSchema.safeParse({ ...base, allDay: false }).success).toBe(false);
    expect(
      companyEventSchema.safeParse({ ...base, allDay: false, timeFrom: "10:00", timeTo: "09:00" }).success,
    ).toBe(false);
  });
});
