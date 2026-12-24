/**
 * Proyek kelas ClickUp (P1): status per proyek, field kustom, view tersimpan (List/Board/Kalender/Gantt/Tabel),
 * filter/grup/urut tugas, dependensi, dan skema tugas yang diperluas.
 */
import { z } from "zod";
import { TASK_PRIORITY_VALUES } from "./project.js";

export const STAGE_CATEGORY_VALUES = ["todo", "active", "done"] as const;
export type StageCategory = (typeof STAGE_CATEGORY_VALUES)[number];
export const STAGE_CATEGORY_LABEL: Record<StageCategory, [string, string]> = {
  todo: ["Belum mulai", "To do"],
  active: ["Berjalan", "In progress"],
  done: ["Selesai", "Done"],
};

export const TASK_PRIORITY_LABEL: Record<(typeof TASK_PRIORITY_VALUES)[number], [string, string]> = {
  low: ["Rendah", "Low"],
  normal: ["Normal", "Normal"],
  high: ["Tinggi", "High"],
  urgent: ["Mendesak", "Urgent"],
};
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export const PROJECT_FIELD_TYPE_VALUES = [
  "text",
  "number",
  "currency",
  "date",
  "select",
  "multi_select",
  "checkbox",
  "person",
  "url",
  "progress",
] as const;
export type ProjectFieldType = (typeof PROJECT_FIELD_TYPE_VALUES)[number];
export const PROJECT_FIELD_TYPE_LABEL: Record<ProjectFieldType, [string, string]> = {
  text: ["Teks", "Text"],
  number: ["Angka", "Number"],
  currency: ["Uang", "Currency"],
  date: ["Tanggal", "Date"],
  select: ["Pilihan", "Select"],
  multi_select: ["Pilihan ganda", "Multi-select"],
  checkbox: ["Centang", "Checkbox"],
  person: ["Orang", "Person"],
  url: ["Tautan", "URL"],
  progress: ["Progres %", "Progress %"],
};

export const PROJECT_VIEW_KIND_VALUES = ["list", "board", "calendar", "gantt", "table"] as const;
export type ProjectViewKind = (typeof PROJECT_VIEW_KIND_VALUES)[number];
export const PROJECT_VIEW_KIND_LABEL: Record<ProjectViewKind, [string, string]> = {
  list: ["Daftar", "List"],
  board: ["Papan", "Board"],
  calendar: ["Kalender", "Calendar"],
  gantt: ["Gantt", "Gantt"],
  table: ["Tabel", "Table"],
};

/** Warna status/opsi bawaan (hex). */
export const PROJECT_COLORS = [
  "#94a3b8",
  "#2563eb",
  "#7c3aed",
  "#db2777",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#0891b2",
] as const;

const color = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Warna tidak valid")
  .default("#64748b");
const uuid = z.string().uuid();
const isoDate = z.string().date();
const optionalUuid = uuid.nullish().or(z.literal("").transform(() => null));

/* ───────────────────────── Status per proyek ───────────────────────── */

export const projectStageItemSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(80),
  color,
  category: z.enum(STAGE_CATEGORY_VALUES).default("active"),
  fold: z.boolean().default(false),
});

/** Ganti seluruh daftar status proyek; wajib ada status selesai dan status belum selesai. */
export const projectStagesSchema = z.object({
  stages: z
    .array(projectStageItemSchema)
    .min(2)
    .max(30)
    .superRefine((rows, ctx) => {
      if (!rows.some((r) => r.category === "done"))
        ctx.addIssue({ code: "custom", message: "Minimal satu status berkategori Selesai" });
      if (!rows.some((r) => r.category !== "done"))
        ctx.addIssue({ code: "custom", message: "Minimal satu status yang belum selesai" });
      const names = new Set<string>();
      rows.forEach((r, i) => {
        const k = r.name.toLowerCase();
        if (names.has(k)) ctx.addIssue({ code: "custom", message: "Nama status ganda", path: [i, "name"] });
        names.add(k);
      });
    }),
});

/* ───────────────────────── Field kustom ───────────────────────── */

export const projectFieldOptionSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/i),
  label: z.string().trim().min(1).max(60),
  color: color.optional(),
});

