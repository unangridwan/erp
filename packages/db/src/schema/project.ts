import { boolean, date, integer, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

export const PROJECT_STATES = ["draft", "active", "on_hold", "done", "cancel"] as const;
export const PROJECT_BILLING_TYPES = ["none", "time_material", "fixed", "milestone"] as const;
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TIMESHEET_STATES = ["draft", "submitted", "approved", "rejected"] as const;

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
  createdBy: uuid("created_by"),
  ...audit,
});

/** Tahap kanban tugas per perusahaan. */
export const projectStages = pgTable("project_stages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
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
  doneAt: timestamp("done_at", { withTimezone: true }),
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
