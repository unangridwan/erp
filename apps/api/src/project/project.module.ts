import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, schema, sql, type Db } from "@erp/db";
import {
  hasPermission,
  projectMembersSchema,
  projectSchema,
  projectStageSchema,
  projectTaskSchema,
  taskMoveSchema,
  timesheetIdsSchema,
  timesheetSchema,
  timesheetWeekSchema,
} from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { ActivityService, registerActivityModel } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { createCrudController } from "../common/crud.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { SequenceService } from "../sequences/sequence.service.js";
import { ProjectService, type Project } from "./project.service.js";
import { ProjectBillingController, ProjectBillingService } from "./project-billing.js";
import { AccountingModule } from "../accounting/accounting.module.js";

const P = schema.projects;
const PM = schema.projectMembers;
const T = schema.projectTasks;
const TS = schema.timesheets;
const E = schema.employees;

registerActivityModel("project", "project.read");
registerActivityModel("project_task", "project.read");

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

const StagesController = createCrudController({
  path: "project-stages",
  model: "project_stage",
  table: schema.projectStages,
  schema: projectStageSchema,
  read: "project.read",
  write: "project.manage",
  searchColumns: [schema.projectStages.name],
  orderBy: schema.projectStages.sequence,
  companyColumn: schema.projectStages.companyId,
  perCompany: true,
  beforeDelete: async (tx, row) => {
    const [used] = await tx
      .select({ id: T.id })
      .from(T)
      .where(eq(T.stageId, (row as { id: string }).id))
      .limit(1);
    if (used) throw new BadRequestException("Tahap masih dipakai tugas; pindahkan tugasnya dulu");
  },
});