export const projectFieldSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    fieldType: z.enum(PROJECT_FIELD_TYPE_VALUES),
    options: z.array(projectFieldOptionSchema).max(50).default([]),
    sequence: z.coerce.number().int().min(0).max(100000).default(10),
  })
  .superRefine((f, ctx) => {
    const choice = f.fieldType === "select" || f.fieldType === "multi_select";
    if (choice && !f.options.length)
      ctx.addIssue({ code: "custom", message: "Isi minimal satu pilihan", path: ["options"] });
    const ids = new Set<string>();
    f.options.forEach((o, i) => {
      if (ids.has(o.id)) ctx.addIssue({ code: "custom", message: "Pilihan ganda", path: ["options", i] });
      ids.add(o.id);
    });
  });

export interface ProjectFieldDef {
  id: string;
  name: string;
  fieldType: ProjectFieldType;
  options: { id: string; label: string; color?: string }[];
}

/** Skema nilai satu field kustom; null = kosongkan. */
export function customValueSchema(field: ProjectFieldDef): z.ZodTypeAny {
  const ids = field.options.map((o) => o.id);
  const base = (() => {
    switch (field.fieldType) {
      case "text":
        return z.string().trim().max(2000);
      case "number":
      case "currency":
        return z.coerce.number().finite().min(-1e15).max(1e15);
      case "date":
        return isoDate;
      case "select":
        return z.string().refine((v) => ids.includes(v), "Pilihan tidak dikenal");
      case "multi_select":
        return z
          .array(z.string())
          .max(50)
          .refine((v) => v.every((x) => ids.includes(x)), "Pilihan tidak dikenal")
          .transform((v) => [...new Set(v)]);
      case "checkbox":
        return z.boolean();
      case "person":
        return uuid;
      case "url":
        return z
          .string()
          .trim()
          .max(2000)
          .url()
          .refine((v) => /^https?:\/\//i.test(v), "Hanya tautan http(s)");
      case "progress":
        return z.coerce.number().int().min(0).max(100);
    }
  })();
  return base.nullable();
}

/**
 * Validasi nilai field kustom terhadap definisi proyek. Kunci yang tidak dikenal ditolak, null/"" menghapus nilai.
 * Mengembalikan nilai bersih atau pesan error per id field.
 */
export function validateCustomValues(
  fields: ProjectFieldDef[],
  values: Record<string, unknown>,
): { values: Record<string, unknown>; errors: Record<string, string> } {
  const out: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const [key, raw] of Object.entries(values)) {
    const field = byId.get(key);
    if (!field) {
      errors[key] = "Field tidak dikenal";
      continue;
    }
    if (raw === null || raw === "" || (Array.isArray(raw) && !raw.length)) {
      out[key] = null;
      continue;
    }
    const r = customValueSchema(field).safeParse(raw);
    if (r.success) out[key] = r.data;
    else errors[key] = r.error.issues[0]?.message ?? "Nilai tidak valid";
  }
  return { values: out, errors };
}

/* ───────────────────────── Tugas ───────────────────────── */

const money = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === "number" ? v.toFixed(2) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), "Angka tidak valid (maks. 2 desimal, tidak negatif)");

