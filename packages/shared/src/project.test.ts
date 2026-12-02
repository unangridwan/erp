import { describe, expect, it } from "vitest";
import { hourlyCost, projectProgress, projectSchema, timesheetSchema } from "./project.js";

describe("proyek", () => {
  it("hourlyCost: bulanan ÷ 173, harian ÷ 7, borongan tanpa tarif", () => {
    expect(hourlyCost("8650000", "monthly")).toBe(50000);
    expect(hourlyCost(350000, "daily")).toBe(50000);
    expect(hourlyCost("5000", "piece")).toBeNull();
    expect(hourlyCost(null, "monthly")).toBeNull();
  });

  it("projectProgress: persen terhadap anggaran, null tanpa anggaran", () => {
    expect(
      projectProgress({
        hours: 10,
        budgetHours: 100,
        cost: 500000,
        budgetCost: null,
        tasks: 4,
        tasksDone: 1,
      }),
    ).toEqual({
      hoursPct: 10,
      costPct: null,
      tasksPct: 25,
    });
  });

  it("validasi: penagihan wajib pelanggan & tarif; jam 0–24 kelipatan 0,01", () => {
    expect(projectSchema.safeParse({ name: "A", billingType: "time_material" }).success).toBe(false);
    expect(projectSchema.safeParse({ name: "A", billingType: "none" }).success).toBe(true);
    const base = { projectId: "00000000-0000-4000-8000-000000000001", date: "2026-12-07" };
    expect(timesheetSchema.safeParse({ ...base, hours: 24.5 }).success).toBe(false);
    expect(timesheetSchema.safeParse({ ...base, hours: 0 }).success).toBe(false);
    expect(timesheetSchema.safeParse({ ...base, hours: 7.25 }).success).toBe(true);
  });
});