/** Proyek: daftar, detail, anggota, ringkasan, dan kanban tugas. */
@Controller("projects")
class ProjectsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  @Get()
  @RequirePermission("project.read")
  list(@Query("state") state?: string, @Query("q") q?: string, @Query("partnerId") partnerId?: string) {
    return this.tenantDb.run(async (tx) => {
      const rows = await tx
        .select({
          project: P,
          partnerName: schema.partners.name,
          managerName: schema.users.name,
          tasks: sql<number>`(select count(*)::int from ${T} t where t.project_id = ${P.id})`,
          hours: sql<string>`(select coalesce(sum(s.hours), 0) from ${TS} s where s.project_id = ${P.id} and s.state <> 'rejected')`,
          cost: sql<string>`(select coalesce(sum(s.cost_amount), 0) from ${TS} s where s.project_id = ${P.id})`,
        })
        .from(P)
        .leftJoin(schema.partners, eq(schema.partners.id, P.partnerId))
        .leftJoin(schema.users, eq(schema.users.id, P.managerId))
        .where(
          and(
            eq(P.companyId, currentContext().companyId),
            state && state !== "all" ? eq(P.state, state as "active") : undefined,
            q ? or(ilike(P.name, `%${q}%`), ilike(P.code, `%${q}%`)) : undefined,
            partnerId && /^[0-9a-f-]{36}$/i.test(partnerId) ? eq(P.partnerId, partnerId) : undefined,
          ),
        )
        .orderBy(desc(P.createdAt));
      return rows.map((r) => ({
        ...r.project,
        partnerName: r.partnerName,
        managerName: r.managerName,
        tasks: r.tasks,
        hours: Number(r.hours),
        cost: Number(r.cost),
      }));
    });
  }

  @Get(":id")
  @RequirePermission("project.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.detail(tx, id));
  }

  @Post()
  @RequirePermission("project.write")
  create(@Body() body: unknown) {
    const input = parse(projectSchema, body);
    return this.tenantDb.run(async (tx) => this.detail(tx, (await this.projects.create(tx, input)).id));
  }

  @Put(":id")
  @RequirePermission("project.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.projects.find(tx, id);
      this.assertManage(current);
      await this.projects.validate(tx, input);
      const code = input.code?.trim() || current.code;
      if (code !== current.code) {
        const [dup] = await tx
          .select({ id: P.id })
          .from(P)
          .where(and(eq(P.companyId, current.companyId), eq(P.code, code), sql`${P.id} <> ${id}`));
        if (dup) throw fieldError("code", "Kode proyek sudah dipakai");
      }
      await tx
        .update(P)
        .set({
          ...this.projects.values(input),
          code,
          managerId: input.managerId ?? current.managerId,
          updatedAt: sql`now()`,
        })
        .where(eq(P.id, id));
      await this.activity.log(tx, { resModel: "project", resId: id, action: "update" });
      return this.detail(tx, id);
    });
  }

  /** Hapus proyek tanpa timesheet; yang sudah berjalan cukup dibatalkan/diselesaikan. */
  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      await this.projects.find(tx, id);
      const [used] = await tx.select({ id: TS.id }).from(TS).where(eq(TS.projectId, id)).limit(1);
      if (used)
        throw new BadRequestException("Proyek sudah punya timesheet; ubah statusnya menjadi batal/selesai");
      await tx.delete(P).where(eq(P.id, id));
    });
  }

  /** Ganti daftar anggota (karyawan aktif perusahaan ini) beserta tarif biaya/tagih opsional. */
  @Put(":id/members")
  @RequirePermission("project.write")
  members(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectMembersSchema, body);
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      this.assertManage(project);
      const ids = input.members.map((m) => m.employeeId);
      if (ids.length) {
        const found = await tx
          .select({ id: E.id })
          .from(E)
          .where(and(inArray(E.id, ids), eq(E.companyId, project.companyId)));
        if (found.length !== ids.length)
          throw fieldError("members", "Karyawan tidak ditemukan di perusahaan ini");
      }
      await tx.delete(PM).where(eq(PM.projectId, id));
      if (ids.length)
        await tx.insert(PM).values(
          input.members.map((m) => ({
            projectId: id,
            employeeId: m.employeeId,
            role: m.role ?? null,
            costRate: m.costRate ?? null,
            billRate: m.billRate ?? null,
          })),
        );
      await this.activity.log(tx, {
        resModel: "project",
        resId: id,
        action: "comment",
        message: `Anggota proyek diperbarui (${ids.length} orang)`,
      });
      return this.detail(tx, id);
    });
  }

  @Get(":id/summary")
  @RequirePermission("project.read")
  summary(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => this.projects.summary(tx, await this.projects.find(tx, id)));
  }

  /** Kanban tugas: tahap perusahaan + tugas proyek (dengan jam tercatat). */
  @Get(":id/tasks")
  @RequirePermission("project.read")
  tasks(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      const stages = await this.projects.stages(tx, project.companyId);
      const tasks = await tx
        .select({
          task: T,
          assigneeName: E.name,
          hours: sql<string>`(select coalesce(sum(s.hours), 0) from ${TS} s where s.task_id = ${T.id} and s.state <> 'rejected')`,
        })
        .from(T)
        .leftJoin(E, eq(E.id, T.assigneeId))
        .where(eq(T.projectId, id))
        .orderBy(asc(T.sequence), asc(T.createdAt));
      return {
        stages,
        tasks: tasks.map((t) => ({ ...t.task, assigneeName: t.assigneeName, hours: Number(t.hours) })),
      };
    });
  }

  private assertManage(project: Project) {
    if (!this.projects.canManage(project) && !hasPermission(currentContext().permissions, "project.write"))
      throw new ForbiddenException("Tidak berhak mengubah proyek ini");
  }

  private async detail(tx: Db, id: string) {
    const project = await this.projects.find(tx, id);
    const members = await tx
      .select({ member: PM, name: E.name, employeeNumber: E.employeeNumber, userId: E.userId })
      .from(PM)
      .innerJoin(E, eq(E.id, PM.employeeId))
      .where(eq(PM.projectId, id))
      .orderBy(asc(E.name));
    const [partner] = project.partnerId
      ? await tx
          .select({ name: schema.partners.name })
          .from(schema.partners)
          .where(eq(schema.partners.id, project.partnerId))
      : [];
    const [manager] = project.managerId
      ? await tx
          .select({ name: schema.users.name })
          .from(schema.users)
          .where(eq(schema.users.id, project.managerId))
      : [];
    return {
      ...project,
      partnerName: partner?.name ?? null,
      managerName: manager?.name ?? null,
      canManage: this.projects.canManage(project),
      members: members.map((m) => ({
        ...m.member,
        name: m.name,
        employeeNumber: m.employeeNumber,
        userId: m.userId,
      })),
    };
  }
}

