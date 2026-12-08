import { describe, expect, it } from "vitest";
import {
  automationMatches,
  BUILTIN_PROJECT_TEMPLATES,
  describeRecurrence,
  myTaskBucket,
  nextTaskOccurrence,
  projectAutomationSchema,
  projectFromTemplateSchema,
  recurrenceSchema,
  timerHours,
} from "./project-productivity.js";

const rule = (r: unknown) => recurrenceSchema.parse(r);

describe("nextTaskOccurrence", () => {
  it("harian & interval", () => {
    expect(nextTaskOccurrence(rule({ freq: "daily" }), "2026-12-31")).toBe("2027-01-01");
    expect(nextTaskOccurrence(rule({ freq: "daily", interval: 3 }), "2026-12-08")).toBe("2026-12-11");
  });
  it("mingguan tanpa & dengan hari", () => {
    // 2026-12-08 = Selasa
    expect(nextTaskOccurrence(rule({ freq: "weekly" }), "2026-12-08")).toBe("2026-12-15");
    // Senin & Kamis → Kamis 10 Des, lalu Senin 14 Des
    const r = rule({ freq: "weekly", weekdays: [4, 1] });
    expect(r.weekdays).toEqual([1, 4]);
    expect(nextTaskOccurrence(r, "2026-12-08")).toBe("2026-12-10");
    expect(nextTaskOccurrence(r, "2026-12-10")).toBe("2026-12-14");
    // Setiap 2 minggu pada Senin: dari Senin 7 Des → Senin 21 Des
    expect(nextTaskOccurrence(rule({ freq: "weekly", interval: 2, weekdays: [1] }), "2026-12-07")).toBe(
      "2026-12-21",
    );
  });
  it("bulanan dipotong ke akhir bulan & batas tanggal", () => {
    expect(nextTaskOccurrence(rule({ freq: "monthly" }), "2027-01-31")).toBe("2027-02-28");
    expect(nextTaskOccurrence(rule({ freq: "monthly", interval: 2 }), "2026-11-15")).toBe("2027-01-15");
    expect(nextTaskOccurrence(rule({ freq: "monthly", until: "2027-01-10" }), "2026-12-15")).toBeNull();
  });
  it("ringkasan", () => {
    expect(
      describeRecurrence(rule({ freq: "weekly", interval: 2, weekdays: [1, 4], until: "2027-01-31" })),
    ).toBe("Setiap 2 minggu (Sen, Kam) s.d. 2027-01-31");
    expect(describeRecurrence(rule({ freq: "daily", count: 5 }), 1)).toBe("Daily, 5 times");
  });
});

describe("timer & tugas saya", () => {
  it("jam dibulatkan 0,25, minimal 0,25", () => {
    expect(timerHours(60_000)).toBe(0.25);
    expect(timerHours(52 * 60_000)).toBe(0.75);
    expect(timerHours(53 * 60_000)).toBe(1);
    expect(timerHours(2.6 * 3_600_000)).toBe(2.5);
  });
  it("kelompok tenggat", () => {
    const today = "2026-12-08";
    expect(myTaskBucket("2026-12-07", today)).toBe("overdue");
    expect(myTaskBucket(today, today)).toBe("today");
    expect(myTaskBucket("2026-12-15", today)).toBe("week");
    expect(myTaskBucket("2026-12-16", today)).toBe("later");
    expect(myTaskBucket(null, today)).toBe("none");
  });
});

describe("otomasi & template", () => {
  it("skema aturan & syarat", () => {
    const r = projectAutomationSchema.parse({
      name: "Lewat tenggat → mendesak",
      trigger: { type: "due_passed" },
      conditions: { tags: ["Klien"] },
      actions: [{ type: "set_priority", priority: "urgent" }],
    });
    expect(automationMatches(r.conditions, { priority: "normal", tags: ["klien"] })).toBe(true);
    expect(automationMatches(r.conditions, { priority: "normal", tags: [] })).toBe(false);
    expect(
      projectAutomationSchema.safeParse({
        name: "x",
        trigger: { type: "due_soon" },
        actions: [{ type: "set_deadline", days: 1 }],
      }).success,
    ).toBe(false);
    expect(
      projectAutomationSchema.safeParse({ name: "x", trigger: { type: "task_created" }, actions: [] })
        .success,
    ).toBe(false);
  });
  it("template bawaan konsisten", () => {
    for (const t of BUILTIN_PROJECT_TEMPLATES)
      t.tasks.forEach((task, i) => {
        expect(task.start).toBeLessThanOrEqual(task.due);
        for (const a of task.after ?? []) expect(a).toBeLessThan(i);
      });
    expect(projectFromTemplateSchema.safeParse({ name: "X", dateStart: "2026-12-08" }).success).toBe(false);
    expect(
      projectFromTemplateSchema.safeParse({ name: "X", dateStart: "2026-12-08", template: "product_launch" })
        .success,
    ).toBe(true);
  });
});
