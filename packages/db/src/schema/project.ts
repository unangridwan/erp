import { boolean, date, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

export const PROJECT_STATES = ["draft", "active", "on_hold", "done", "cancel"] as const;
export const PROJECT_BILLING_TYPES = ["none", "time_material", "fixed", "milestone"] as const;
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TIMESHEET_STATES = ["draft", "submitted", "approved", "rejected"] as const;
export const STAGE_CATEGORIES = ["todo", "active", "done"] as const;
export const PROJECT_FIELD_TYPES = [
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
export const PROJECT_VIEW_KINDS = ["list", "board", "calendar", "gantt", "table"] as const;

export const PROJECT_PRIVACIES = ["space", "private"] as const;
export const SPACE_PRIVACIES = ["company", "private"] as const;
export const PROJECT_ACCESS_ROLES = ["owner", "editor", "viewer"] as const;

/** Proyek: pelanggan, manajer, anggaran jam & biaya, cara penagihan, dimensi akuntansi. */
export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  partnerId: uuid("partner_id"),
  managerId: uuid("manager_id"),
  dateStart: date("date_start"),
  dateEnd: date("date_end"),
  state: text("state", { enum: PROJECT_STATES }).notNull().default("active"),
  budgetHours: numeric("budget_hours", { precision: 12, scale: 2 }),
  budgetCost: numeric("budget_cost", { precision: 20, scale: 2 }),
  billingType: text("billing_type", { enum: PROJECT_BILLING_TYPES }).notNull().default("none"),
  billRate: numeric("bill_rate", { precision: 20, scale: 2 }),
  fixedPrice: numeric("fixed_price", { precision: 20, scale: 2 }),
  productId: uuid("product_id"),
  branchId: uuid("branch_id"),
  businessUnitId: uuid("business_unit_id"),
  profitCenterId: uuid("profit_center_id"),
  description: text("description"),
  /** Template proyek: disembunyikan dari daftar biasa, dipakai untuk "Buat dari template". */
  isTemplate: boolean("is_template").notNull().default(false),
  spaceId: uuid("space_id"),
  folderId: uuid("folder_id"),
  /** `space` = mengikuti akses ruang; `private` = manajer, anggota, dan yang diberi akses saja. */
  privacy: text("privacy", { enum: PROJECT_PRIVACIES }).notNull().default("space"),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Status tugas: bawaan perusahaan (projectId null) atau milik satu proyek. */
export const projectStages = pgTable("project_stages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  projectId: uuid("project_id"),
  color: text("color").notNull().default("#64748b"),
  category: text("category", { enum: STAGE_CATEGORIES }).notNull().default("active"),
  name: text("name").notNull(),
  sequence: integer("sequence").notNull().default(10),
  isDone: boolean("is_done").notNull().default(false),
  fold: boolean("fold").notNull().default(false),
  ...audit,
});

/** Anggota proyek; tarif biaya/tagih per jam opsional (override). */
export const projectMembers = pgTable("project_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  role: text("role"),
  costRate: numeric("cost_rate", { precision: 20, scale: 2 }),
  billRate: numeric("bill_rate", { precision: 20, scale: 2 }),
  createdAt: audit.createdAt,
});

export const projectTasks = pgTable("project_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  parentId: uuid("parent_id"),
  stageId: uuid("stage_id"),
  name: text("name").notNull(),
  assigneeId: uuid("assignee_id"),
  priority: text("priority", { enum: TASK_PRIORITIES }).notNull().default("normal"),
  dateDeadline: date("date_deadline"),
  estimateHours: numeric("estimate_hours", { precision: 10, scale: 2 }),
  sequence: integer("sequence").notNull().default(10),
  description: text("description"),
  dateStart: date("date_start"),
  tags: text("tags").array().notNull().default([]),
  customValues: jsonb("custom_values").$type<Record<string, unknown>>().notNull().default({}),
  descriptionDoc: jsonb("description_doc"),
  completedBy: uuid("completed_by"),
  doneAt: timestamp("done_at", { withTimezone: true }),
  /** Aturan tugas berulang (lihat `recurrenceSchema`). */
  recurrence: jsonb("recurrence").$type<{
    freq: "daily" | "weekly" | "monthly";
    interval: number;
    weekdays?: number[];
    until?: string | null;
    count?: number | null;
  }>(),
  /** Akar rangkaian tugas berulang (null = tugas pertama / tidak berulang). */
  recurrenceParentId: uuid("recurrence_parent_id"),
  /** Tampil di portal pelanggan bagi tamu proyek. */
  visibleToGuest: boolean("visible_to_guest").notNull().default(false),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Jam kerja karyawan pada proyek/tugas; biaya per jam dibekukan saat disetujui. */
export const timesheets = pgTable("timesheets", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  projectId: uuid("project_id").notNull(),
  taskId: uuid("task_id"),
  date: date("date").notNull(),
  hours: numeric("hours", { precision: 5, scale: 2 }).notNull(),
  description: text("description"),
  billable: boolean("billable").notNull().default(true),
  state: text("state", { enum: TIMESHEET_STATES }).notNull().default("draft"),
  costRate: numeric("cost_rate", { precision: 20, scale: 2 }),
  costAmount: numeric("cost_amount", { precision: 20, scale: 2 }),
  billRate: numeric("bill_rate", { precision: 20, scale: 2 }),
  invoiceLineId: uuid("invoice_line_id"),
  /** Faktur pelanggan yang menagih timesheet ini (tertagih selama faktur ada & belum dibalik). */
  invoiceMoveId: uuid("invoice_move_id"),
  rejectReason: text("reject_reason"),
  approvedBy: uuid("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Milestone penagihan proyek (nilai tetap per tahap pekerjaan). */
export const projectMilestones = pgTable("project_milestones", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  name: text("name").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  dateDeadline: date("date_deadline"),
  reachedAt: date("reached_at"),
  sequence: integer("sequence").notNull().default(10),
  invoiceLineId: uuid("invoice_line_id"),
  invoiceMoveId: uuid("invoice_move_id"),
  ...audit,
});

/** Penanggung jawab tugas (banyak); `project_tasks.assignee_id` = yang pertama. */
export const projectTaskAssignees = pgTable("project_task_assignees", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  taskId: uuid("task_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  sequence: integer("sequence").notNull().default(10),
});

export const projectTaskChecklists = pgTable("project_task_checklists", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  taskId: uuid("task_id").notNull(),
  name: text("name").notNull(),
  done: boolean("done").notNull().default(false),
  doneAt: timestamp("done_at", { withTimezone: true }),
  assigneeId: uuid("assignee_id"),
  sequence: integer("sequence").notNull().default(10),
  createdAt: audit.createdAt,
});

/** Dependensi finish→start: `taskId` menunggu `dependsOnId` selesai. */
export const projectTaskDependencies = pgTable("project_task_dependencies", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  taskId: uuid("task_id").notNull(),
  dependsOnId: uuid("depends_on_id").notNull(),
  kind: text("kind", { enum: ["blocks"] })
    .notNull()
    .default("blocks"),
  createdAt: audit.createdAt,
});

