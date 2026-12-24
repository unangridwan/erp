/**
 * Proyek kelas ClickUp (P3): Tugas Saya, timer, tugas berulang, pengikut, template proyek, dan otomasi proyek.
 */
import { z } from "zod";
import { TASK_PRIORITY_VALUES } from "./project.js";
import { tagsSchema } from "./project-views.js";

const uuid = z.string().uuid();
const isoDate = z.string().date();

const DAY = 864e5;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDaysIso = (iso: string, days: number) => toIso(toMs(iso) + days * DAY);
/** Selisih hari b − a. */
export const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);

/* ───────────── Tugas berulang ───────────── */

export const RECURRENCE_FREQ_VALUES = ["daily", "weekly", "monthly"] as const;
export type RecurrenceFreq = (typeof RECURRENCE_FREQ_VALUES)[number];
export const RECURRENCE_FREQ_LABEL: Record<RecurrenceFreq, [string, string]> = {
  daily: ["Harian", "Daily"],
  weekly: ["Mingguan", "Weekly"],
  monthly: ["Bulanan", "Monthly"],
};
/** 0 = Minggu … 6 = Sabtu (sama dengan `Date.getUTCDay`). */
export const WEEKDAY_SHORT: [string, string][] = [
  ["Min", "Sun"],
  ["Sen", "Mon"],
  ["Sel", "Tue"],
  ["Rab", "Wed"],
  ["Kam", "Thu"],
  ["Jum", "Fri"],
  ["Sab", "Sat"],
];

export const recurrenceSchema = z
  .object({
    freq: z.enum(RECURRENCE_FREQ_VALUES),
    interval: z.number().int().min(1).max(99).default(1),
    /** Mingguan: hari dalam minggu (kosong = hari yang sama dengan tenggat). */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    /** Berhenti setelah tanggal ini. */
    until: isoDate.nullish(),
    /** Berhenti setelah sekian kejadian (termasuk yang pertama). */
    count: z.number().int().min(1).max(500).nullish(),
  })
  .transform((r) => ({
    ...r,
    weekdays: r.weekdays?.length ? [...new Set(r.weekdays)].sort((a, b) => a - b) : undefined,
  }));
export type Recurrence = z.infer<typeof recurrenceSchema>;

/** Senin minggu itu (ms). */
const weekStart = (ms: number) => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY;

/**
 * Tanggal kejadian berikutnya setelah `base` (tenggat/tanggal mulai kejadian saat ini). `null` bila melewati
 * `until`. Bulanan memakai tanggal yang sama (dipotong ke akhir bulan bila bulannya lebih pendek).
 */
export function nextTaskOccurrence(rule: Recurrence, base: string): string | null {
  const b = toMs(base);
  let next: number;
  if (rule.freq === "daily") next = b + rule.interval * DAY;
  else if (rule.freq === "weekly") {
    if (!rule.weekdays?.length) next = b + rule.interval * 7 * DAY;
    else {
      const w0 = weekStart(b);
      next = Number.NaN;
      for (let d = b + DAY; d <= b + (rule.interval * 7 + 7) * DAY; d += DAY) {
        const weeks = Math.round((weekStart(d) - w0) / (7 * DAY));
        if (weeks % rule.interval === 0 && rule.weekdays.includes(new Date(d).getUTCDay())) {
          next = d;
          break;
        }
      }
    }
  } else {
    const dt = new Date(b);
    const day = dt.getUTCDate();
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + rule.interval;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    next = Date.UTC(y, m, Math.min(day, last));
  }
  const iso = toIso(next);
  if (rule.until && iso > rule.until) return null;
  return iso;
}

/** Ringkasan aturan, mis. "Setiap 2 minggu (Sen, Kam) s.d. 2027-01-31". */
export function describeRecurrence(rule: Recurrence, lang: 0 | 1 = 0): string {
  const unit = { daily: ["hari", "day"], weekly: ["minggu", "week"], monthly: ["bulan", "month"] }[rule.freq];
  let s =
    rule.interval === 1
      ? RECURRENCE_FREQ_LABEL[rule.freq][lang]
      : lang === 0
        ? `Setiap ${rule.interval} ${unit[0]}`
        : `Every ${rule.interval} ${unit[1]}s`;
  if (rule.freq === "weekly" && rule.weekdays?.length)
    s += ` (${rule.weekdays.map((d) => WEEKDAY_SHORT[d]![lang]).join(", ")})`;
  if (rule.count) s += lang === 0 ? `, ${rule.count}×` : `, ${rule.count} times`;
  if (rule.until) s += lang === 0 ? ` s.d. ${rule.until}` : ` until ${rule.until}`;
  return s;
}