/** Tugas proyek: buat, ubah, pindah tahap (kanban), hapus. */
@Controller("project-tasks")
class TasksController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  @Post()
  @RequirePermission("project.write")
  create(@Body() body: unknown) {
    const input = parse(projectTaskSchema, body);
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, input.projectId);
      const values = await this.values(tx, project, input);
      const stageId = values.stageId ?? (await this.projects.stages(tx, project.companyId))[0]!.id;
      const [max] = await tx
        .select({ seq: sql<number>`coalesce(max(${T.sequence}), 0)::int` })
        .from(T)
        .where(and(eq(T.projectId, project.id), eq(T.stageId, stageId)));
      const [row] = await tx
        .insert(T)
        .values({
          ...values,
          stageId,
          projectId: project.id,
          sequence: (max?.seq ?? 0) + 10,
          createdBy: currentContext().userId,
        })
        .returning();
      await this.activity.log(tx, { resModel: "project_task", resId: row!.id, action: "create" });
      return row;
    });
  }

  @Patch(":id")
  @RequirePermission("project.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id);
      const input = parse(projectTaskSchema, {
        ...this.plain(current),
        ...(body as object),
        projectId: current.projectId,
      });
      const project = await this.projects.find(tx, current.projectId);
      const values = await this.values(tx, project, input, id);
      const [row] = await tx
        .update(T)
        .set({
          ...values,
          stageId: values.stageId ?? current.stageId,
          doneAt: await this.doneAt(tx, values.stageId ?? current.stageId, current.doneAt),
          updatedAt: sql`now()`,
        })
        .where(eq(T.id, id))
        .returning();
      return row;
    });
  }

  /** Pindah tahap (drag & drop kanban). */
  @Post(":id/move")
  @HttpCode(200)
  @RequirePermission("project.write")
  move(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(taskMoveSchema, body);
    return this.tenantDb.run(async (tx) => {
      const task = await this.find(tx, id);
      const stages = await this.projects.stages(tx);
      const stage = stages.find((s) => s.id === input.stageId);
      if (!stage) throw fieldError("stageId", "Tahap tidak ditemukan");
      const [row] = await tx
        .update(T)
        .set({
          stageId: stage.id,
          ...(input.sequence != null ? { sequence: input.sequence } : {}),
          doneAt: stage.isDone ? (task.doneAt ?? new Date()) : null,
          updatedAt: sql`now()`,
        })
        .where(eq(T.id, id))
        .returning();
      if (task.stageId !== stage.id)
        await this.activity.log(tx, {
          resModel: "project_task",
          resId: id,
          action: "comment",
          message: `Tahap → ${stage.name}`,
        });
      return row;
    });
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.write")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      await this.find(tx, id);
      const [used] = await tx
        .select({ id: TS.id })
        .from(TS)
        .where(and(eq(TS.taskId, id), sql`${TS.state} in ('submitted', 'approved')`))
        .limit(1);
      if (used) throw new BadRequestException("Tugas sudah punya timesheet yang diajukan/disetujui");
      await tx.delete(T).where(eq(T.id, id));
    });
  }

  private plain(t: typeof T.$inferSelect) {
    return {
      parentId: t.parentId,
      stageId: t.stageId,
      name: t.name,
      assigneeId: t.assigneeId,
      priority: t.priority,
      dateDeadline: t.dateDeadline,
      estimateHours: t.estimateHours,
      description: t.description,
    };
  }

  private async doneAt(tx: Db, stageId: string | null, current: Date | null) {
    if (!stageId) return null;
    const stage = (await this.projects.stages(tx)).find((s) => s.id === stageId);
    return stage?.isDone ? (current ?? new Date()) : null;
  }

  private async values(
    tx: Db,
    project: Project,
    input: ReturnType<typeof projectTaskSchema.parse>,
    id?: string,
  ) {
    if (
      input.stageId &&
      !(await this.projects.stages(tx, project.companyId)).some((s) => s.id === input.stageId)
    )
      throw fieldError("stageId", "Tahap tidak ditemukan");
    if (input.parentId) {
      if (input.parentId === id) throw fieldError("parentId", "Tugas induk tidak boleh dirinya sendiri");
      const [parent] = await tx
        .select({ id: T.id })
        .from(T)
        .where(and(eq(T.id, input.parentId), eq(T.projectId, project.id)));
      if (!parent) throw fieldError("parentId", "Tugas induk bukan milik proyek ini");
    }
    if (input.assigneeId) {
      const [e] = await tx
        .select({ id: E.id })
        .from(E)
        .where(and(eq(E.id, input.assigneeId), eq(E.companyId, project.companyId)));
      if (!e) throw fieldError("assigneeId", "Karyawan tidak ditemukan di perusahaan ini");
    }
    return {
      parentId: input.parentId ?? null,
      stageId: input.stageId ?? null,
      name: input.name,
      assigneeId: input.assigneeId ?? null,
      priority: input.priority,
      dateDeadline: input.dateDeadline ?? null,
      estimateHours: input.estimateHours ?? null,
      description: input.description ?? null,
    };
  }

  private async find(tx: Db, id: string) {
    const [row] = await tx
      .select({ task: T })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(and(eq(T.id, id), eq(P.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Tugas tidak ditemukan");
    return row.task;
  }
}

/** Timesheet semua karyawan (manajer/HR) + persetujuan. */
@Controller("timesheets")
class TimesheetsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
  ) {}

  @Get()
  @RequirePermission("project.read")
  list(
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("projectId") projectId?: string,
    @Query("employeeId") employeeId?: string,
    @Query("state") state?: string,
  ) {
    const uuid = /^[0-9a-f-]{36}$/i;
    return this.tenantDb.run((tx) =>
      timesheetRows(
        tx,
        and(
          eq(TS.companyId, currentContext().companyId),
          from && ISO.test(from) ? gte(TS.date, from) : undefined,
          to && ISO.test(to) ? lte(TS.date, to) : undefined,
          projectId && uuid.test(projectId) ? eq(TS.projectId, projectId) : undefined,
          employeeId && uuid.test(employeeId) ? eq(TS.employeeId, employeeId) : undefined,
          state && state !== "all" ? eq(TS.state, state as "draft") : undefined,
        ),
      ),
    );
  }

  /** Timesheet diajukan yang menunggu keputusan saya (manajer proyek, atau semua untuk project.manage). */
  @Get("to-approve")
  @RequirePermission("project.read")
  toApprove() {
    return this.tenantDb.run((tx) => {
      const ctx = currentContext();
      return timesheetRows(
        tx,
        and(
          eq(TS.companyId, ctx.companyId),
          eq(TS.state, "submitted"),
          hasPermission(ctx.permissions, "project.manage") ? undefined : eq(P.managerId, ctx.userId),
        ),
      );
    });
  }

  @Post("approve")
  @HttpCode(200)
  @RequirePermission("project.read")
  approve(@Body() body: unknown) {
    const input = parse(timesheetIdsSchema, body);
    return this.tenantDb.run((tx) => this.projects.decide(tx, input.ids, "approved"));
  }

  @Post("reject")
  @HttpCode(200)
  @RequirePermission("project.read")
  reject(@Body() body: unknown) {
    const input = parse(timesheetIdsSchema, body);
    return this.tenantDb.run((tx) => this.projects.decide(tx, input.ids, "rejected", input.reason));
  }
}