/** Tag: dipangkas, tanpa duplikat (tidak peka huruf), maks 20 × 40 karakter. */
export const tagsSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((tags) => {
    const seen = new Set<string>();
    return tags.filter((t) => {
      const k = t.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });

const taskFields = {
  parentId: optionalUuid,
  stageId: optionalUuid,
  name: z.string().trim().min(1).max(300),
  assigneeId: optionalUuid,
  assigneeIds: z.array(uuid).max(20).optional(),
  priority: z.enum(TASK_PRIORITY_VALUES).default("normal"),
  dateStart: isoDate.nullish().or(z.literal("").transform(() => null)),
  dateDeadline: isoDate.nullish().or(z.literal("").transform(() => null)),
  estimateHours: money.nullish().or(z.literal("").transform(() => null)),
  description: z.string().trim().max(10000).nullish(),
  tags: tagsSchema.optional(),
  customValues: z.record(z.string(), z.unknown()).optional(),
};

const datesInOrder = (
  t: { dateStart?: string | null; dateDeadline?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (t.dateStart && t.dateDeadline && t.dateStart > t.dateDeadline)
    ctx.addIssue({ code: "custom", message: "Tanggal mulai setelah tenggat", path: ["dateStart"] });
};

export const projectTaskV2Schema = z.object({ projectId: uuid, ...taskFields }).superRefine(datesInOrder);

/** Ubah sebagian (edit langsung di sel). `force` = paksa selesai walau masih diblokir (pengelola proyek). */
export const taskPatchSchema = z
  .object({
    parentId: taskFields.parentId,
    stageId: taskFields.stageId,
    name: taskFields.name,
    assigneeIds: z.array(uuid).max(20),
    priority: z.enum(TASK_PRIORITY_VALUES),
    dateStart: taskFields.dateStart,
    dateDeadline: taskFields.dateDeadline,
    estimateHours: taskFields.estimateHours,
    description: taskFields.description,
    /** Deskripsi kaya (dokumen Tiptap; divalidasi di server dengan `sanitizeDoc`). */
    descriptionDoc: z.unknown(),
    /** Aturan tugas berulang (`recurrenceSchema`, divalidasi di server) atau null untuk berhenti. */
    recurrence: z.unknown(),
    tags: tagsSchema,
    customValues: z.record(z.string(), z.unknown()),
    /** Tampil di portal pelanggan bagi tamu proyek. */
    visibleToGuest: z.boolean(),
  })
  .partial()
  .extend({ force: z.boolean().optional() });

export const taskBulkSchema = z.object({
  ids: z.array(uuid).min(1).max(500),
  action: z.enum(["update", "delete"]).default("update"),
  set: z
    .object({
      stageId: uuid,
      priority: z.enum(TASK_PRIORITY_VALUES),
      assigneeIds: z.array(uuid).max(20),
      addAssigneeIds: z.array(uuid).max(20),
      addTags: tagsSchema,
      removeTags: z.array(z.string().trim().min(1).max(40)).max(20),
      dateStart: isoDate.nullable(),
      dateDeadline: isoDate.nullable(),
    })
    .partial()
    .default({}),
  force: z.boolean().optional(),
});

export const taskReorderSchema = z.object({
  ids: z.array(uuid).min(1).max(1000),
  stageId: uuid.optional(),
});

export const checklistItemSchema = z.object({
  name: z.string().trim().min(1).max(300),
  done: z.boolean().default(false),
  assigneeId: optionalUuid,
  sequence: z.coerce.number().int().min(0).max(1_000_000).optional(),
});

/** Ubah butir checklist (tanpa nilai bawaan agar field yang tidak dikirim tidak berubah). */
export const checklistPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(300),
    done: z.boolean(),
    assigneeId: optionalUuid,
    sequence: z.coerce.number().int().min(0).max(1_000_000),
  })
  .partial();

export const taskDependencySchema = z.object({ dependsOnId: uuid });

/* ───────────────────────── View tersimpan ───────────────────────── */

export const FILTER_OPERATORS = [
  "is",
  "is_not",
  "contains",
  "not_contains",
  "before",
  "after",
  "on",
  "empty",
  "not_empty",
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** Field yang bisa disaring/dikelompokkan/diurutkan; `cf:<id>` = field kustom. */
export const TASK_FIELD_KEYS = [
  "name",
  "stage",
  "assignee",
  "priority",
  "tags",
  "dateStart",
  "dateDeadline",
  "estimateHours",
  "done",
  "createdAt",
  "sequence",
] as const;
const fieldKey = z
  .string()
  .max(60)
  .refine(
    (k) => (TASK_FIELD_KEYS as readonly string[]).includes(k) || /^cf:[0-9a-f-]{36}$/i.test(k),
    "Field tidak dikenal",
  );
const filterValue = z.union([
  z.string().max(200),
  z.number(),
  z.boolean(),
  z.array(z.string().max(200)).max(50),
  z.null(),
]);

export const taskFilterSchema = z.object({
  field: fieldKey,
  op: z.enum(FILTER_OPERATORS),
  value: filterValue.optional(),
});
export type TaskFilter = z.infer<typeof taskFilterSchema>;

export const GROUP_KEYS = ["none", "stage", "assignee", "priority", "tags", "dateDeadline"] as const;

export const viewConfigSchema = z.object({
  filters: z.array(taskFilterSchema).max(20).default([]),
  match: z.enum(["and", "or"]).default("and"),
  groupBy: z
    .string()
    .max(60)
    .refine((k) => (GROUP_KEYS as readonly string[]).includes(k) || /^cf:[0-9a-f-]{36}$/i.test(k))
    .default("stage"),
  sortBy: fieldKey.default("sequence"),
  sortDir: z.enum(["asc", "desc"]).default("asc"),
  columns: z.array(fieldKey).max(40).default([]),
  showSubtasks: z.boolean().default(true),
  showDone: z.boolean().default(true),
  search: z.string().max(200).default(""),
  ganttScale: z.enum(["day", "week", "month"]).default("week"),
  calendarMode: z.enum(["month", "week"]).default("month"),
  wipLimits: z.record(z.string(), z.number().int().min(0).max(999)).default({}),
});
export type ViewConfig = z.infer<typeof viewConfigSchema>;
export const defaultViewConfig = (kind: ProjectViewKind = "list"): ViewConfig =>
  viewConfigSchema.parse({ groupBy: kind === "calendar" || kind === "gantt" ? "none" : "stage" });

export const projectViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(PROJECT_VIEW_KIND_VALUES),
  config: viewConfigSchema.default(() => viewConfigSchema.parse({})),
  /** true = dibagikan ke semua yang bisa melihat proyek (hanya pengelola proyek). */
  shared: z.boolean().default(false),
  sequence: z.coerce.number().int().min(0).max(100000).default(10),
});

