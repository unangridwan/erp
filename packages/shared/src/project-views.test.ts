import { describe, expect, it } from "vitest";
import {
  applyTaskFilter,
  deadlineBucket,
  defaultViewConfig,
  ganttRange,
  groupTasks,
  hasDependencyCycle,
  projectFieldSchema,
  projectStagesSchema,
  projectTaskV2Schema,
  shiftDates,
  sortTasks,
  taskSpan,
  validateCustomValues,
  viewConfigSchema,
  type ProjectFieldDef,
  type ViewTask,
} from "./project-views.js";

const today = "2026-12-04";
const task = (p: Partial<ViewTask> & { id: string }): ViewTask => ({
  name: p.id,
  parentId: null,
  stageId: "s1",
  assigneeIds: [],
  priority: "normal",
  tags: [],
  dateStart: null,
  dateDeadline: null,
  customValues: {},
  done: false,
  sequence: 10,
  ...p,
});

const tasks = [
  task({
    id: "a",
    name: "Desain logo",
    assigneeIds: ["e1"],
    priority: "high",
    tags: ["Desain"],
    dateDeadline: "2026-12-01",
    sequence: 30,
  }),
  task({
    id: "b",
    name: "Kontrak klien",
    assigneeIds: ["e1", "e2"],
    tags: ["legal", "desain"],
    dateDeadline: today,
    stageId: "s2",
    sequence: 20,
  }),
  task({
    id: "c",
    name: "Subtugas",
    parentId: "a",
    dateDeadline: "2026-12-09",
    priority: "urgent",
    sequence: 10,
  }),
  task({ id: "d", name: "Arsip", done: true, stageId: "s3", dateDeadline: "2026-11-01", priority: "low" }),
  task({ id: "e", name: "Tanpa tanggal", customValues: { f1: "opt-b" } }),
];