/* ───────────── Timer ───────────── */

/** Timer yang berjalan lebih lama dari ini harus dikonfirmasi jamnya saat dihentikan. */
export const TIMER_CONFIRM_HOURS = 12;

/** Jam dari durasi timer: dibulatkan ke 0,25 jam terdekat, minimal 0,25. */
export function timerHours(ms: number): number {
  return Math.max(0.25, Math.round((Math.max(0, ms) / 3_600_000) * 4) / 4);
}

export const timerStopSchema = z.object({
  description: z.string().trim().max(1000).nullish(),
  /** Jam yang dicatat (wajib bila timer > 12 jam); bawaan = durasi dibulatkan. */
  hours: z.number().min(0.25).max(24).multipleOf(0.25).nullish(),
  /** Buang timer tanpa membuat timesheet. */
  discard: z.boolean().optional(),
});

/* ───────────── Tugas Saya ───────────── */

export const MY_TASK_BUCKETS = ["overdue", "today", "week", "later", "none"] as const;
export type MyTaskBucket = (typeof MY_TASK_BUCKETS)[number];
export const MY_TASK_BUCKET_LABEL: Record<MyTaskBucket, [string, string]> = {
  overdue: ["Terlambat", "Overdue"],
  today: ["Hari ini", "Today"],
  week: ["7 hari ke depan", "Next 7 days"],
  later: ["Nanti", "Later"],
  none: ["Tanpa tenggat", "No due date"],
};

export function myTaskBucket(deadline: string | null | undefined, today: string): MyTaskBucket {
  if (!deadline) return "none";
  if (deadline < today) return "overdue";
  if (deadline === today) return "today";
  if (deadline <= addDaysIso(today, 7)) return "week";
  return "later";
}

/* ───────────── Otomasi proyek ───────────── */

export const PROJECT_AUTOMATION_TRIGGERS = [
  "task_created",
  "status_changed",
  "assignee_changed",
  "checklist_completed",
  "due_soon",
  "due_passed",
] as const;
export type ProjectAutomationTrigger = (typeof PROJECT_AUTOMATION_TRIGGERS)[number];
export const PROJECT_AUTOMATION_TRIGGER_LABEL: Record<ProjectAutomationTrigger, [string, string]> = {
  task_created: ["Tugas dibuat", "Task created"],
  status_changed: ["Status berubah", "Status changes"],
  assignee_changed: ["Penanggung jawab berubah", "Assignee changes"],
  checklist_completed: ["Semua checklist selesai", "Checklist completed"],
  due_soon: ["Tenggat mendekat", "Due date approaching"],
  due_passed: ["Lewat tenggat", "Past due date"],
};

export const PROJECT_AUTOMATION_ACTIONS = [
  "set_status",
  "assign",
  "set_priority",
  "add_tags",
  "add_watchers",
  "set_deadline",
  "notify",
] as const;
export type ProjectAutomationActionType = (typeof PROJECT_AUTOMATION_ACTIONS)[number];
export const PROJECT_AUTOMATION_ACTION_LABEL: Record<ProjectAutomationActionType, [string, string]> = {
  set_status: ["Ubah status", "Change status"],
  assign: ["Tugaskan ke", "Assign to"],
  set_priority: ["Ubah prioritas", "Change priority"],
  add_tags: ["Tambah tag", "Add tags"],
  add_watchers: ["Tambah pengikut", "Add watchers"],
  set_deadline: ["Atur tenggat", "Set due date"],
  notify: ["Kirim notifikasi", "Send notification"],
};
export const NOTIFY_TARGETS = ["assignees", "watchers", "manager", "creator"] as const;
export const NOTIFY_TARGET_LABEL: Record<(typeof NOTIFY_TARGETS)[number], [string, string]> = {
  assignees: ["Penanggung jawab", "Assignees"],
  watchers: ["Pengikut", "Watchers"],
  manager: ["Manajer proyek", "Project manager"],
  creator: ["Pembuat tugas", "Task creator"],
};