/** Bentuk tugas minimum untuk filter/grup/urut (dipakai web & test). */
export interface ViewTask {
  id: string;
  name: string;
  parentId: string | null;
  stageId: string | null;
  assigneeIds: string[];
  priority: string;
  tags: string[];
  dateStart: string | null;
  dateDeadline: string | null;
  estimateHours?: string | number | null;
  customValues: Record<string, unknown>;
  done: boolean;
  sequence: number;
  createdAt?: string;
}

export interface ViewContext {
  /** Hari ini (YYYY-MM-DD) untuk nilai "@today" dan grup tenggat. */
  today: string;
  /** Karyawan saya untuk nilai "@me" pada penanggung jawab. */
  me?: string | null;
  fields?: ProjectFieldDef[];
}

function fieldValue(task: ViewTask, key: string): unknown {
  if (key.startsWith("cf:")) return task.customValues[key.slice(3)] ?? null;
  switch (key) {
    case "stage":
      return task.stageId;
    case "assignee":
      return task.assigneeIds;
    case "estimateHours":
      return task.estimateHours == null || task.estimateHours === "" ? null : Number(task.estimateHours);
    default:
      return (task as unknown as Record<string, unknown>)[key] ?? null;
  }
}

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

/** Satu kondisi filter terhadap satu tugas. */
export function matchFilter(task: ViewTask, f: TaskFilter, ctx: ViewContext): boolean {
  const raw = fieldValue(task, f.field);
  const resolve = (v: unknown): unknown =>
    v === "@today" ? ctx.today : v === "@me" ? (ctx.me ?? "\u0000") : v;
  const want = Array.isArray(f.value) ? f.value.map(resolve) : resolve(f.value);
  const list = Array.isArray(raw) ? raw.map(String) : raw == null ? [] : [String(raw)];
  const wants = (Array.isArray(want) ? want : want == null ? [] : [want]).map(String);
  switch (f.op) {
    case "empty":
      return isEmpty(raw);
    case "not_empty":
      return !isEmpty(raw);
    case "is":
      if (typeof raw === "boolean") return raw === (want === true || want === "true");
      return wants.length ? list.some((x) => wants.includes(x)) : isEmpty(raw);
    case "is_not":
      if (typeof raw === "boolean") return raw !== (want === true || want === "true");
      return !list.some((x) => wants.includes(x));
    case "contains": {
      const q = String(want ?? "").toLowerCase();
      return list.some((x) => x.toLowerCase().includes(q));
    }
    case "not_contains": {
      const q = String(want ?? "").toLowerCase();
      return !list.some((x) => x.toLowerCase().includes(q));
    }
    case "before":
    case "after":
    case "on": {
      if (raw == null || want == null) return false;
      const a = typeof raw === "number" ? raw : String(raw);
      const b = typeof raw === "number" ? Number(want) : String(want);
      return f.op === "before" ? a < b : f.op === "after" ? a > b : a === b;
    }
  }
}

