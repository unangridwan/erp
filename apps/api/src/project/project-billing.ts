import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { and, asc, eq, inArray, schema, sql, type Db, type SQL } from "@erp/db";
import { businessToday, hasPermission, projectInvoiceSchema, projectMilestoneSchema } from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { MoveService } from "../accounting/move.service.js";
import { ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { canSeeProject } from "./project-access.js";
import { ProjectService, type Project } from "./project.service.js";

const P = schema.projects;
const TS = schema.timesheets;
const MS = schema.projectMilestones;
const E = schema.employees;
const AML = schema.accountMoveLines;
const AM = schema.accountMoves;
const AC = schema.accounts;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const n = (v: string | number | null | undefined) => (v == null ? 0 : Number(v));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Faktur penagih masih berlaku: dokumennya ada dan belum dibalik. */
const billedBy = (moveId: SQL | typeof TS.invoiceMoveId | typeof MS.invoiceMoveId) =>
  sql`(${moveId} is not null and exists (select 1 from ${AM} m where m.id = ${moveId})
    and not exists (select 1 from ${AM} r where r.reversed_entry_id = ${moveId}))`;

export interface BillableLine {
  kind: "time" | "milestone" | "fixed";
  name: string;
  quantity: number;
  priceUnit: number;
  amount: number;
  employeeId?: string;
  timesheetIds?: string[];
  milestoneId?: string;
}

/** Penagihan proyek (per jam, milestone, nilai tetap) & profitabilitas. */
@Injectable()
export class ProjectBillingService {
  constructor(
    @Inject(MoveService) private readonly moves: MoveService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  /** Baris yang siap ditagih (pratinjau): timesheet T&M, milestone tercapai, atau sisa nilai kontrak. */
  async billable(tx: Db, project: Project, opts: { to?: string; milestoneIds?: string[]; percent?: number }) {
    const lines: BillableLine[] = [];
    if (project.billingType === "time_material") {
      const to = opts.to ?? businessToday();
      const rows = await tx
        .select({
          id: TS.id,
          employeeId: TS.employeeId,
          name: E.name,
          hours: TS.hours,
          rate: sql<string>`coalesce(${TS.billRate}, ${P.billRate}, 0)`,
        })
        .from(TS)
        .innerJoin(E, eq(E.id, TS.employeeId))
        .innerJoin(P, eq(P.id, TS.projectId))
        .where(
          and(
            eq(TS.projectId, project.id),
            eq(TS.state, "approved"),
            eq(TS.billable, true),
            sql`${TS.date} <= ${to}`,
            sql`not ${billedBy(TS.invoiceMoveId)}`,
          ),
        )
        .orderBy(asc(E.name));
      const groups = new Map<string, BillableLine>();
      for (const r of rows) {
        const rate = n(r.rate);
        const key = `${r.employeeId}|${rate}`;
        const g = groups.get(key) ?? {
          kind: "time" as const,
          name: `Jasa ${r.name} — ${project.name}`,
          quantity: 0,
          priceUnit: rate,
          amount: 0,
          employeeId: r.employeeId,
          timesheetIds: [],
        };
        g.quantity = round2(g.quantity + n(r.hours));
        g.amount = round2(g.quantity * rate);
        g.timesheetIds!.push(r.id);
        groups.set(key, g);
      }
      lines.push(...groups.values());
    }
    if (project.billingType === "milestone") {
      const rows = await tx
        .select()
        .from(MS)
        .where(
          and(
            eq(MS.projectId, project.id),
            sql`${MS.reachedAt} is not null`,
            sql`not ${billedBy(MS.invoiceMoveId)}`,
            opts.milestoneIds?.length ? inArray(MS.id, opts.milestoneIds) : undefined,
          ),
        )
        .orderBy(asc(MS.sequence), asc(MS.createdAt));
      for (const m of rows)
        lines.push({
          kind: "milestone",
          name: `${project.name} — ${m.name}`,
          quantity: 1,
          priceUnit: n(m.amount),
          amount: n(m.amount),
          milestoneId: m.id,
        });
    }
    if (project.billingType === "fixed") {
      const remaining = round2(n(project.fixedPrice) - (await this.invoiced(tx, project.id)));
      const pct = opts.percent ?? 100;
      const amount = round2(Math.min(remaining, (n(project.fixedPrice) * pct) / 100));
      if (amount > 0)
        lines.push({
          kind: "fixed",
          name: `${project.name}${pct < 100 ? ` — termin ${pct}%` : ""}`,
          quantity: 1,
          priceUnit: amount,
          amount,
        });
    }
    return { lines, total: round2(lines.reduce((s, l) => s + l.amount, 0)) };
  }

  /** Nilai sudah ditagih ke pelanggan (faktur & nota kredit ber-proyek, draf maupun terposting, tidak dibalik). */
  async invoiced(tx: Db, projectId: string) {
    const [row] = await tx
      .select({
        amount: sql<string>`coalesce(sum(case when ${AM.moveType} = 'out_refund' then -1 else 1 end * (${AML.priceUnit} * ${AML.quantity} * (1 - ${AML.discount} / 100))), 0)`,
      })
      .from(AML)
      .innerJoin(AM, eq(AM.id, AML.moveId))
      .where(
        and(
          eq(AML.projectId, projectId),
          eq(AML.displayType, "product"),
          inArray(AM.moveType, ["out_invoice", "out_refund"]),
          sql`not exists (select 1 from ${AM} r where r.reversed_entry_id = ${AM.id})`,
          sql`${AM.reversedEntryId} is null`,
        ),
      );
    return round2(n(row?.amount));
  }

  /** Buat draf faktur pelanggan dari baris yang siap ditagih; tandai timesheet/milestone dengan fakturnya. */
  async invoice(
    tx: Db,
    project: Project,
    input: { to?: string | null; milestoneIds?: string[]; percent?: number | null; date?: string | null },
  ) {
    if (project.billingType === "none")
      throw new BadRequestException("Proyek ini tidak ditagih ke pelanggan");
    if (!project.partnerId) throw fieldError("partnerId", "Proyek yang ditagih wajib punya pelanggan");
    if (!project.productId)
      throw fieldError("productId", "Isi produk jasa di data proyek untuk membuat faktur");
    const { lines } = await this.billable(tx, project, {
      to: input.to ?? undefined,
      milestoneIds: input.milestoneIds,
      percent: input.percent ?? undefined,
    });
    if (!lines.length) throw new BadRequestException("Tidak ada yang bisa ditagih untuk proyek ini");
    const moveId = await this.moves.createInvoice(
      tx,
      {
        moveType: "out_invoice",
        partnerId: project.partnerId,
        date: input.date ?? businessToday(),
        ref: project.code,
        lines: lines.map((l) => ({
          productId: project.productId,
          name: l.kind === "time" ? `${l.name} (${l.quantity} jam)` : l.name,
          quantity: String(l.quantity),
          priceUnit: l.priceUnit.toFixed(2),
          discount: "0",
          taxIds: [],
          branchId: project.branchId,
          businessUnitId: project.businessUnitId,
          profitCenterId: project.profitCenterId,
          projectId: project.id,
        })),
      },
      project.companyId,
      { invoiceOrigin: project.code },
    );
    const timesheetIds = lines.flatMap((l) => l.timesheetIds ?? []);
    if (timesheetIds.length)
      await tx
        .update(TS)
        .set({ invoiceMoveId: moveId, updatedAt: sql`now()` })
        .where(inArray(TS.id, timesheetIds));
    const milestoneIds = lines.map((l) => l.milestoneId).filter((x): x is string => !!x);
    if (milestoneIds.length)
      await tx
        .update(MS)
        .set({ invoiceMoveId: moveId, updatedAt: sql`now()` })
        .where(inArray(MS.id, milestoneIds));
    await this.activity.log(tx, {
      resModel: "project",
      resId: project.id,
      action: "comment",
      message: `Draf faktur dibuat (${lines.length} baris, ${round2(lines.reduce((s, l) => s + l.amount, 0))})`,
    });
    return { moveId, lines };
  }

  /**
   * Profitabilitas: pendapatan & biaya langsung dari baris jurnal terposting ber-proyek, biaya tenaga kerja dari
   * timesheet disetujui (biaya manajemen; gaji sendiri sudah dijurnal lewat payroll), WIP = jam belum ditagih × tarif.
   */
  async profitability(tx: Db, projectIds: string[], from?: string, to?: string) {
    if (!projectIds.length) return new Map<string, ReturnType<typeof emptyProfit>>();
    const period = and(
      from ? sql`${AM.date} >= ${from}` : undefined,
      to ? sql`${AM.date} <= ${to}` : undefined,
    );
    const gl = await tx
      .select({
        projectId: AML.projectId,
        revenue: sql<string>`coalesce(sum(${AML.credit} - ${AML.debit}) filter (where ${AC.accountType} in ('income', 'income_other')), 0)`,
        direct: sql<string>`coalesce(sum(${AML.debit} - ${AML.credit}) filter (where ${AC.accountType} in ('expense', 'expense_direct_cost', 'expense_depreciation', 'expense_other')), 0)`,
      })
      .from(AML)
      .innerJoin(AM, eq(AM.id, AML.moveId))
      .innerJoin(AC, eq(AC.id, AML.accountId))
      .where(and(inArray(AML.projectId, projectIds), eq(AM.state, "posted"), period))
      .groupBy(AML.projectId);
    const tsPeriod = and(
      from ? sql`${TS.date} >= ${from}` : undefined,
      to ? sql`${TS.date} <= ${to}` : undefined,
    );
    const labor = await tx
      .select({
        projectId: TS.projectId,
        cost: sql<string>`coalesce(sum(${TS.costAmount}), 0)`,
        hours: sql<string>`coalesce(sum(${TS.hours}), 0)`,
        billedHours: sql<string>`coalesce(sum(${TS.hours}) filter (where ${billedBy(TS.invoiceMoveId)}), 0)`,
        wip: sql<string>`coalesce(sum(${TS.hours} * coalesce(${TS.billRate}, 0)) filter (where ${TS.billable} and not ${billedBy(TS.invoiceMoveId)}), 0)`,
      })
      .from(TS)
      .where(and(inArray(TS.projectId, projectIds), eq(TS.state, "approved"), tsPeriod))
      .groupBy(TS.projectId);
    const out = new Map<string, ReturnType<typeof emptyProfit>>();
    for (const id of projectIds) out.set(id, emptyProfit());
    for (const g of gl) {
      const p = out.get(g.projectId!)!;
      p.revenue = round2(n(g.revenue));
      p.directCost = round2(n(g.direct));
    }
    for (const l of labor) {
      const p = out.get(l.projectId)!;
      p.laborCost = round2(n(l.cost));
      p.approvedHours = round2(n(l.hours));
      p.billedHours = round2(n(l.billedHours));
      p.wip = round2(n(l.wip));
    }
    for (const p of out.values()) {
      p.totalCost = round2(p.laborCost + p.directCost);
      p.margin = round2(p.revenue - p.totalCost);
      p.marginPct = p.revenue ? Math.round((p.margin / p.revenue) * 1000) / 10 : null;
    }
    return out;
  }
}

const emptyProfit = () => ({
  revenue: 0,
  directCost: 0,
  laborCost: 0,
  totalCost: 0,
  margin: 0,
  marginPct: null as number | null,
  approvedHours: 0,
  billedHours: 0,
  wip: 0,
});

/** Milestone, penagihan, dan profitabilitas proyek. */
@Controller()
export class ProjectBillingController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ProjectBillingService) private readonly billing: ProjectBillingService,
  ) {}

  @Get("projects/:id/milestones")
  @RequirePermission("project.read")
  milestones(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      await this.projects.find(tx, id);
      return tx
        .select({ m: MS, billed: billedBy(MS.invoiceMoveId), moveName: AM.name })
        .from(MS)
        .leftJoin(AM, eq(AM.id, MS.invoiceMoveId))
        .where(eq(MS.projectId, id))
        .orderBy(asc(MS.sequence), asc(MS.createdAt))
        .then((rows) =>
          rows.map((r) => ({ ...r.m, billed: !!r.billed, invoiceName: r.billed ? r.moveName : null })),
        );
    });
  }

  @Post("projects/:id/milestones")
  @RequirePermission("project.write")
  createMilestone(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectMilestoneSchema, body);
    return this.tenantDb.run(async (tx) => {
      this.projects.assertEdit(await this.projects.find(tx, id));
      const [row] = await tx
        .insert(MS)
        .values({
          projectId: id,
          name: input.name,
          amount: input.amount,
          dateDeadline: input.dateDeadline ?? null,
          sequence: input.sequence,
        })
        .returning();
      return row;
    });
  }

  @Patch("project-milestones/:id")
  @RequirePermission("project.write")
  updateMilestone(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.tenantDb.run(async (tx) => {
      const m = await this.findMilestone(tx, id);
      if (await this.isBilled(tx, m)) throw new BadRequestException("Milestone sudah ditagih");
      const input = parse(projectMilestoneSchema, {
        name: m.name,
        amount: m.amount,
        dateDeadline: m.dateDeadline,
        sequence: m.sequence,
        ...(body as object),
      });
      const [row] = await tx
        .update(MS)
        .set({
          name: input.name,
          amount: input.amount,
          dateDeadline: input.dateDeadline ?? null,
          sequence: input.sequence,
          updatedAt: sql`now()`,
        })
        .where(eq(MS.id, id))
        .returning();
      return row;
    });
  }

  /** Tandai tercapai (atau batalkan tanda tercapai bila belum ditagih). */
  @Post("project-milestones/:id/reach")
  @HttpCode(200)
  @RequirePermission("project.write")
  reach(@Param("id", ParseUUIDPipe) id: string, @Body() body: { date?: string | null; undo?: boolean }) {
    return this.tenantDb.run(async (tx) => {
      const m = await this.findMilestone(tx, id);
      if (await this.isBilled(tx, m)) throw new BadRequestException("Milestone sudah ditagih");
      const date = body?.undo ? null : body?.date && ISO.test(body.date) ? body.date : businessToday();
      const [row] = await tx
        .update(MS)
        .set({ reachedAt: date, updatedAt: sql`now()` })
        .where(eq(MS.id, id))
        .returning();
      return row;
    });
  }

  @Delete("project-milestones/:id")
  @HttpCode(204)
  @RequirePermission("project.write")
  async removeMilestone(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      const m = await this.findMilestone(tx, id);
      if (await this.isBilled(tx, m)) throw new BadRequestException("Milestone sudah ditagih");
      await tx.delete(MS).where(eq(MS.id, id));
    });
  }

  /** Pratinjau yang bisa ditagih. */
  @Get("projects/:id/billable")
  @RequirePermission("project.read")
  billable(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("to") to?: string,
    @Query("percent") percent?: string,
  ) {
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      const pct = percent ? Number(percent) : undefined;
      return {
        billingType: project.billingType,
        invoiced: await this.billing.invoiced(tx, project.id),
        fixedPrice: project.fixedPrice == null ? null : n(project.fixedPrice),
        ...(await this.billing.billable(tx, project, {
          to: to && ISO.test(to) ? to : undefined,
          percent: pct && pct > 0 && pct <= 100 ? pct : undefined,
        })),
      };
    });
  }

  /** Buat draf faktur pelanggan (manajer proyek / project.manage, dan hak tulis akuntansi). */
  @Post("projects/:id/invoice")
  @RequirePermission("project.read")
  invoice(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectInvoiceSchema, body);
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      const ctx = currentContext();
      if (!this.projects.canManage(project))
        throw new ForbiddenException("Hanya manajer proyek yang bisa menagih proyek ini");
      if (!hasPermission(ctx.permissions, "accounting.write"))
        throw new ForbiddenException("Butuh hak tulis akuntansi untuk membuat faktur");
      return this.billing.invoice(tx, project, input);
    });
  }

  @Get("projects/:id/profitability")
  @RequirePermission("project.read")
  profitability(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      const p = (await this.billing.profitability(tx, [id], valid(from), valid(to))).get(id)!;
      return {
        ...p,
        budgetCost: project.budgetCost == null ? null : n(project.budgetCost),
        fixedPrice: project.fixedPrice == null ? null : n(project.fixedPrice),
        invoiced: await this.billing.invoiced(tx, id),
      };
    });
  }

  /** Profitabilitas semua proyek perusahaan aktif (laporan). */
  @Get("project-profitability")
  @RequirePermission("project.read")
  allProfitability(@Query("from") from?: string, @Query("to") to?: string, @Query("state") state?: string) {
    return this.tenantDb.run(async (tx) => {
      const projects = await tx
        .select({
          id: P.id,
          code: P.code,
          name: P.name,
          state: P.state,
          billingType: P.billingType,
          partnerName: schema.partners.name,
          budgetCost: P.budgetCost,
        })
        .from(P)
        .leftJoin(schema.partners, eq(schema.partners.id, P.partnerId))
        .where(
          and(
            eq(P.companyId, currentContext().companyId),
            canSeeProject(P.id),
            state && state !== "all" ? eq(P.state, state as "active") : undefined,
          ),
        )
        .orderBy(asc(P.code));
      const profit = await this.billing.profitability(
        tx,
        projects.map((p) => p.id),
        valid(from),
        valid(to),
      );
      const rows = projects.map((p) => ({
        ...p,
        budgetCost: p.budgetCost == null ? null : n(p.budgetCost),
        ...profit.get(p.id)!,
      }));
      const sum = (k: "revenue" | "directCost" | "laborCost" | "totalCost" | "margin" | "wip") =>
        round2(rows.reduce((s, r) => s + r[k], 0));
      const total = {
        revenue: sum("revenue"),
        directCost: sum("directCost"),
        laborCost: sum("laborCost"),
        totalCost: sum("totalCost"),
        margin: sum("margin"),
        wip: sum("wip"),
      };
      return {
        rows,
        total: {
          ...total,
          marginPct: total.revenue ? Math.round((total.margin / total.revenue) * 1000) / 10 : null,
        },
      };
    });
  }

  private async findMilestone(tx: Db, id: string) {
    const [row] = await tx
      .select({ m: MS })
      .from(MS)
      .innerJoin(P, eq(P.id, MS.projectId))
      .where(and(eq(MS.id, id), eq(P.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Milestone tidak ditemukan");
    this.projects.assertEdit(await this.projects.find(tx, row.m.projectId));
    return row.m;
  }

  private async isBilled(tx: Db, m: typeof MS.$inferSelect) {
    if (!m.invoiceMoveId) return false;
    const [r] = await tx.select({ billed: billedBy(sql`${m.invoiceMoveId}::uuid`) }).from(sql`(select 1) x`);
    return !!r?.billed;
  }
}

const valid = (d?: string) => (d && ISO.test(d) ? d : undefined);