export const projectCustomFields = pgTable("project_custom_fields", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  name: text("name").notNull(),
  fieldType: text("field_type", { enum: PROJECT_FIELD_TYPES }).notNull(),
  options: jsonb("options").$type<{ id: string; label: string; color?: string }[]>().notNull().default([]),
  sequence: integer("sequence").notNull().default(10),
  ...audit,
});

/** View tersimpan; `userId` null = dibagikan ke proyek. */
export const projectViews = pgTable("project_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id"),
  userId: uuid("user_id"),
  name: text("name").notNull(),
  kind: text("kind", { enum: PROJECT_VIEW_KINDS }).notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  sequence: integer("sequence").notNull().default(10),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Timer kerja yang sedang berjalan (satu per pengguna); dihentikan → timesheet draf. */
export const projectTimers = pgTable("project_timers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  userId: uuid("user_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  projectId: uuid("project_id").notNull(),
  taskId: uuid("task_id"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
});

export const projectTaskWatchers = pgTable("project_task_watchers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  taskId: uuid("task_id").notNull(),
  userId: uuid("user_id").notNull(),
  createdAt: audit.createdAt,
});

/** Aturan otomasi per proyek ("Ketika … maka …"). */
export const projectAutomations = pgTable("project_automations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  trigger: jsonb("trigger")
    .$type<{ type: string; stageId?: string | null; days?: number | null }>()
    .notNull(),
  conditions: jsonb("conditions").$type<{ priorities?: string[]; tags?: string[] }>().notNull().default({}),
  actions: jsonb("actions").$type<Record<string, unknown>[]>().notNull(),
  runCount: integer("run_count").notNull().default(0),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...audit,
});

/** De-dup pemberitahuan/pemicu tanggal per tugas per jenis per hari. */
export const projectTaskNotices = pgTable("project_task_notices", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  taskId: uuid("task_id").notNull(),
  kind: text("kind").notNull(),
  sentOn: date("sent_on").notNull(),
});

/** Ruang kerja: kelompok proyek teratas (Ruang › Folder › Proyek) dengan anggota & privasi sendiri. */
export const projectSpaces = pgTable("project_spaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  icon: text("icon"),
  color: text("color").notNull().default("#2563eb"),
  privacy: text("privacy", { enum: SPACE_PRIVACIES }).notNull().default("company"),
  sequence: integer("sequence").notNull().default(10),
  isDefault: boolean("is_default").notNull().default(false),
  createdBy: uuid("created_by"),
  ...audit,
});

export const projectSpaceMembers = pgTable("project_space_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  spaceId: uuid("space_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: text("role", { enum: PROJECT_ACCESS_ROLES }).notNull(),
  createdAt: audit.createdAt,
});

export const projectFolders = pgTable("project_folders", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  spaceId: uuid("space_id").notNull(),
  name: text("name").notNull(),
  sequence: integer("sequence").notNull().default(10),
  ...audit,
});

/** Akses per pengguna di satu proyek (termasuk yang bukan karyawan). */
export const projectAccess = pgTable("project_access", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: text("role", { enum: PROJECT_ACCESS_ROLES }).notNull(),
  createdAt: audit.createdAt,
});

/** Tamu proyek: kontak pelanggan dengan akun portal. */
export const projectGuests = pgTable("project_guests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  partnerId: uuid("partner_id").notNull(),
  canComment: boolean("can_comment").notNull().default(true),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const projectFavorites = pgTable("project_favorites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  projectId: uuid("project_id").notNull(),
  userId: uuid("user_id").notNull(),
  createdAt: audit.createdAt,
});