/** Saring tugas menurut config view: pencarian, tampilkan selesai/subtugas, filter AND/OR. */
export function applyTaskFilter<T extends ViewTask>(tasks: T[], config: ViewConfig, ctx: ViewContext): T[] {
  const q = config.search.trim().toLowerCase();
  return tasks.filter((t) => {
    if (!config.showDone && t.done) return false;
    if (!config.showSubtasks && t.parentId) return false;
    if (q && !t.name.toLowerCase().includes(q) && !t.tags.some((x) => x.toLowerCase().includes(q)))
      return false;
    if (!config.filters.length) return true;
    const results = config.filters.map((f) => matchFilter(t, f, ctx));
    return config.match === "or" ? results.some(Boolean) : results.every(Boolean);
  });
}

function compare(a: unknown, b: unknown) {
  const ea = isEmpty(a);
  const eb = isEmpty(b);
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1; // kosong selalu di akhir
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(Array.isArray(a) ? a[0] : a).localeCompare(String(Array.isArray(b) ? b[0] : b), "id");
}

/** Urutkan tugas (stabil); nilai kosong selalu di akhir. Prioritas diurutkan dari mendesak. */
export function sortTasks<T extends ViewTask>(
  tasks: T[],
  sortBy: string,
  dir: "asc" | "desc" = "asc",
  stageOrder: string[] = [],
): T[] {
  const sign = dir === "desc" ? -1 : 1;
  const key = (t: T): unknown =>
    sortBy === "priority"
      ? PRIORITY_RANK[t.priority]
      : sortBy === "stage"
        ? t.stageId == null
          ? null
          : stageOrder.indexOf(t.stageId)
        : fieldValue(t, sortBy);
  return tasks
    .map((t, i) => ({ t, i }))
    .sort((x, y) => {
      const ka = key(x.t);
      const kb = key(y.t);
      const c = isEmpty(ka) || isEmpty(kb) ? compare(ka, kb) : compare(ka, kb) * sign;
      return c || x.t.sequence - y.t.sequence || x.i - y.i;
    })
    .map((x) => x.t);
}

export const DEADLINE_BUCKETS = ["overdue", "today", "week", "later", "none"] as const;
export const DEADLINE_BUCKET_LABEL: Record<(typeof DEADLINE_BUCKETS)[number], [string, string]> = {
  overdue: ["Terlambat", "Overdue"],
  today: ["Hari ini", "Today"],
  week: ["7 hari ke depan", "Next 7 days"],
  later: ["Nanti", "Later"],
  none: ["Tanpa tenggat", "No deadline"],
};

export const addIsoDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Ember tenggat untuk grup "Tenggat"; tugas selesai tidak pernah "terlambat". */
export function deadlineBucket(t: ViewTask, today: string): (typeof DEADLINE_BUCKETS)[number] {
  if (!t.dateDeadline) return "none";
  if (t.dateDeadline < today) return t.done ? "later" : "overdue";
  if (t.dateDeadline === today) return "today";
  if (t.dateDeadline <= addIsoDays(today, 7)) return "week";
  return "later";
}

export interface TaskGroup<T> {
  /** Kunci grup: id status/karyawan/opsi, nilai prioritas/tag/ember tenggat; "" = kosong. */
  key: string;
  tasks: T[];
}

/**
 * Kelompokkan tugas. Urutan grup mengikuti `order` (mis. urutan status, prioritas, opsi field) lalu kunci lain,
 * dengan grup kosong ("") terakhir. Tugas bertag/berpenanggung jawab banyak muncul di setiap grupnya.
 */
export function groupTasks<T extends ViewTask>(
  tasks: T[],
  groupBy: string,
  ctx: ViewContext,
  order: string[] = [],
): TaskGroup<T>[] {
  if (groupBy === "none") return [{ key: "", tasks }];
  const keysOf = (t: T): string[] => {
    switch (groupBy) {
      case "stage":
        return [t.stageId ?? ""];
      case "priority":
        return [t.priority];
      case "dateDeadline":
        return [deadlineBucket(t, ctx.today)];
      case "assignee":
        return t.assigneeIds.length ? t.assigneeIds : [""];
      case "tags":
        return t.tags.length ? t.tags : [""];
      default: {
        const v = fieldValue(t, groupBy);
        if (Array.isArray(v)) return v.length ? v.map(String) : [""];
        return [v == null || v === "" ? "" : String(v)];
      }
    }
  };
  const fixed =
    groupBy === "priority"
      ? [...TASK_PRIORITY_VALUES].sort((a, b) => PRIORITY_RANK[a]! - PRIORITY_RANK[b]!)
      : groupBy === "dateDeadline"
        ? [...DEADLINE_BUCKETS]
        : order;
  const map = new Map<string, T[]>();
  for (const t of tasks)
    for (const k of keysOf(t)) {
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(t);
    }
  const keys = [
    ...fixed,
    ...[...map.keys()].filter((k) => k !== "" && !fixed.includes(k)).sort((a, b) => a.localeCompare(b, "id")),
    ...(map.has("") ? [""] : []),
  ];
  // Status kosong tetap tampil (kolom papan); grup lain hanya bila berisi.
  return keys
    .map((key) => ({ key, tasks: map.get(key) ?? [] }))
    .filter((g) => g.tasks.length || (groupBy === "stage" && order.includes(g.key)));
}

