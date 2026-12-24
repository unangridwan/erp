import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, schema, sql, type Db } from "@erp/db";
import {
  ACCESS_LEVEL,
  DEFAULT_PROJECT_STAGES,
  hasPermission,
  hourlyCost,
  projectProgress,
  type ProjectPlace,
  type projectSchema,
  type timesheetSchema,
} from "@erp/shared";
import type { z } from "zod";
import { assertDimensions, assertPartner, fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { currentContext } from "../common/request-context.js";
import { assertCompanyUser } from "../crm/checks.js";
import { assertProjectEditor, projectRole, spaceRole } from "./project-access.js";
import { SequenceService } from "../sequences/sequence.service.js";

const P = schema.projects;
const ST = schema.projectStages;
const PM = schema.projectMembers;
const SP = schema.projectSpaces;
const FO = schema.projectFolders;
const AC = schema.projectAccess;
const T = schema.projectTasks;
const TS = schema.timesheets;
const E = schema.employees;

/** Proyek; `accessRole` (0–3) & `restricted` diisi oleh `ProjectService.find`. */
export type Project = typeof P.$inferSelect & { accessRole?: number; restricted?: boolean };
type ProjectInput = z.infer<typeof projectSchema>;
type TimesheetInput = z.infer<typeof timesheetSchema>;

const n = (v: string | number | null | undefined) => (v == null ? 0 : Number(v));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Proyek, tahap, anggota, dan timesheet: validasi, akses, biaya per jam, ringkasan. */
@Injectable()
export class ProjectService {
  constructor(
    @Inject(SequenceService) private readonly sequences: SequenceService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  /** Proyek yang boleh dilihat pemanggil; tanpa akses = 404 (keberadaannya tidak dibocorkan). */
  async find(tx: Db, id: string): Promise<Project & { accessRole: number; restricted: boolean }> {
    const [row] = await tx
      .select({
        project: P,
        role: projectRole(P.id),
        restricted: sql<boolean>`${P.privacy} = 'private' or coalesce(${SP.privacy}, 'company') = 'private'`,
      })
      .from(P)
      .leftJoin(SP, eq(SP.id, P.spaceId))
      .where(and(eq(P.id, id), eq(P.companyId, currentContext().companyId)));
    if (!row || !row.role) throw new NotFoundException("Proyek tidak ditemukan");
    return { ...row.project, accessRole: row.role, restricted: row.restricted };
  }

  /** Ruang yang boleh dilihat pemanggil beserta perannya. */
  async findSpace(tx: Db, id: string, need: number = ACCESS_LEVEL.viewer) {
    const [row] = await tx
      .select({ space: SP, role: spaceRole(SP.id) })
      .from(SP)
      .where(and(eq(SP.id, id), eq(SP.companyId, currentContext().companyId)));
    if (!row || !row.role) throw new NotFoundException("Ruang tidak ditemukan");
    if (row.role < need)
      throw new ForbiddenException(
        need === ACCESS_LEVEL.owner
          ? "Hanya pemilik ruang yang bisa melakukan ini"
          : "Akses Anda di ruang ini hanya lihat & komentar",
      );
    return { ...row.space, accessRole: row.role };
  }

  /** Ruang bawaan perusahaan ("Umum"); dibuat saat pertama dibutuhkan. */
  async defaultSpace(tx: Db, companyId = currentContext().companyId) {
    const where = and(eq(SP.companyId, companyId), eq(SP.isDefault, true));
    const [row] = await tx.select().from(SP).where(where);
    if (row) return row;
    await tx
      .insert(SP)
      .values({ companyId, name: "Umum", icon: "📁", isDefault: true })
      .onConflictDoNothing();
    return (await tx.select().from(SP).where(where))[0]!;
  }

  /** Ruang & folder tujuan proyek (bawaan bila kosong); butuh hak ubah di ruang itu. */
  async place(tx: Db, input: ProjectPlace) {
    const spaceId = input.spaceId
      ? (await this.findSpace(tx, input.spaceId, ACCESS_LEVEL.editor)).id
      : (await this.defaultSpace(tx)).id;
    if (input.folderId) {
      const [folder] = await tx
        .select({ id: FO.id })
        .from(FO)
        .where(and(eq(FO.id, input.folderId), eq(FO.spaceId, spaceId)));
      if (!folder) throw fieldError("folderId", "Folder tidak ditemukan di ruang ini");
    }
    return { spaceId, folderId: input.folderId ?? null };
  }

  /** Pastikan pemanggil tidak kehilangan proyek yang baru dibuat/diubahnya: beri akses pemilik bila perlu. */
  async keepAccess(tx: Db, projectId: string) {
    const ctx = currentContext();
    if (!ctx.userId) return;
    const [row] = await tx
      .select({ role: projectRole(P.id) })
      .from(P)
      .where(eq(P.id, projectId));
    if ((row?.role ?? 0) >= ACCESS_LEVEL.owner) return;
    await tx
      .insert(AC)
      .values({ projectId, userId: ctx.userId, role: "owner" })
      .onConflictDoUpdate({ target: [AC.projectId, AC.userId], set: { role: "owner" } });
  }

  /**
   * Status tugas: milik proyek bila proyek punya daftar sendiri, selain itu status bawaan perusahaan (dibuat bila
   * belum ada).
   */
  async stages(tx: Db, companyId = currentContext().companyId, projectId?: string | null) {
    if (projectId) {
      const own = await tx
        .select()
        .from(ST)
        .where(eq(ST.projectId, projectId))
        .orderBy(asc(ST.sequence), asc(ST.name));
      if (own.length) return own;
    }
    const scope = and(eq(ST.companyId, companyId), isNull(ST.projectId));
    const rows = await tx.select().from(ST).where(scope).orderBy(asc(ST.sequence), asc(ST.name));
    if (rows.length) return rows;
    await tx.insert(ST).values(DEFAULT_PROJECT_STAGES.map((s) => ({ ...s, companyId })));
    return tx.select().from(ST).where(scope).orderBy(asc(ST.sequence), asc(ST.name));
  }

  /** Setelah mengubah proyek terbatas: jangan sampai pengelola mengunci dirinya sendiri di luar. */
  async keepAccessIf(tx: Db, projectId: string, before: number) {
    if (before >= ACCESS_LEVEL.owner) await this.keepAccess(tx, projectId);
  }

  /** Validasi rujukan proyek (pelanggan, manajer, produk, dimensi) di perusahaan aktif. */
  async validate(tx: Db, input: ProjectInput) {
    const companyId = currentContext().companyId;
    if (input.partnerId) await assertPartner(tx, companyId, input.partnerId);
    if (input.managerId) await assertCompanyUser(tx, input.managerId, "managerId");
    if (input.productId) {
      const [p] = await tx
        .select({ type: schema.products.productType })
        .from(schema.products)
        .where(eq(schema.products.id, input.productId));
      if (!p) throw fieldError("productId", "Produk tidak ditemukan");
      if (p.type !== "service") throw fieldError("productId", "Pilih produk jasa untuk penagihan proyek");
    }
    await assertDimensions(tx, companyId, [
      {
        branchId: input.branchId,
        businessUnitId: input.businessUnitId,
        profitCenterId: input.profitCenterId,
      },
    ]);
  }

  values(input: ProjectInput) {
    return {
      name: input.name,
      partnerId: input.partnerId ?? null,
      managerId: input.managerId ?? null,
      dateStart: input.dateStart ?? null,
      dateEnd: input.dateEnd ?? null,
      state: input.state,
      budgetHours: input.budgetHours ?? null,
      budgetCost: input.budgetCost ?? null,
      billingType: input.billingType,
      billRate: input.billRate ?? null,
      fixedPrice: input.fixedPrice ?? null,
      productId: input.productId ?? null,
      branchId: input.branchId ?? null,
      businessUnitId: input.businessUnitId ?? null,
      profitCenterId: input.profitCenterId ?? null,
      description: input.description ?? null,
    };
  }

  async create(tx: Db, input: ProjectInput, place: ProjectPlace = {}) {
    const ctx = currentContext();
    await this.validate(tx, input);
    const location = await this.place(tx, place);
    const code =
      input.code?.trim() || (await this.sequences.next(tx, "project", ctx.companyId, new Date(), "PRJ"));
    const [dup] = await tx
      .select({ id: P.id })
      .from(P)
      .where(and(eq(P.companyId, ctx.companyId), eq(P.code, code)));
    if (dup) throw fieldError("code", "Kode proyek sudah dipakai");
    const [row] = await tx
      .insert(P)
      .values({
        ...this.values(input),
        ...location,
        privacy: place.privacy ?? "space",
        code,
        companyId: ctx.companyId,
        managerId: input.managerId ?? ctx.userId,
        createdBy: ctx.userId,
      })
      .returning();
    await this.stages(tx, ctx.companyId);
    if (place.privacy === "private") await this.keepAccess(tx, row!.id);
    await this.activity.log(tx, { resModel: "project", resId: row!.id, action: "create" });
    return row!;
  }

  /** Pengelola proyek: manajernya, pemilik (proyek/ruang), atau pemegang project.manage. */
  canManage(project: Project) {
    const ctx = currentContext();
    if (project.accessRole !== undefined) return project.accessRole >= ACCESS_LEVEL.owner;
    return project.managerId === ctx.userId || hasPermission(ctx.permissions, "project.manage");
  }

  /** Boleh mengubah isi proyek: pengelola, atau pemegang project.write yang perannya minimal editor. */
  canEdit(project: Project) {
    return (
      this.canManage(project) ||
      ((project.accessRole ?? ACCESS_LEVEL.editor) >= ACCESS_LEVEL.editor &&
        hasPermission(currentContext().permissions, "project.write"))
    );
  }

  assertEdit(project: Project) {
    if (this.canEdit(project)) return;
    if (project.accessRole !== undefined) assertProjectEditor(project.accessRole);
    throw new ForbiddenException("Tidak berhak mengubah proyek ini");
  }

  /** Karyawan milik user di perusahaan aktif (null bila tidak terhubung). */
  async myEmployee(tx: Db) {
    const ctx = currentContext();
    const [row] = await tx
      .select()
      .from(E)
      .where(and(eq(E.userId, ctx.userId), eq(E.companyId, ctx.companyId)));
    return row ?? null;
  }

  async member(tx: Db, projectId: string, employeeId: string) {
    const [row] = await tx
      .select()
      .from(PM)
      .where(and(eq(PM.projectId, projectId), eq(PM.employeeId, employeeId)));
    return row ?? null;
  }

  /** Validasi satu baris timesheet milik karyawan: anggota proyek berjalan, tugas milik proyek. */
  async assertTimesheet(tx: Db, employeeId: string, input: Pick<TimesheetInput, "projectId" | "taskId">) {
    const project = await this.find(tx, input.projectId);
    if (project.state !== "active") throw fieldError("projectId", "Proyek tidak sedang berjalan");
    if (!(await this.member(tx, project.id, employeeId)))
      throw fieldError("projectId", "Anda bukan anggota proyek ini");
    if (input.taskId) {
      const [task] = await tx
        .select({ id: T.id })
        .from(T)
        .where(and(eq(T.id, input.taskId), eq(T.projectId, project.id)));
      if (!task) throw fieldError("taskId", "Tugas bukan milik proyek ini");
    }
    return project;
  }

  /** Total jam per tanggal karyawan (tanpa yang ditolak), kecuali baris tertentu. */
  async dayTotals(tx: Db, employeeId: string, dates: string[], exceptIds: string[] = []) {
    if (!dates.length) return new Map<string, number>();
    const rows = await tx
      .select({ date: TS.date, hours: sql<string>`sum(${TS.hours})` })
      .from(TS)
      .where(
        and(
          eq(TS.employeeId, employeeId),
          inArray(TS.date, dates),
          ne(TS.state, "rejected"),
          exceptIds.length
            ? sql`${TS.id} not in (${sql.join(
                exceptIds.map((id) => sql`${id}`),
                sql`, `,
              )})`
            : undefined,
        ),
      )
      .groupBy(TS.date);
    return new Map(rows.map((r) => [r.date, n(r.hours)]));
  }

  /** Biaya per jam saat disetujui: tarif anggota, atau upah kontrak berjalan pada tanggal itu (÷173 / ÷7). */
  async costRate(tx: Db, projectId: string, employeeId: string, date: string) {
    const member = await this.member(tx, projectId, employeeId);
    if (member?.costRate != null) return n(member.costRate);
    const [contract] = await tx
      .select({ wage: schema.contracts.wage, wageType: schema.contracts.wageType })
      .from(schema.contracts)
      .where(
        and(
          eq(schema.contracts.employeeId, employeeId),
          inArray(schema.contracts.state, ["running", "closed"]),
          lte(schema.contracts.dateStart, date),
          or(sql`${schema.contracts.dateEnd} is null`, gte(schema.contracts.dateEnd, date)),
        ),
      )
      .orderBy(desc(schema.contracts.dateStart))
      .limit(1);
    return hourlyCost(contract?.wage, contract?.wageType) ?? 0;
  }

  /** Setujui/tolak timesheet yang diajukan; hanya pengelola proyek, bukan milik sendiri. */
  async decide(tx: Db, ids: string[], decision: "approved" | "rejected", reason?: string | null) {
    const ctx = currentContext();
    const rows = await tx
      .select({ ts: TS, project: P, accessRole: projectRole(P.id) })
      .from(TS)
      .innerJoin(P, eq(P.id, TS.projectId))
      .where(and(inArray(TS.id, ids), eq(TS.companyId, ctx.companyId)));
    if (rows.length !== new Set(ids).size) throw new NotFoundException("Timesheet tidak ditemukan");
    const me = await this.myEmployee(tx);
    for (const { ts, project, accessRole } of rows) {
      if (ts.state !== "submitted")
        throw new BadRequestException("Hanya timesheet yang diajukan yang bisa diputuskan");
      if (!this.canManage({ ...project, accessRole }))
        throw new ForbiddenException("Hanya manajer proyek yang bisa menyetujui timesheet proyek ini");
      if (me && ts.employeeId === me.id)
        throw new ForbiddenException("Tidak bisa menyetujui timesheet sendiri");
    }
    for (const { ts, project } of rows) {
      if (decision === "rejected") {
        await tx
          .update(TS)
          .set({
            state: "rejected",
            rejectReason: reason ?? null,
            approvedBy: ctx.userId,
            approvedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(TS.id, ts.id));
        continue;
      }
      const rate = await this.costRate(tx, project.id, ts.employeeId, ts.date);
      const member = await this.member(tx, project.id, ts.employeeId);
      await tx
        .update(TS)
        .set({
          state: "approved",
          costRate: rate.toFixed(2),
          costAmount: round2(n(ts.hours) * rate).toFixed(2),
          billRate: ts.billable ? (member?.billRate ?? project.billRate ?? null) : null,
          rejectReason: null,
          approvedBy: ctx.userId,
          approvedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(TS.id, ts.id));
    }
    return { count: rows.length };
  }

  /** Ringkasan proyek: jam per status, biaya, progres tugas, per anggota & per tugas. */
  async summary(tx: Db, project: Project) {
    const byState = await tx
      .select({
        state: TS.state,
        hours: sql<string>`coalesce(sum(${TS.hours}), 0)`,
        cost: sql<string>`coalesce(sum(${TS.costAmount}), 0)`,
      })
      .from(TS)
      .where(eq(TS.projectId, project.id))
      .groupBy(TS.state);
    const hours = Object.fromEntries(byState.map((r) => [r.state, n(r.hours)])) as Record<string, number>;
    const approvedCost = n(byState.find((r) => r.state === "approved")?.cost);
    const [billed] = await tx
      .select({ hours: sql<string>`coalesce(sum(${TS.hours}), 0)` })
      .from(TS)
      .where(
        and(
          eq(TS.projectId, project.id),
          sql`${TS.invoiceMoveId} is not null and exists (select 1 from ${schema.accountMoves} m where m.id = ${TS.invoiceMoveId}) and not exists (select 1 from ${schema.accountMoves} r where r.reversed_entry_id = ${TS.invoiceMoveId})`,
        ),
      );
    const stages = await this.stages(tx, project.companyId, project.id);
    const doneStages = new Set(stages.filter((s) => s.isDone).map((s) => s.id));
    const tasks = await tx
      .select({
        id: T.id,
        name: T.name,
        stageId: T.stageId,
        estimate: T.estimateHours,
        deadline: T.dateDeadline,
      })
      .from(T)
      .where(eq(T.projectId, project.id));
    const tasksDone = tasks.filter((t) => t.stageId && doneStages.has(t.stageId)).length;
    const perMember = await tx
      .select({
        employeeId: TS.employeeId,
        name: E.name,
        hours: sql<string>`coalesce(sum(${TS.hours}) filter (where ${TS.state} <> 'rejected'), 0)`,
        approved: sql<string>`coalesce(sum(${TS.hours}) filter (where ${TS.state} = 'approved'), 0)`,
        cost: sql<string>`coalesce(sum(${TS.costAmount}), 0)`,
      })
      .from(TS)
      .innerJoin(E, eq(E.id, TS.employeeId))
      .where(eq(TS.projectId, project.id))
      .groupBy(TS.employeeId, E.name)
      .orderBy(asc(E.name));
    const perTask = await tx
      .select({
        taskId: TS.taskId,
        hours: sql<string>`coalesce(sum(${TS.hours}) filter (where ${TS.state} <> 'rejected'), 0)`,
      })
      .from(TS)
      .where(eq(TS.projectId, project.id))
      .groupBy(TS.taskId);
    const taskHours = new Map(perTask.map((r) => [r.taskId, n(r.hours)]));
    const logged = (hours.draft ?? 0) + (hours.submitted ?? 0) + (hours.approved ?? 0);
    const today = new Date().toISOString().slice(0, 10);
    return {
      hours: {
        draft: hours.draft ?? 0,
        submitted: hours.submitted ?? 0,
        approved: hours.approved ?? 0,
        rejected: hours.rejected ?? 0,
        billed: n(billed?.hours),
        total: logged,
      },
      cost: round2(approvedCost),
      budgetHours: project.budgetHours == null ? null : n(project.budgetHours),
      budgetCost: project.budgetCost == null ? null : n(project.budgetCost),
      tasks: {
        total: tasks.length,
        done: tasksDone,
        overdue: tasks.filter(
          (t) => t.deadline && t.deadline < today && !(t.stageId && doneStages.has(t.stageId)),
        ).length,
      },
      progress: projectProgress({
        hours: logged,
        budgetHours: project.budgetHours == null ? null : n(project.budgetHours),
        cost: approvedCost,
        budgetCost: project.budgetCost == null ? null : n(project.budgetCost),
        tasks: tasks.length,
        tasksDone,
      }),
      members: perMember.map((m) => ({ ...m, hours: n(m.hours), approved: n(m.approved), cost: n(m.cost) })),
      tasksHours: [
        ...tasks.map((t) => ({
          taskId: t.id,
          name: t.name,
          estimate: t.estimate == null ? null : n(t.estimate),
          hours: taskHours.get(t.id) ?? 0,
        })),
        ...(taskHours.get(null)
          ? [{ taskId: null, name: "(tanpa tugas)", estimate: null, hours: taskHours.get(null)! }]
          : []),
      ],
    };
  }
}