export const projectAutomationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_status"), stageId: uuid }),
  z.object({
    type: z.literal("assign"),
    employeeIds: z.array(uuid).min(1).max(20),
    mode: z.enum(["add", "replace"]).default("add"),
  }),
  z.object({ type: z.literal("set_priority"), priority: z.enum(TASK_PRIORITY_VALUES) }),
  z.object({ type: z.literal("add_tags"), tags: tagsSchema.pipe(z.array(z.string()).min(1)) }),
  z.object({ type: z.literal("add_watchers"), userIds: z.array(uuid).min(1).max(20) }),
  /** Tenggat = hari pemicu + `days` (0 = hari itu). */
  z.object({ type: z.literal("set_deadline"), days: z.number().int().min(0).max(365) }),
  z.object({
    type: z.literal("notify"),
    to: z.array(z.enum(NOTIFY_TARGETS)).min(1),
    message: z.string().trim().min(1).max(300),
  }),
]);
export type ProjectAutomationAction = z.infer<typeof projectAutomationActionSchema>;

export const projectAutomationSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    active: z.boolean().default(true),
    trigger: z.object({
      type: z.enum(PROJECT_AUTOMATION_TRIGGERS),
      /** status_changed: hanya bila pindah ke status ini (kosong = status apa pun). */
      stageId: uuid.nullish(),
      /** due_soon: sekian hari sebelum tenggat. */
      days: z.number().int().min(0).max(60).nullish(),
    }),
    conditions: z
      .object({
        priorities: z.array(z.enum(TASK_PRIORITY_VALUES)).max(4).optional(),
        /** Tugas punya salah satu tag ini. */
        tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      })
      .default({}),
    actions: z.array(projectAutomationActionSchema).min(1).max(10),
  })
  .superRefine((r, ctx) => {
    if (r.trigger.type === "due_soon" && r.trigger.days == null)
      ctx.addIssue({ code: "custom", message: "Isi jumlah hari sebelum tenggat", path: ["trigger", "days"] });
  });
export type ProjectAutomation = z.infer<typeof projectAutomationSchema>;

export interface AutomationTaskFacts {
  priority: string;
  tags: string[];
}
/** Syarat tambahan aturan terpenuhi? */
export function automationMatches(conditions: ProjectAutomation["conditions"], t: AutomationTaskFacts) {
  if (conditions.priorities?.length && !conditions.priorities.includes(t.priority as "normal")) return false;
  if (conditions.tags?.length) {
    const have = new Set(t.tags.map((x) => x.toLowerCase()));
    if (!conditions.tags.some((x) => have.has(x.toLowerCase()))) return false;
  }
  return true;
}

/* ───────────── Template proyek ───────────── */

export interface ProjectTemplateTask {
  name: string;
  /** Hari mulai & tenggat relatif terhadap tanggal mulai proyek. */
  start: number;
  due: number;
  priority?: (typeof TASK_PRIORITY_VALUES)[number];
  estimate?: number;
  tags?: string[];
  checklist?: string[];
  /** Indeks tugas lain di template yang harus selesai dulu. */
  after?: number[];
}
export interface BuiltinProjectTemplate {
  key: string;
  name: [string, string];
  description: [string, string];
  icon: string;
  tasks: ProjectTemplateTask[];
  docs?: { title: string; icon: string; template: string }[];
}

