/** Modul Proyek: proyek, tugas, timesheet, biaya per jam, dan progres. */
import { z } from "zod";

export const PROJECT_STATE_VALUES = ["draft", "active", "on_hold", "done", "cancel"] as const;
export const PROJECT_STATE_LABEL: Record<(typeof PROJECT_STATE_VALUES)[number], [string, string]> = {
  draft: ["Draf", "Draft"],
  active: ["Berjalan", "Active"],
  on_hold: ["Ditunda", "On hold"],
  done: ["Selesai", "Done"],
  cancel: ["Batal", "Cancelled"],
};
export const PROJECT_BILLING_VALUES = ["none", "time_material", "fixed", "milestone"] as const;
export const PROJECT_BILLING_LABEL: Record<(typeof PROJECT_BILLING_VALUES)[number], [string, string]> = {
  none: ["Tidak ditagih (internal)", "Not billed (internal)"],
  time_material: ["Per jam (time & material)", "Time & material"],
  fixed: ["Nilai tetap", "Fixed price"],
  milestone: ["Per milestone", "Milestones"],
};
export const TASK_PRIORITY_VALUES = ["low", "normal", "high", "urgent"] as const;
export const TIMESHEET_STATE_VALUES = ["draft", "submitted", "approved", "rejected"] as const;
export const TIMESHEET_STATE_LABEL: Record<(typeof TIMESHEET_STATE_VALUES)[number], [string, string]> = {
  draft: ["Draf", "Draft"],
  submitted: ["Diajukan", "Submitted"],
  approved: ["Disetujui", "Approved"],
  rejected: ["Ditolak", "Rejected"],
};

/** Status tugas bawaan (dibuat otomatis untuk perusahaan yang belum punya). */
export const DEFAULT_PROJECT_STAGES: {
  name: string;
  sequence: number;
  isDone: boolean;
  category: "todo" | "active" | "done";
  color: string;
}[] = [
  { name: "Baru", sequence: 10, isDone: false, category: "todo", color: "#94a3b8" },
  { name: "Dikerjakan", sequence: 20, isDone: false, category: "active", color: "#2563eb" },
  { name: "Ditinjau", sequence: 30, isDone: false, category: "active", color: "#7c3aed" },
  { name: "Selesai", sequence: 40, isDone: true, category: "done", color: "#16a34a" },
];

/** Jam kerja standar sebulan (PP 35/2021, pembagi upah sejam) dan sehari. */
export const MONTHLY_HOURS = 173;
export const DAILY_HOURS = 7;

/**
 * Biaya per jam dari upah kontrak: bulanan ÷ 173, harian ÷ 7; upah borongan (per satuan) tidak punya biaya per jam →
 * null (isi tarif biaya anggota proyek). Dibulatkan ke rupiah.
 */
export function hourlyCost(wage: string | number | null | undefined, wageType: string | null | undefined) {
  if (wage == null) return null;
  const w = Number(wage);
  if (!Number.isFinite(w) || w < 0) return null;
  if (wageType === "monthly") return Math.round(w / MONTHLY_HOURS);
  if (wageType === "daily") return Math.round(w / DAILY_HOURS);
  return null;
}

/** Progres proyek: jam vs anggaran, biaya vs anggaran, tugas selesai. Persen null bila tanpa anggaran. */
export function projectProgress(p: {
  hours: number;
  budgetHours: number | null;
  cost: number;
  budgetCost: number | null;
  tasks: number;
  tasksDone: number;
}) {
  const pct = (a: number, b: number | null) => (b && b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  return {
    hoursPct: pct(p.hours, p.budgetHours),
    costPct: pct(p.cost, p.budgetCost),
    tasksPct: p.tasks ? Math.round((p.tasksDone / p.tasks) * 1000) / 10 : null,
  };
}

const money = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === "number" ? v.toFixed(2) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), "Angka tidak valid (maks. 2 desimal, tidak negatif)");
const optionalMoney = money.nullish().or(z.literal("").transform(() => null));
const optionalUuid = z
  .string()
  .uuid()
  .nullish()
  .or(z.literal("").transform(() => null));
const isoDate = z.string().date();