describe("view tugas proyek", () => {
  it("filter: AND/OR, @me, @today, kosong, selesai & subtugas", () => {
    const cfg = (o: object) => viewConfigSchema.parse(o);
    const ctx = { today, me: "e2" };
    expect(
      applyTaskFilter(tasks, cfg({ filters: [{ field: "assignee", op: "is", value: "@me" }] }), ctx).map(
        (t) => t.id,
      ),
    ).toEqual(["b"]);
    expect(
      applyTaskFilter(
        tasks,
        cfg({ filters: [{ field: "dateDeadline", op: "before", value: "@today" }] }),
        ctx,
      ).map((t) => t.id),
    ).toEqual(["a", "d"]);
    expect(
      applyTaskFilter(
        tasks,
        cfg({
          match: "or",
          filters: [
            { field: "priority", op: "is", value: ["urgent"] },
            { field: "tags", op: "contains", value: "LEGAL" },
          ],
        }),
        ctx,
      ).map((t) => t.id),
    ).toEqual(["b", "c"]);
    expect(applyTaskFilter(tasks, cfg({ filters: [{ field: "assignee", op: "empty" }] }), ctx)).toHaveLength(
      3,
    );
    expect(
      applyTaskFilter(tasks, cfg({ showDone: false, showSubtasks: false }), ctx).map((t) => t.id),
    ).toEqual(["a", "b", "e"]);
    expect(applyTaskFilter(tasks, cfg({ search: "desain" }), ctx).map((t) => t.id)).toEqual(["a", "b"]);
    expect(
      applyTaskFilter(tasks, cfg({ filters: [{ field: "done", op: "is", value: true }] }), ctx).map(
        (t) => t.id,
      ),
    ).toEqual(["d"]);
    const cf = "cf:11111111-1111-4111-8111-111111111111";
    const withCf = [
      task({ id: "x", customValues: { "11111111-1111-4111-8111-111111111111": "opt-a" } }),
      ...tasks,
    ];
    expect(
      applyTaskFilter(withCf, cfg({ filters: [{ field: cf, op: "is", value: "opt-a" }] }), ctx).map(
        (t) => t.id,
      ),
    ).toEqual(["x"]);
  });

  it("urut: prioritas dari mendesak, tenggat kosong di akhir, arah turun", () => {
    expect(sortTasks(tasks, "priority").map((t) => t.id)).toEqual(["c", "a", "e", "b", "d"]);
    expect(sortTasks(tasks, "dateDeadline").map((t) => t.id)).toEqual(["d", "a", "b", "c", "e"]);
    expect(sortTasks(tasks, "dateDeadline", "desc").map((t) => t.id)).toEqual(["c", "b", "a", "d", "e"]);
    expect(sortTasks(tasks, "stage", "asc", ["s3", "s2", "s1"]).map((t) => t.id)[0]).toBe("d");
  });

  it("grup: status (kolom kosong tetap), penanggung jawab ganda, tag, tenggat, prioritas", () => {
    const ctx = { today };
    const byStage = groupTasks(tasks, "stage", ctx, ["s1", "s2", "s3", "s4"]);
    expect(byStage.map((g) => [g.key, g.tasks.length])).toEqual([
      ["s1", 3],
      ["s2", 1],
      ["s3", 1],
      ["s4", 0],
    ]);
    const byAssignee = groupTasks(tasks, "assignee", ctx);
    expect(byAssignee.map((g) => [g.key, g.tasks.map((t) => t.id)])).toEqual([
      ["e1", ["a", "b"]],
      ["e2", ["b"]],
      ["", ["c", "d", "e"]],
    ]);
    expect(groupTasks(tasks, "tags", ctx).map((g) => g.key)).toEqual(["desain", "Desain", "legal", ""]);
    expect(groupTasks(tasks, "dateDeadline", ctx).map((g) => [g.key, g.tasks.map((t) => t.id)])).toEqual([
      ["overdue", ["a"]],
      ["today", ["b"]],
      ["week", ["c"]],
      ["later", ["d"]],
      ["none", ["e"]],
    ]);
    expect(groupTasks(tasks, "priority", ctx).map((g) => g.key)).toEqual(["urgent", "high", "normal", "low"]);
    expect(groupTasks(tasks, "none", ctx)[0]!.tasks).toHaveLength(5);
    expect(deadlineBucket(tasks[3]!, today)).toBe("later");
  });

  it("dependensi: siklus langsung & tidak langsung ditolak", () => {
    const edges = [
      { taskId: "b", dependsOnId: "a" },
      { taskId: "c", dependsOnId: "b" },
    ];
    expect(hasDependencyCycle(edges, "a", "c")).toBe(true);
    expect(hasDependencyCycle(edges, "a", "a")).toBe(true);
    expect(hasDependencyCycle(edges, "c", "a")).toBe(false);
    expect(hasDependencyCycle(edges, "d", "c")).toBe(false);
  });

  it("field kustom: nilai sesuai jenis, pilihan dikenal, kunci asing ditolak", () => {
    const fields: ProjectFieldDef[] = [
      {
        id: "f1",
        name: "Fase",
        fieldType: "select",
        options: [
          { id: "opt-a", label: "A" },
          { id: "opt-b", label: "B" },
        ],
      },
      { id: "f2", name: "Nilai", fieldType: "currency", options: [] },
      { id: "f3", name: "Situs", fieldType: "url", options: [] },
      { id: "f4", name: "Progres", fieldType: "progress", options: [] },
      { id: "f5", name: "Label", fieldType: "multi_select", options: [{ id: "x", label: "X" }] },
    ];
    expect(
      validateCustomValues(fields, { f1: "opt-a", f2: "1500000", f4: 40, f5: ["x", "x"], f3: "" }),
    ).toEqual({
      values: { f1: "opt-a", f2: 1500000, f4: 40, f5: ["x"], f3: null },
      errors: {},
    });
    const bad = validateCustomValues(fields, { f1: "opt-z", f3: "javascript:alert(1)", f4: 150, zz: 1 });
    expect(Object.keys(bad.errors).sort()).toEqual(["f1", "f3", "f4", "zz"]);
    expect(projectFieldSchema.safeParse({ name: "Fase", fieldType: "select", options: [] }).success).toBe(
      false,
    );
  });

  it("skema: status proyek wajib ada selesai, tanggal mulai ≤ tenggat, tag unik", () => {
    expect(projectStagesSchema.safeParse({ stages: [{ name: "A" }, { name: "B" }] }).success).toBe(false);
    expect(
      projectStagesSchema.safeParse({ stages: [{ name: "A" }, { name: "a", category: "done" }] }).success,
    ).toBe(false);
    expect(
      projectStagesSchema.safeParse({
        stages: [
          { name: "A", category: "todo" },
          { name: "B", category: "done" },
        ],
      }).success,
    ).toBe(true);
    const id = "11111111-1111-4111-8111-111111111111";
    expect(
      projectTaskV2Schema.safeParse({
        projectId: id,
        name: "x",
        dateStart: "2026-12-10",
        dateDeadline: "2026-12-01",
      }).success,
    ).toBe(false);
    expect(projectTaskV2Schema.parse({ projectId: id, name: "x", tags: ["A", "a", " b "] }).tags).toEqual([
      "A",
      "b",
    ]);
    expect(defaultViewConfig("gantt").groupBy).toBe("none");
  });

  it("gantt: rentang mencakup bar & hari ini, selaras Senin; geser tanggal", () => {
    const r = ganttRange(tasks, "week", today);
    expect(r.from <= "2026-11-01").toBe(true);
    expect(new Date(`${r.from}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(r.to >= "2026-12-09").toBe(true);
    expect(ganttRange([], "month", today).from).toBe("2026-11-01");
    expect(taskSpan({ dateStart: null, dateDeadline: "2026-12-05" })).toEqual({
      from: "2026-12-05",
      to: "2026-12-05",
    });
    expect(taskSpan({ dateStart: null, dateDeadline: null })).toBeNull();
    expect(shiftDates({ dateStart: "2026-12-30", dateDeadline: "2027-01-02" }, 3)).toEqual({
      dateStart: "2027-01-02",
      dateDeadline: "2027-01-05",
    });
  });
});