function timesheetRows(tx: Db, where: ReturnType<typeof and>) {
  return tx
    .select({
      ts: TS,
      employeeName: E.name,
      projectCode: P.code,
      projectName: P.name,
      taskName: T.name,
    })
    .from(TS)
    .innerJoin(E, eq(E.id, TS.employeeId))
    .innerJoin(P, eq(P.id, TS.projectId))
    .leftJoin(T, eq(T.id, TS.taskId))
    .where(where)
    .orderBy(desc(TS.date), asc(E.name))
    .limit(2000)
    .then((rows) =>
      rows.map((r) => ({
        ...r.ts,
        employeeName: r.employeeName,
        projectCode: r.projectCode,
        projectName: r.projectName,
        taskName: r.taskName,
      })),
    );
}

/** Timesheet saya (portal karyawan): proyek yang bisa diisi, isi per hari / satu minggu, ajukan. */
@Controller("me")
class MyTimesheetsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
  ) {}

  /** Proyek berjalan tempat saya menjadi anggota, beserta tugasnya. */
  @Get("timesheet-projects")
  myProjects() {
    return this.tenantDb.run(async (tx) => {
      const me = await this.projects.myEmployee(tx);
      if (!me) return [];
      const rows = await tx
        .select({ id: P.id, code: P.code, name: P.name, billingType: P.billingType })
        .from(PM)
        .innerJoin(P, eq(P.id, PM.projectId))
        .where(and(eq(PM.employeeId, me.id), eq(P.state, "active")))
        .orderBy(asc(P.code));
      const tasks = rows.length
        ? await tx
            .select({ id: T.id, projectId: T.projectId, name: T.name, assigneeId: T.assigneeId })
            .from(T)
            .where(
              inArray(
                T.projectId,
                rows.map((r) => r.id),
              ),
            )
            .orderBy(asc(T.sequence))
        : [];
      return rows.map((r) => ({ ...r, tasks: tasks.filter((t) => t.projectId === r.id) }));
    });
  }

  @Get("timesheets")
  mine(@Query("from") from?: string, @Query("to") to?: string) {
    return this.tenantDb.run(async (tx) => {
      const me = await this.employee(tx);
      const start = from && ISO.test(from) ? from : addDays(new Date().toISOString().slice(0, 10), -6);
      const end = to && ISO.test(to) ? to : addDays(start, 6);
      if (end < start || end > addDays(start, 62))
        throw new BadRequestException("Rentang tanggal maksimal 2 bulan");
      return timesheetRows(tx, and(eq(TS.employeeId, me.id), gte(TS.date, start), lte(TS.date, end)));
    });
  }

  @Post("timesheets")
  createOne(@Body() body: unknown) {
    const input = parse(timesheetSchema, body);
    return this.tenantDb.run(async (tx) => {
      const me = await this.employee(tx);
      await this.projects.assertTimesheet(tx, me.id, input);
      const day = (await this.projects.dayTotals(tx, me.id, [input.date])).get(input.date) ?? 0;
      if (day + input.hours > 24) throw fieldError("hours", "Total jam pada tanggal ini melebihi 24 jam");
      const [row] = await tx
        .insert(TS)
        .values({
          companyId: me.companyId,
          employeeId: me.id,
          projectId: input.projectId,
          taskId: input.taskId ?? null,
          date: input.date,
          hours: input.hours.toFixed(2),
          description: input.description ?? null,
          billable: input.billable,
          createdBy: currentContext().userId,
        })
        .returning();
      return row;
    });
  }

  /**
   * Isi satu minggu: per baris proyek/tugas × tanggal. Sel diisi → draf diperbarui/dibuat; sel 0 → draf dihapus. Baris
   * yang sudah diajukan/disetujui tidak diubah (ditolak bila nilainya berbeda).
   */
  @Put("timesheets/week")
  week(@Body() body: unknown) {
    const input = parse(timesheetWeekSchema, body);
    return this.tenantDb.run(async (tx) => {
      const me = await this.employee(tx);
      const end = addDays(input.weekStart, 6);
      const existing = await tx
        .select()
        .from(TS)
        .where(and(eq(TS.employeeId, me.id), gte(TS.date, input.weekStart), lte(TS.date, end)));
      const key = (projectId: string, taskId: string | null | undefined, date: string) =>
        `${projectId}|${taskId ?? ""}|${date}`;
      const byKey = new Map<string, (typeof existing)[number][]>();
      for (const e of existing) {
        const k = key(e.projectId, e.taskId, e.date);
        byKey.set(k, [...(byKey.get(k) ?? []), e]);
      }
      // Total jam per hari setelah perubahan (baris di luar input tetap dihitung).
      const touched = new Set<string>();
      const plan: {
        date: string;
        projectId: string;
        taskId: string | null;
        hours: number;
        description: string | null;
      }[] = [];
      for (const [i, row] of input.rows.entries()) {
        await this.projects.assertTimesheet(tx, me.id, row).catch((e: unknown) => {
          throw fieldError(`rows.${i}.projectId`, (e as Error).message);
        });
        for (const [date, hours] of Object.entries(row.hours)) {
          if (date < input.weekStart || date > end)
            throw fieldError(`rows.${i}.hours`, "Tanggal di luar minggu ini");
          const k = key(row.projectId, row.taskId, date);
          if (touched.has(k)) throw fieldError(`rows.${i}.projectId`, "Baris proyek/tugas ganda");
          touched.add(k);
          plan.push({
            date,
            projectId: row.projectId,
            taskId: row.taskId ?? null,
            hours,
            description: row.description ?? null,
          });
        }
      }
      const totals = new Map<string, number>();
      for (const e of existing) {
        if (e.state === "rejected") continue;
        const k = key(e.projectId, e.taskId, e.date);
        const editable = e.state === "draft";
        if (touched.has(k) && editable) continue;
        totals.set(e.date, (totals.get(e.date) ?? 0) + Number(e.hours));
      }
      for (const p of plan) {
        const locked = (byKey.get(key(p.projectId, p.taskId, p.date)) ?? []).filter(
          (e) => e.state === "submitted" || e.state === "approved",
        );
        if (locked.length) {
          const lockedHours = locked.reduce((s, e) => s + Number(e.hours), 0);
          const draftHours = p.hours - lockedHours;
          if (draftHours < 0)
            throw fieldError(
              "rows",
              `Jam ${p.date} sudah diajukan/disetujui (${lockedHours} jam) dan tidak bisa dikurangi`,
            );
          p.hours = draftHours;
        }
        totals.set(p.date, (totals.get(p.date) ?? 0) + p.hours);
      }
      for (const [date, total] of totals)
        if (total > 24) throw fieldError("rows", `Total jam ${date} melebihi 24 jam`);
      for (const p of plan) {
        const editable = (byKey.get(key(p.projectId, p.taskId, p.date)) ?? []).filter(
          (e) => e.state === "draft" || e.state === "rejected",
        );
        if (p.hours <= 0) {
          if (editable.length)
            await tx.delete(TS).where(
              inArray(
                TS.id,
                editable.map((e) => e.id),
              ),
            );
          continue;
        }
        const [first, ...rest] = editable;
        if (rest.length)
          await tx.delete(TS).where(
            inArray(
              TS.id,
              rest.map((e) => e.id),
            ),
          );
        if (first)
          await tx
            .update(TS)
            .set({
              hours: p.hours.toFixed(2),
              description: p.description,
              state: "draft",
              rejectReason: null,
              updatedAt: sql`now()`,
            })
            .where(eq(TS.id, first.id));
        else
          await tx.insert(TS).values({
            companyId: me.companyId,
            employeeId: me.id,
            projectId: p.projectId,
            taskId: p.taskId,
            date: p.date,
            hours: p.hours.toFixed(2),
            description: p.description,
            createdBy: currentContext().userId,
          });
      }
      return timesheetRows(
        tx,
        and(eq(TS.employeeId, me.id), gte(TS.date, input.weekStart), lte(TS.date, end)),
      );
    });
  }

  @Delete("timesheets/:id")
  @HttpCode(204)
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      const me = await this.employee(tx);
      const [row] = await tx
        .select()
        .from(TS)
        .where(and(eq(TS.id, id), eq(TS.employeeId, me.id)));
      if (!row) throw new NotFoundException("Timesheet tidak ditemukan");
      if (row.state !== "draft" && row.state !== "rejected")
        throw new BadRequestException("Timesheet yang diajukan/disetujui tidak bisa dihapus");
      await tx.delete(TS).where(eq(TS.id, id));
    });
  }

  /** Ajukan draf (dan yang ditolak) dalam rentang tanggal, atau id tertentu. */
  @Post("timesheets/submit")
  @HttpCode(200)
  submit(@Body() body: { from?: string; to?: string; ids?: string[] }) {
    return this.tenantDb.run(async (tx) => {
      const me = await this.employee(tx);
      const ids = Array.isArray(body?.ids) ? body.ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)) : null;
      const from = body?.from && ISO.test(body.from) ? body.from : null;
      const to = body?.to && ISO.test(body.to) ? body.to : null;
      if (!ids?.length && !(from && to))
        throw new BadRequestException("Pilih timesheet atau rentang tanggal");
      const rows = await tx
        .update(TS)
        .set({ state: "submitted", rejectReason: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(TS.employeeId, me.id),
            inArray(TS.state, ["draft", "rejected"]),
            ids?.length ? inArray(TS.id, ids) : and(gte(TS.date, from!), lte(TS.date, to!)),
          ),
        )
        .returning({ id: TS.id });
      return { count: rows.length };
    });
  }

  private async employee(tx: Db) {
    const me = await this.projects.myEmployee(tx);
    if (!me) throw new NotFoundException("Akun Anda belum terhubung dengan data karyawan di perusahaan ini");
    return me;
  }
}

@Module({
  imports: [AccountingModule],
  controllers: [
    StagesController,
    ProjectsController,
    TasksController,
    TimesheetsController,
    MyTimesheetsController,
    ProjectBillingController,
  ],
  providers: [ProjectService, ProjectBillingService, SequenceService, ActivityService],
  exports: [ProjectService],
})
export class ProjectModule {}