export const projectSchema = z
  .object({
    code: z.string().trim().max(30).nullish(),
    name: z.string().trim().min(1).max(200),
    partnerId: optionalUuid,
    managerId: optionalUuid,
    dateStart: isoDate.nullish(),
    dateEnd: isoDate.nullish(),
    state: z.enum(PROJECT_STATE_VALUES).default("active"),
    budgetHours: optionalMoney,
    budgetCost: optionalMoney,
    billingType: z.enum(PROJECT_BILLING_VALUES).default("none"),
    billRate: optionalMoney,
    fixedPrice: optionalMoney,
    productId: optionalUuid,
    branchId: optionalUuid,
    businessUnitId: optionalUuid,
    profitCenterId: optionalUuid,
    description: z.string().trim().max(5000).nullish(),
  })
  .superRefine((p, ctx) => {
    if (p.dateStart && p.dateEnd && p.dateEnd < p.dateStart)
      ctx.addIssue({ code: "custom", message: "Tanggal selesai sebelum mulai", path: ["dateEnd"] });
    if (p.billingType !== "none" && !p.partnerId)
      ctx.addIssue({
        code: "custom",
        message: "Proyek yang ditagih wajib punya pelanggan",
        path: ["partnerId"],
      });
    if (p.billingType === "time_material" && !p.billRate)
      ctx.addIssue({ code: "custom", message: "Isi tarif tagih per jam", path: ["billRate"] });
    if (p.billingType === "fixed" && !p.fixedPrice)
      ctx.addIssue({ code: "custom", message: "Isi nilai kontrak proyek", path: ["fixedPrice"] });
  });

export const projectStageSchema = z.object({
  name: z.string().trim().min(1).max(80),
  sequence: z.coerce.number().int().min(0).max(10000).default(10),
  isDone: z.boolean().default(false),
  /** Kategori; bila diisi, `isDone` diselaraskan oleh database (category = done). */
  category: z.enum(["todo", "active", "done"]).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  fold: z.boolean().default(false),
});

export const projectMembersSchema = z.object({
  members: z
    .array(
      z.object({
        employeeId: z.string().uuid(),
        role: z.string().trim().max(80).nullish(),
        costRate: optionalMoney,
        billRate: optionalMoney,
      }),
    )
    .max(500)
    .superRefine((rows, ctx) => {
      const seen = new Set<string>();
      rows.forEach((r, i) => {
        if (seen.has(r.employeeId))
          ctx.addIssue({ code: "custom", message: "Anggota ganda", path: [i, "employeeId"] });
        seen.add(r.employeeId);
      });
    }),
});

export const projectTaskSchema = z.object({
  projectId: z.string().uuid(),
  parentId: optionalUuid,
  stageId: optionalUuid,
  name: z.string().trim().min(1).max(300),
  assigneeId: optionalUuid,
  priority: z.enum(TASK_PRIORITY_VALUES).default("normal"),
  dateDeadline: isoDate.nullish(),
  estimateHours: optionalMoney,
  description: z.string().trim().max(10000).nullish(),
});

export const taskMoveSchema = z.object({
  stageId: z.string().uuid(),
  sequence: z.coerce.number().int().min(0).max(1_000_000).optional(),
});

const hours = z.coerce
  .number()
  .positive("Jam harus lebih dari 0")
  .max(24, "Maksimal 24 jam")
  .refine((v) => Math.round(v * 100) === v * 100, "Maksimal 2 desimal");

export const timesheetSchema = z.object({
  projectId: z.string().uuid(),
  taskId: optionalUuid,
  date: isoDate,
  hours,
  description: z.string().trim().max(1000).nullish(),
  billable: z.boolean().default(true),
});

/** Isi satu minggu sekaligus: baris proyek/tugas × tanggal; jam 0 = hapus draf baris itu. */
export const timesheetWeekSchema = z.object({
  weekStart: isoDate,
  rows: z
    .array(
      z.object({
        projectId: z.string().uuid(),
        taskId: optionalUuid,
        hours: z.record(isoDate, z.coerce.number().min(0).max(24)),
        description: z.string().trim().max(1000).nullish(),
      }),
    )
    .max(100),
});

export const timesheetIdsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(1000),
  reason: z.string().trim().max(500).nullish(),
});

const amount = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === "number" ? v.toFixed(2) : v.trim()))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), "Angka tidak valid (maks. 2 desimal, tidak negatif)");

export const projectMilestoneSchema = z.object({
  name: z.string().trim().min(1).max(200),
  amount,
  dateDeadline: z.string().date().nullish(),
  sequence: z.coerce.number().int().min(0).max(100000).default(10),
});

/** Buat faktur proyek: T&M sampai tanggal `to`, milestone terpilih, atau termin % nilai kontrak. */
export const projectInvoiceSchema = z.object({
  to: z.string().date().nullish(),
  date: z.string().date().nullish(),
  milestoneIds: z.array(z.string().uuid()).max(200).optional(),
  percent: z.coerce.number().positive().max(100).nullish(),
});