/* ───────────────────────── Dependensi & Gantt ───────────────────────── */

/**
 * Apakah menambah "taskId bergantung pada dependsOnId" membentuk siklus? Ya bila dependsOnId (langsung/tidak langsung)
 * sudah bergantung pada taskId, atau keduanya sama.
 */
export function hasDependencyCycle(
  edges: { taskId: string; dependsOnId: string }[],
  taskId: string,
  dependsOnId: string,
): boolean {
  if (taskId === dependsOnId) return true;
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.taskId, [...(next.get(e.taskId) ?? []), e.dependsOnId]);
  const seen = new Set<string>();
  const stack = [dependsOnId];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(next.get(cur) ?? []));
  }
  return false;
}

/** Rentang bar Gantt satu tugas: mulai..tenggat; hanya satu tanggal → bar satu hari; tanpa tanggal → null. */
export function taskSpan(
  t: Pick<ViewTask, "dateStart" | "dateDeadline">,
): { from: string; to: string } | null {
  const from = t.dateStart ?? t.dateDeadline;
  const to = t.dateDeadline ?? t.dateStart;
  return from && to ? { from, to } : null;
}

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

/**
 * Rentang tampilan Gantt: mencakup semua bar dan hari ini, diberi jeda dan diselaraskan ke awal minggu (Senin) /
 * awal bulan sesuai skala. `dayWidth` = lebar satu hari (px).
 */
export function ganttRange(
  tasks: Pick<ViewTask, "dateStart" | "dateDeadline">[],
  scale: "day" | "week" | "month",
  today: string,
): { from: string; to: string; days: number; dayWidth: number } {
  let min = today;
  let max = today;
  for (const t of tasks) {
    const s = taskSpan(t);
    if (!s) continue;
    if (s.from < min) min = s.from;
    if (s.to > max) max = s.to;
  }
  const pad = scale === "day" ? 3 : scale === "week" ? 7 : 14;
  let from = addIsoDays(min, -pad);
  let to = addIsoDays(max, pad);
  if (scale === "week" || scale === "day") {
    const dow = (new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7;
    from = addIsoDays(from, -dow);
  }
  if (scale === "month") {
    from = `${from.slice(0, 8)}01`;
    const d = new Date(`${to}T00:00:00Z`);
    to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  }
  const minDays = scale === "day" ? 21 : scale === "week" ? 56 : 120;
  if (daysBetween(from, to) + 1 < minDays) to = addIsoDays(from, minDays - 1);
  return {
    from,
    to,
    days: daysBetween(from, to) + 1,
    dayWidth: scale === "day" ? 36 : scale === "week" ? 16 : 5,
  };
}

/** Geser tugas di Gantt/Kalender: pindahkan mulai & tenggat bersama sebanyak `days` (durasi tetap). */
export function shiftDates(
  t: Pick<ViewTask, "dateStart" | "dateDeadline">,
  days: number,
): { dateStart: string | null; dateDeadline: string | null } {
  return {
    dateStart: t.dateStart ? addIsoDays(t.dateStart, days) : null,
    dateDeadline: t.dateDeadline ? addIsoDays(t.dateDeadline, days) : null,
  };
}

/** Ubah view tersimpan; hanya field yang dikirim yang berubah. */
export const projectViewPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(PROJECT_VIEW_KIND_VALUES),
    config: viewConfigSchema,
    shared: z.boolean(),
    sequence: z.coerce.number().int().min(0).max(100000),
  })
  .partial();