export const BUILTIN_PROJECT_TEMPLATES: BuiltinProjectTemplate[] = [
  {
    key: "client_onboarding",
    name: ["Implementasi Klien", "Client Implementation"],
    description: [
      "Kickoff, analisis kebutuhan, konfigurasi, migrasi data, pelatihan, dan go-live",
      "Kickoff, requirements, configuration, data migration, training, and go-live",
    ],
    icon: "🤝",
    tasks: [
      {
        name: "Rapat kickoff dengan klien",
        start: 0,
        due: 1,
        priority: "high",
        tags: ["klien"],
        checklist: ["Kirim agenda", "Perkenalan tim", "Sepakati jadwal & PIC", "Kirim notulen"],
      },
      {
        name: "Analisis kebutuhan & proses bisnis",
        start: 2,
        due: 9,
        estimate: 16,
        checklist: ["Wawancara per departemen", "Dokumentasikan proses saat ini", "Daftar gap"],
        after: [0],
      },
      {
        name: "Konfigurasi sistem",
        start: 10,
        due: 20,
        estimate: 24,
        after: [1],
      },
      {
        name: "Migrasi data awal",
        start: 14,
        due: 22,
        estimate: 12,
        checklist: ["Template impor", "Validasi data master", "Impor saldo awal", "Rekonsiliasi"],
        after: [1],
      },
      {
        name: "Pelatihan pengguna",
        start: 23,
        due: 27,
        estimate: 8,
        tags: ["klien"],
        after: [2, 3],
      },
      {
        name: "Go-live & pendampingan",
        start: 28,
        due: 35,
        priority: "urgent",
        checklist: ["Cut-over", "Cek transaksi pertama", "Serah terima dukungan"],
        after: [4],
      },
    ],
    docs: [
      { title: "Notulen kickoff", icon: "📝", template: "meeting" },
      { title: "Lingkup & kebutuhan", icon: "📄", template: "prd" },
    ],
  },
  {
    key: "product_launch",
    name: ["Peluncuran Produk", "Product Launch"],
    description: [
      "Riset pasar, penetapan harga, materi pemasaran, stok, dan hari peluncuran",
      "Market research, pricing, marketing collateral, stock, and launch day",
    ],
    icon: "🚀",
    tasks: [
      { name: "Riset pasar & pesaing", start: 0, due: 7, estimate: 12 },
      { name: "Tetapkan harga & margin", start: 8, due: 10, priority: "high", after: [0] },
      {
        name: "Siapkan stok & kemasan",
        start: 8,
        due: 21,
        checklist: ["Pesan bahan", "Produksi batch pertama", "Uji kualitas"],
        after: [0],
      },
      {
        name: "Materi pemasaran",
        start: 11,
        due: 20,
        tags: ["marketing"],
        checklist: ["Foto produk", "Brosur", "Konten media sosial"],
        after: [1],
      },
      { name: "Pelatihan tim penjualan", start: 18, due: 21, after: [1, 3] },
      {
        name: "Hari peluncuran",
        start: 22,
        due: 22,
        priority: "urgent",
        after: [2, 3, 4],
      },
      { name: "Evaluasi 30 hari", start: 52, due: 55, after: [5] },
    ],
    docs: [{ title: "Spesifikasi produk", icon: "📄", template: "prd" }],
  },
  {
    key: "marketing_campaign",
    name: ["Kampanye Marketing", "Marketing Campaign"],
    description: [
      "Brief, konten, jadwal tayang, iklan, dan laporan hasil",
      "Brief, content, publishing schedule, ads, and results report",
    ],
    icon: "📣",
    tasks: [
      { name: "Brief kampanye & target", start: 0, due: 2, priority: "high", tags: ["marketing"] },
      {
        name: "Produksi konten",
        start: 3,
        due: 12,
        estimate: 20,
        tags: ["marketing"],
        checklist: ["Naskah", "Desain visual", "Video pendek", "Persetujuan"],
        after: [0],
      },
      { name: "Jadwal tayang & kanal", start: 10, due: 13, after: [0] },
      { name: "Iklan berbayar", start: 14, due: 28, tags: ["marketing"], after: [1, 2] },
      { name: "Laporan hasil kampanye", start: 29, due: 31, after: [3] },
    ],
    docs: [{ title: "Retrospektif kampanye", icon: "🔁", template: "retro" }],
  },
];

export const projectFromTemplateSchema = z
  .object({
    /** Template bawaan (`BUILTIN_PROJECT_TEMPLATES.key`) atau proyek yang ditandai template. */
    template: z.string().max(40).nullish(),
    sourceId: uuid.nullish(),
    name: z.string().trim().min(1).max(200),
    code: z.string().trim().max(30).nullish(),
    dateStart: isoDate,
    partnerId: uuid.nullish(),
    managerId: uuid.nullish(),
    /** Salin anggota & penanggung jawab tugas (template proyek saja). */
    includeMembers: z.boolean().default(true),
    includeDocs: z.boolean().default(true),
    /** Letak proyek baru; kosong = ruang proyek template (bila boleh) atau ruang bawaan. */
    spaceId: uuid.nullish(),
    folderId: uuid.nullish(),
  })
  .superRefine((v, ctx) => {
    if (!v.template === !v.sourceId)
      ctx.addIssue({ code: "custom", message: "Pilih satu template", path: ["template"] });
  });
