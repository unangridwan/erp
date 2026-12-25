import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, schema, sql, type Db } from "@erp/db";
import {
  addDays,
  applicantSchema,
  applicantStageSchema,
  checklistStartSchema,
  checklistTemplateSchema,
  employeeSchema,
  expiryStatus,
  hireSchema,
  hrDocumentSchema,
  interviewSchema,
  jobOpeningSchema,
  businessToday,
} from "@erp/shared";
import type { Response } from "express";
import { z } from "zod";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { createCrudController } from "../common/crud.js";
import { OWNER_DB, TenantDb } from "../common/database.js";
import { Mailer } from "../common/mailer.js";
import { currentContext, runWithContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { CONFIG, type AppConfig } from "../config.js";
import { reportError } from "../common/error-reporting.js";
import { SequenceService } from "../sequences/sequence.service.js";
import { anonymizeApplicants, cancelActiveOffers, hideSalary, runApplicantRetention } from "./privacy.js";
import { ChecklistService } from "./checklist.service.js";
import { EmployeeService } from "./employee.service.js";
import { HrModule } from "./hr.module.js";
import { assertContractType, fixedTermCodes } from "./contract-types.module.js";
import { retirementPolicy, upcomingRetirements } from "./retirement.module.js";
import { celebrationsIn } from "./calendar.js";
import { NotificationService } from "../notifications/notification.service.js";

const D = schema.hrDocuments;
const AP = schema.applicants;
const IV = schema.applicantInterviews;
const today = () => businessToday();

// ---- Dokumen ----

/** Dokumen karyawan/pelamar (KTP, NPWP, ijazah, kontrak, sertifikat, …) — khusus hr.manage. */
@Controller("hr-documents")
class DocumentsController {
  constructor(@Inject(TenantDb) private readonly tenantDb: TenantDb) {}

  @Get()
  @RequirePermission("hr.manage")
  list(@Query() query: { employeeId?: string; applicantId?: string }) {
    return this.tenantDb.run(async (tx) => {
      if (!query.employeeId && !query.applicantId)
        throw new BadRequestException("Pilih karyawan atau pelamar");
      const rows = await tx
        .select({
          id: D.id,
          employeeId: D.employeeId,
          applicantId: D.applicantId,
          kind: D.kind,
          name: D.name,
          fileName: D.fileName,
          fileType: D.fileType,
          number: D.number,
          size: sql<number>`octet_length(${D.file})::int`,
          issuedDate: D.issuedDate,
          expiryDate: D.expiryDate,
          note: D.note,
          createdAt: D.createdAt,
        })
        .from(D)
        .where(
          and(
            eq(D.companyId, currentContext().companyId),
            query.employeeId ? eq(D.employeeId, query.employeeId) : undefined,
            query.applicantId ? eq(D.applicantId, query.applicantId) : undefined,
          ),
        )
        .orderBy(asc(D.kind), desc(D.createdAt));
      return rows.map((r) => ({ ...r, expiry: expiryStatus(r.expiryDate, today()) }));
    });
  }

  /** Dokumen yang kedaluwarsa atau akan kedaluwarsa dalam `days` hari (bawaan 30). */
  @Get("expiring")
  @RequirePermission("hr.manage")
  expiring(@Query("days") days?: string) {
    return this.tenantDb.run((tx) => expiringDocuments(tx, currentContext().companyId, Number(days) || 30));
  }

  @Post()
  @RequirePermission("hr.manage")
  create(@Body() body: unknown) {
    const input = parse(hrDocumentSchema, body);
    return this.tenantDb.run(async (tx) => {
      const companyId = currentContext().companyId;
      if (input.employeeId) {
        const [e] = await tx
          .select({ id: schema.employees.id })
          .from(schema.employees)
          .where(and(eq(schema.employees.id, input.employeeId), eq(schema.employees.companyId, companyId)));
        if (!e) throw fieldError("employeeId", "Karyawan tidak ditemukan di perusahaan ini");
      }
      if (input.applicantId) {
        const [a] = await tx
          .select({ id: AP.id })
          .from(AP)
          .where(and(eq(AP.id, input.applicantId), eq(AP.companyId, companyId)));
        if (!a) throw fieldError("applicantId", "Pelamar tidak ditemukan");
      }
      const { file, ...rest } = input;
      const [row] = await tx
        .insert(D)
        .values({
          ...rest,
          employeeId: rest.employeeId ?? null,
          applicantId: rest.applicantId ?? null,
          issuedDate: rest.issuedDate ?? null,
          expiryDate: rest.expiryDate ?? null,
          note: rest.note ?? null,
          companyId,
          file: Buffer.from(file.data, "base64"),
          fileName: file.name,
          fileType: file.type,
          createdBy: currentContext().userId,
        })
        .returning({ id: D.id, name: D.name, kind: D.kind, expiryDate: D.expiryDate });
      return row!;
    });
  }

  @Get(":id/file")
  @RequirePermission("hr.manage")
  async file(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("inline") inline: string | undefined,
    @Res() res: Response,
  ) {
    const doc = await this.tenantDb.run(async (tx) => {
      const [row] = await tx
        .select({ file: D.file, name: D.fileName, type: D.fileType })
        .from(D)
        .where(and(eq(D.id, id), eq(D.companyId, currentContext().companyId)));
      if (!row) throw new NotFoundException("Dokumen tidak ditemukan");
      return row;
    });
    // inline=1 → pratinjau gambar/PDF di browser (kartu identitas).
    if (inline) res.type(doc.type).setHeader("Content-Disposition", "inline").send(doc.file);
    else res.type(doc.type).attachment(doc.name).send(doc.file);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) =>
      tx.delete(D).where(and(eq(D.id, id), eq(D.companyId, currentContext().companyId))),
    );
  }
}

async function expiringDocuments(tx: Db, companyId: string, days: number) {
  const rows = await tx
    .select({
      id: D.id,
      kind: D.kind,
      name: D.name,
      expiryDate: D.expiryDate,
      employeeId: D.employeeId,
      employeeName: schema.employees.name,
    })
    .from(D)
    .innerJoin(schema.employees, eq(schema.employees.id, D.employeeId))
    .where(
      and(
        eq(D.companyId, companyId),
        eq(schema.employees.active, true),
        isNotNull(D.expiryDate),
        lte(D.expiryDate, addDays(today(), days)),
      ),
    )
    .orderBy(asc(D.expiryDate));
  return rows.map((r) => ({ ...r, expiry: expiryStatus(r.expiryDate, today(), days) }));
}

/** Pengingat HR: dokumen kedaluwarsa, kontrak PKWT berakhir, tugas checklist lewat tenggat. */
async function reminders(tx: Db, companyId: string, days: number) {
  const contracts = await tx
    .select({
      id: schema.contracts.id,
      name: schema.contracts.name,
      dateEnd: schema.contracts.dateEnd,
      employeeId: schema.contracts.employeeId,
      employeeName: schema.employees.name,
    })
    .from(schema.contracts)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.contracts.employeeId))
    .where(
      and(
        eq(schema.contracts.companyId, companyId),
        eq(schema.contracts.state, "running"),
        inArray(schema.contracts.contractType, await fixedTermCodes(tx)),
        isNotNull(schema.contracts.dateEnd),
        lte(schema.contracts.dateEnd, addDays(today(), days)),
      ),
    )
    .orderBy(asc(schema.contracts.dateEnd));
  const tasks = await tx
    .select({
      id: schema.hrChecklistTasks.id,
      name: schema.hrChecklistTasks.name,
      dueDate: schema.hrChecklistTasks.dueDate,
      checklistId: schema.hrChecklists.id,
      employeeName: schema.employees.name,
    })
    .from(schema.hrChecklistTasks)
    .innerJoin(schema.hrChecklists, eq(schema.hrChecklists.id, schema.hrChecklistTasks.checklistId))
    .innerJoin(schema.employees, eq(schema.employees.id, schema.hrChecklists.employeeId))
    .where(
      and(
        eq(schema.hrChecklists.companyId, companyId),
        eq(schema.hrChecklists.state, "open"),
        isNull(schema.hrChecklistTasks.doneAt),
        sql`${schema.hrChecklistTasks.dueDate} < current_date`,
      ),
    )
    .orderBy(asc(schema.hrChecklistTasks.dueDate));
  // Surat peringatan yang masih berlaku dan akan berakhir dalam `days` hari.
  const warnings = await tx
    .select({
      id: schema.employeeWarnings.id,
      level: schema.employeeWarnings.level,
      validUntil: schema.employeeWarnings.validUntil,
      employeeId: schema.employeeWarnings.employeeId,
      employeeName: schema.employees.name,
    })
    .from(schema.employeeWarnings)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.employeeWarnings.employeeId))
    .where(
      and(
        eq(schema.employeeWarnings.companyId, companyId),
        sql`${schema.employeeWarnings.validUntil} >= current_date`,
        lte(schema.employeeWarnings.validUntil, addDays(today(), days)),
      ),
    )
    .orderBy(asc(schema.employeeWarnings.validUntil));
  // Masa percobaan yang berakhir dalam `days` hari (atau sudah lewat) dan belum dievaluasi.
  const probations = await tx
    .select({
      id: schema.contracts.id,
      name: schema.contracts.name,
      probationEnd: schema.contracts.probationEnd,
      employeeId: schema.contracts.employeeId,
      employeeName: schema.employees.name,
    })
    .from(schema.contracts)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.contracts.employeeId))
    .where(
      and(
        eq(schema.contracts.companyId, companyId),
        eq(schema.contracts.state, "running"),
        isNull(schema.contracts.probationResult),
        lte(schema.contracts.probationEnd, addDays(today(), days)),
      ),
    )
    .orderBy(asc(schema.contracts.probationEnd));
  // Karyawan yang pensiun dalam masa pengingat kebijakan (atau `days`, mana yang lebih panjang).
  const policy = await retirementPolicy(tx, companyId);
  const retirementDays = Math.max(days, Math.round(policy.reminderMonths * 30.44));
  const retirements = await upcomingRetirements(tx, companyId, addDays(today(), retirementDays));
  // Ulang tahun & masa kerja 7 hari ke depan (termasuk hari ini).
  const celebrations = await celebrationsIn(tx, companyId, today(), addDays(today(), 6));
  return {
    birthdays: celebrations.birthdays,
    anniversaries: celebrations.anniversaries,
    retirements: retirements.map((r) => ({ ...r, expiry: expiryStatus(r.date, today(), retirementDays) })),
    documents: await expiringDocuments(tx, companyId, days),
    contracts: contracts.map((c) => ({ ...c, expiry: expiryStatus(c.dateEnd, today(), days) })),
    overdueTasks: tasks,
    warnings: warnings.map((w) => ({ ...w, expiry: expiryStatus(w.validUntil, today(), days) })),
    probations: probations.map((p) => ({ ...p, expiry: expiryStatus(p.probationEnd!, today(), days) })),
  };
}

@Controller("hr/reminders")
class RemindersController {
  constructor(@Inject(TenantDb) private readonly tenantDb: TenantDb) {}

  @Get()
  @RequirePermission("hr.read")
  list(@Query("days") days?: string) {
    return this.tenantDb.run((tx) => reminders(tx, currentContext().companyId, Number(days) || 30));
  }
}

/** Email pengingat HR harian ke pengguna ber-permission hr.manage (sekali per perusahaan per hari). */
@Injectable()
export class HrReminderService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("HrReminder");
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(OWNER_DB) private readonly ownerDb: Db,
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.hrReminder.scheduler) return;
    this.timer = setInterval(
      () =>
        void this.runDaily().catch((e: unknown) => {
          this.logger.error(e);
          reportError(e, { job: "hr-reminder" });
        }),
      60 * 60_000,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Kirim pengingat untuk semua tenant; mengembalikan jumlah email terkirim. */
  async runDaily(tenantIds?: string[]) {
    const tenants =
      tenantIds ??
      (await this.ownerDb.select({ id: schema.tenants.id }).from(schema.tenants)).map((t) => t.id);
    let sent = 0;
    for (const tenantId of tenants) {
      const mails = await this.tenantDb
        .runAs(tenantId, async (tx) => {
          const out: { to: string; subject: string; text: string }[] = [];
          const companies = await tx
            .select({ id: schema.companies.id, name: schema.companies.name })
            .from(schema.companies);
          for (const company of companies) {
            // UU PDP: anonimkan data pelamar yang melewati masa retensi perusahaan.
            const [ps] = await tx
              .select({ months: schema.payrollSettings.applicantRetentionMonths })
              .from(schema.payrollSettings)
              .where(eq(schema.payrollSettings.companyId, company.id));
            const anonymized = await runApplicantRetention(tx, company.id, ps?.months ?? null);
            if (anonymized) this.logger.log(`${company.name}: ${anonymized} pelamar dianonimkan (retensi)`);
            await this.celebrate(tx, tenantId, company.id);
            const r = await reminders(tx, company.id, 30);
            const todayBirthdays = r.birthdays.filter((b) => b.date === today());
            const milestones = r.anniversaries.filter((a) => a.milestone);
            if (
              !todayBirthdays.length &&
              !milestones.length &&
              !r.documents.length &&
              !r.contracts.length &&
              !r.overdueTasks.length &&
              !r.warnings.length &&
              !r.retirements.length &&
              !r.probations.length
            )
              continue;
            const [logged] = await tx
              .insert(schema.hrReminderLog)
              .values({ companyId: company.id, sentOn: today() })
              .onConflictDoNothing()
              .returning();
            if (!logged) continue;
            const recipients = await tx
              .selectDistinct({ email: schema.users.email })
              .from(schema.users)
              .innerJoin(schema.userRoles, eq(schema.userRoles.userId, schema.users.id))
              .innerJoin(schema.rolePermissions, eq(schema.rolePermissions.roleId, schema.userRoles.roleId))
              .innerJoin(schema.userCompanies, eq(schema.userCompanies.userId, schema.users.id))
              .where(
                and(
                  eq(schema.users.active, true),
                  eq(schema.users.kind, "human"),
                  eq(schema.userCompanies.companyId, company.id),
                  inArray(schema.rolePermissions.permission, ["hr.manage", "*"]),
                ),
              );
            const lines = [
              ...r.contracts.map((c) => `- Kontrak PKWT ${c.name} (${c.employeeName}) berakhir ${c.dateEnd}`),
              ...r.documents.map(
                (d) => `- Dokumen ${d.name} (${d.employeeName}) kedaluwarsa ${d.expiryDate}`,
              ),
              ...r.overdueTasks.map(
                (t) => `- Tugas checklist "${t.name}" (${t.employeeName}) lewat tenggat ${t.dueDate}`,
              ),
              ...r.warnings.map(
                (w) => `- ${w.level.toUpperCase()} ${w.employeeName} berakhir ${w.validUntil}`,
              ),
              ...r.retirements.map((x) => `- ${x.name} memasuki usia pensiun ${x.age} tahun pada ${x.date}`),
              ...todayBirthdays.map((b) => `- Hari ini ulang tahun ${b.name}`),
              ...milestones.map((a) => `- ${a.name} genap ${a.years} tahun bergabung pada ${a.date}`),
              ...r.probations.map(
                (p) =>
                  `- Masa percobaan ${p.employeeName} (${p.name}) berakhir ${p.probationEnd}: evaluasi lulus/tidak`,
              ),
            ];
            for (const { email } of recipients)
              out.push({
                to: email,
                subject: `Pengingat HR ${company.name}: ${lines.length} hal perlu ditindaklanjuti`,
                text: `Pengingat harian SDM (30 hari ke depan):\n\n${lines.join("\n")}\n`,
              });
          }
          return out;
        })
        .catch((e: unknown) => {
          this.logger.warn(`Pengingat HR tenant ${tenantId}: ${(e as Error).message}`);
          return [];
        });
      for (const mail of mails) {
        await this.mailer.send(mail).catch((e: unknown) => this.logger.warn((e as Error).message));
        sent++;
      }
    }
    return sent;
  }

  /**
   * Ucapan hari H (sekali per perusahaan per hari): karyawan ber-akun menerima ucapan ulang tahun / masa kerja, atasan
   * langsungnya menerima pengingat. Mengembalikan jumlah karyawan yang dirayakan.
   */
  async celebrate(tx: Db, tenantId: string, companyId: string) {
    const [settings] = await tx
      .select({ notify: schema.payrollSettings.celebrationNotify })
      .from(schema.payrollSettings)
      .where(eq(schema.payrollSettings.companyId, companyId));
    if (settings && !settings.notify) return 0;
    const day = today();
    const c = await celebrationsIn(tx, companyId, day, day);
    if (!c.birthdays.length && !c.anniversaries.length) return 0;
    const [logged] = await tx
      .insert(schema.hrCelebrationLog)
      .values({ companyId, sentOn: day })
      .onConflictDoNothing()
      .returning();
    if (!logged) return 0;
    const ids = [...c.birthdays, ...c.anniversaries].map((x) => x.employeeId);
    const people = await tx
      .select({
        id: schema.employees.id,
        userId: schema.employees.userId,
        managerId: schema.employees.managerId,
      })
      .from(schema.employees)
      .where(inArray(schema.employees.id, ids));
    const managerIds = people.map((p) => p.managerId).filter((x): x is string => !!x);
    const managers = managerIds.length
      ? await tx
          .select({ id: schema.employees.id, userId: schema.employees.userId })
          .from(schema.employees)
          .where(inArray(schema.employees.id, managerIds))
      : [];
    const userOf = new Map(people.map((p) => [p.id, p.userId]));
    const managerUserOf = new Map(
      people.map((p) => [p.id, managers.find((m) => m.id === p.managerId)?.userId ?? null]),
    );
    const ctx = {
      tenantId,
      userId: "00000000-0000-0000-0000-000000000000",
      companyIds: [companyId],
      companyId,
      permissions: [],
    };
    await runWithContext(ctx, async () => {
      for (const b of c.birthdays) {
        await this.notifications.notify(tx, [userOf.get(b.employeeId)], {
          kind: "celebration",
          title: `Selamat ulang tahun, ${b.name}!`,
          body: "Semoga sehat, bahagia, dan sukses selalu.",
          link: "/me",
          companyId,
        });
        await this.notifications.notify(tx, [managerUserOf.get(b.employeeId)], {
          kind: "celebration",
          title: `Hari ini ulang tahun ${b.name}`,
          link: `/employees/${b.employeeId}`,
          companyId,
        });
      }
      for (const a of c.anniversaries) {
        await this.notifications.notify(tx, [userOf.get(a.employeeId)], {
          kind: "celebration",
          title: `Selamat ${a.years} tahun bergabung, ${a.name}!`,
          body: "Terima kasih atas dedikasi dan kontribusi Anda.",
          link: "/me",
          companyId,
        });
        await this.notifications.notify(tx, [managerUserOf.get(a.employeeId)], {
          kind: "celebration",
          title: `${a.name} genap ${a.years} tahun bergabung hari ini`,
          link: `/employees/${a.employeeId}`,
          companyId,
        });
      }
    });
    return ids.length;
  }
}

// ---- Rekrutmen ----

const JobOpeningsController = createCrudController({
  path: "job-openings",
  model: "job_opening",
  table: schema.jobOpenings,
  schema: jobOpeningSchema,
  read: "hr.read",
  write: "hr.manage",
  searchColumns: [schema.jobOpenings.name],
  orderBy: schema.jobOpenings.dateOpen,
  companyColumn: schema.jobOpenings.companyId,
  perCompany: true,
  refs: { jobId: schema.jobPositions, departmentId: schema.departments },
  beforeSave: async (tx, values, id) => {
    if (!id || values.quota === undefined) return;
    await tx
      .select({ id: schema.jobOpenings.id })
      .from(schema.jobOpenings)
      .where(eq(schema.jobOpenings.id, id))
      .for("update");
    const hired = await hiredCount(tx, id);
    if (Number(values.quota) < hired)
      throw fieldError("quota", `Kuota tidak boleh di bawah jumlah yang sudah diterima (${hired} orang)`);
  },
});

/** Jumlah pelamar lowongan yang sudah diterima. */
async function hiredCount(tx: Db, openingId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(AP)
    .where(and(eq(AP.openingId, openingId), eq(AP.stage, "hired")));
  return row?.n ?? 0;
}

/** Pelamar per lowongan: kanban tahap, wawancara, dan penerimaan menjadi karyawan. */
@Controller("applicants")
class ApplicantsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(SequenceService) private readonly sequences: SequenceService,
    @Inject(ChecklistService) private readonly checklists: ChecklistService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  @Get()
  @RequirePermission("hr.read")
  list(@Query() query: { openingId?: string; stage?: string }) {
    return this.tenantDb.run((tx) =>
      tx
        .select({
          applicant: AP,
          openingName: schema.jobOpenings.name,
          nextInterview: sql<string | null>`(select min(i.scheduled_at) from ${IV} i
            where i.applicant_id = applicants.id and not i.done)`,
        })
        .from(AP)
        .innerJoin(schema.jobOpenings, eq(schema.jobOpenings.id, AP.openingId))
        .where(
          and(
            eq(AP.companyId, currentContext().companyId),
            query.openingId ? eq(AP.openingId, query.openingId) : undefined,
            query.stage ? eq(AP.stage, query.stage as "new") : undefined,
          ),
        )
        .orderBy(desc(AP.createdAt))
        .then((rows) =>
          rows.map((r) =>
            hideSalary({ ...r.applicant, openingName: r.openingName, nextInterview: r.nextInterview }, [
              "expectedWage",
            ]),
          ),
        ),
    );
  }

  @Get(":id")
  @RequirePermission("hr.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => hideSalary(await this.load(tx, id), ["expectedWage"]));
  }

  @Post()
  @RequirePermission("hr.write")
  create(@Body() body: unknown) {
    const input = parse(applicantSchema, body);
    return this.tenantDb.run(async (tx) => {
      const opening = await this.opening(tx, input.openingId);
      if (opening.state !== "open") throw fieldError("openingId", "Lowongan sudah ditutup");
      const { consent, consentSource, ...values } = input;
      const [row] = await tx
        .insert(AP)
        .values({
          ...values,
          email: input.email ?? null,
          expectedWage: input.expectedWage ?? null,
          notes: input.notes ?? null,
          companyId: opening.companyId,
          // UU PDP: catat persetujuan pemrosesan data pelamar (kapan & lewat apa).
          ...(consent ? { consentAt: sql`now()`, consentSource: consentSource ?? "form" } : {}),
        })
        .returning();
      return this.load(tx, row!.id);
    });
  }

  @Put(":id")
  @RequirePermission("hr.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(applicantSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id, true);
      if (current.anonymizedAt) throw new BadRequestException("Data pelamar sudah dianonimkan");
      if (input.openingId !== current.openingId) {
        if (current.stage === "hired")
          throw fieldError("openingId", "Pelamar yang sudah diterima tidak bisa dipindah ke lowongan lain");
        const opening = await this.opening(tx, input.openingId);
        if (opening.state !== "open") throw fieldError("openingId", "Lowongan sudah ditutup");
      }
      const { consent, consentSource, ...values } = input;
      await tx
        .update(AP)
        .set({
          ...values,
          ...(consent && !current.consentAt
            ? { consentAt: sql`now()`, consentSource: consentSource ?? "form" }
            : consent === false
              ? { consentAt: null, consentSource: null }
              : {}),
          email: input.email ?? null,
          expectedWage: input.expectedWage ?? null,
          notes: input.notes ?? null,
          updatedAt: sql`now()`,
        })
        .where(eq(AP.id, id));
      return this.load(tx, id);
    });
  }

  /** Hapus identitas pelamar atas permintaannya (UU PDP) — statistik rekrutmen tetap. */
  @Post(":id/anonymize")
  @HttpCode(200)
  @RequirePermission("hr.manage")
  anonymize(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id);
      if (a.employeeId)
        throw new BadRequestException("Pelamar sudah menjadi karyawan; data dikelola di data karyawan");
      await anonymizeApplicants(tx, [id]);
      return this.load(tx, id);
    });
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id);
      if (a.stage === "hired")
        throw new BadRequestException("Pelamar yang sudah diterima tidak bisa dihapus");
      await tx.delete(D).where(and(eq(D.applicantId, id), isNull(D.employeeId)));
      await tx.delete(AP).where(eq(AP.id, id));
    });
  }

  /** Pindah tahap kanban (tahap "diterima" lewat /hire). */
  @Post(":id/stage")
  @HttpCode(200)
  @RequirePermission("hr.write")
  stage(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(applicantStageSchema, body);
    return this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id, true);
      if (a.stage === "hired") throw new BadRequestException("Pelamar sudah diterima menjadi karyawan");
      if (a.anonymizedAt) throw new BadRequestException("Data pelamar sudah dianonimkan");
      if (input.refuseReasonId) {
        const [reason] = await tx
          .select({ id: schema.refuseReasons.id })
          .from(schema.refuseReasons)
          .where(
            and(
              eq(schema.refuseReasons.id, input.refuseReasonId),
              eq(schema.refuseReasons.companyId, a.companyId),
            ),
          );
        if (!reason) throw fieldError("refuseReasonId", "Alasan penolakan tidak ditemukan");
      }
      const refused = input.stage === "refused";
      // Penawaran yang masih berjalan tidak bisa lagi diterima pelamar yang ditolak.
      if (refused) await cancelActiveOffers(tx, [id]);
      await tx
        .update(AP)
        .set({
          stage: input.stage,
          refuseReasonId: refused ? (input.refuseReasonId ?? null) : null,
          refuseReason: refused ? (input.refuseReason ?? null) : null,
          // Tahap terakhir sebelum ditolak (funnel laporan rekrutmen).
          refusedStage: refused ? (a.stage === "refused" ? a.refusedStage : a.stage) : null,
          ...(input.stage !== a.stage ? { stageChangedAt: sql`now()` } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(AP.id, id));
      return this.load(tx, id);
    });
  }

  @Post(":id/interviews")
  @RequirePermission("hr.write")
  addInterview(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(interviewSchema, body);
    return this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id, true);
      if (a.anonymizedAt) throw new BadRequestException("Data pelamar sudah dianonimkan");
      if (a.stage === "hired" || a.stage === "refused")
        throw new BadRequestException("Pelamar sudah diterima/ditolak");
      await tx.insert(IV).values({ ...this.interviewValues(input), applicantId: id });
      // Wawancara pertama memindahkan pelamar baru/screening ke tahap wawancara.
      if (a.stage === "new" || a.stage === "screening")
        await tx
          .update(AP)
          .set({ stage: "interview", stageChangedAt: sql`now()`, updatedAt: sql`now()` })
          .where(eq(AP.id, id));
      return this.load(tx, id);
    });
  }

  @Put(":id/interviews/:interviewId")
  @RequirePermission("hr.write")
  updateInterview(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("interviewId", ParseUUIDPipe) interviewId: string,
    @Body() body: unknown,
  ) {
    const input = parse(interviewSchema, body);
    return this.tenantDb.run(async (tx) => {
      await this.find(tx, id);
      const [row] = await tx
        .update(IV)
        .set({ ...this.interviewValues(input), updatedAt: sql`now()` })
        .where(and(eq(IV.id, interviewId), eq(IV.applicantId, id)))
        .returning();
      if (!row) throw new NotFoundException("Wawancara tidak ditemukan");
      return this.load(tx, id);
    });
  }

  /**
   * Proses kontrak pelamar yang menerima penawaran: buat calon karyawan (belum aktif) + kontrak draft dari penawaran,
   * pindahkan dokumen pelamar, dan tutup lowongan bila kuota terpenuhi. Karyawan aktif & onboarding dimulai saat
   * kontrak dimulai.
   */
  @Post(":id/hire")
  @HttpCode(200)
  @RequirePermission("hr.manage")
  hire(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = parse(hireSchema, body);
    return this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id, true);
      if (a.stage === "hired") throw new BadRequestException("Pelamar sudah diterima menjadi karyawan");
      if (a.stage === "refused") throw new BadRequestException("Pelamar sudah ditolak");
      // Nilai bawaan dari penawaran kerja yang diterima pelamar (wajib ada).
      const [offer] = await tx
        .select()
        .from(schema.jobOffers)
        .where(and(eq(schema.jobOffers.applicantId, id), eq(schema.jobOffers.state, "accepted")))
        .orderBy(desc(schema.jobOffers.respondedAt))
        .limit(1);
      if (!offer)
        throw new BadRequestException("Pelamar belum menerima penawaran kerja; buat & kirim penawaran dulu");
      const input = {
        ...parsed,
        joinDate: parsed.joinDate ?? offer?.startDate,
        wage: parsed.wage ?? offer?.wage,
        contractType: parsed.contractType ?? offer?.contractType ?? "pkwtt",
        dateEnd: parsed.dateEnd ?? offer?.contractEnd ?? null,
      };
      if (!input.joinDate) throw fieldError("joinDate", "Isi tanggal mulai bekerja");
      if (!input.wage) throw fieldError("wage", "Isi gaji");
      await assertContractType(tx, input.contractType, { dateStart: input.joinDate, dateEnd: input.dateEnd });
      // Kunci lowongan: dua penerimaan bersamaan tidak boleh melewati kuota.
      const opening = await this.opening(tx, a.openingId, true);
      if ((await hiredCount(tx, opening.id)) >= opening.quota)
        throw new BadRequestException(
          `Kuota lowongan (${opening.quota} orang) sudah terpenuhi; ajukan FPK baru untuk tambahan`,
        );
      if (opening.state !== "open")
        throw new BadRequestException(
          "Lowongan sudah ditutup; buka lagi lowongannya sebelum menerima pelamar",
        );
      // Atasan = kepala departemen; golongan dari FPK asal atau jabatan.
      const [dept] = opening.departmentId
        ? await tx
            .select({ managerId: schema.departments.managerId })
            .from(schema.departments)
            .where(eq(schema.departments.id, opening.departmentId))
        : [];
      const [hiring] = opening.hiringRequestId
        ? await tx
            .select({ gradeId: schema.hiringRequests.gradeId })
            .from(schema.hiringRequests)
            .where(eq(schema.hiringRequests.id, opening.hiringRequestId))
        : [];
      const [job] = opening.jobId
        ? await tx
            .select({ gradeId: schema.jobPositions.gradeId })
            .from(schema.jobPositions)
            .where(eq(schema.jobPositions.id, opening.jobId))
        : [];
      const employee = await this.employees.create(
        tx,
        parse(employeeSchema, {
          name: a.name,
          workEmail: a.email,
          workPhone: a.phone,
          departmentId: opening.departmentId,
          jobId: opening.jobId,
          managerId: dept?.managerId ?? null,
          gradeId: hiring?.gradeId ?? job?.gradeId ?? null,
          joinDate: input.joinDate,
          ptkpStatus: input.ptkpStatus,
        }),
      );
      // Calon karyawan: tidak dihitung headcount/payroll sampai kontraknya dimulai.
      await tx
        .update(schema.employees)
        .set({ active: false, pendingStart: true, applicantId: id })
        .where(eq(schema.employees.id, employee.id));
      const contractName = await this.sequences.next(
        tx,
        "hr.contract",
        employee.companyId,
        new Date(`${input.joinDate}T00:00:00Z`),
        "KTR",
      );
      const [contract] = await tx
        .insert(schema.contracts)
        .values({
          companyId: employee.companyId,
          employeeId: employee.id,
          name: contractName,
          contractType: input.contractType,
          dateStart: input.joinDate,
          dateEnd: input.dateEnd ?? null,
          wage: input.wage,
          note: [
            `Dari rekrutmen: ${opening.name}`,
            offer.number ? `Penawaran ${offer.number}` : "",
            offer.benefits ?? "",
          ]
            .filter(Boolean)
            .join("\n"),
        })
        .returning({ id: schema.contracts.id });
      await tx
        .update(D)
        .set({ employeeId: employee.id, updatedAt: sql`now()` })
        .where(eq(D.applicantId, id));
      await tx
        .update(AP)
        .set({
          stage: "hired",
          employeeId: employee.id,
          hiredAt: sql`now()`,
          stageChangedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(AP.id, id));
      if ((await hiredCount(tx, opening.id)) >= opening.quota)
        await tx
          .update(schema.jobOpenings)
          .set({ state: "closed", dateClose: today(), autoClosed: true, updatedAt: sql`now()` })
          .where(eq(schema.jobOpenings.id, opening.id));
      await this.activity.log(tx, {
        resModel: "employee",
        resId: employee.id,
        action: "comment",
        message: `Calon karyawan dari rekrutmen ${opening.name}; aktif setelah kontrak dimulai`,
      });
      return { employeeId: employee.id, contractId: contract!.id, checklistId: null };
    });
  }

  /**
   * Batalkan calon karyawan (mis. kandidat mundur sebelum kontrak dimulai): kontrak draft & data calon dihapus,
   * dokumen kembali ke pelamar, pelamar kembali ke tahap penawaran, lowongan dibuka lagi bila tertutup karena kuota.
   */
  @Post(":id/cancel-hire")
  @HttpCode(200)
  @RequirePermission("hr.manage")
  cancelHire(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const a = await this.find(tx, id, true);
      if (a.stage !== "hired" || !a.employeeId)
        throw new BadRequestException("Pelamar belum diproses kontraknya");
      const E = schema.employees;
      const [employee] = await tx.select().from(E).where(eq(E.id, a.employeeId));
      if (!employee?.pendingStart)
        throw new BadRequestException(
          "Karyawan sudah aktif (kontrak sudah dimulai); gunakan proses offboarding",
        );
      await tx
        .update(D)
        .set({ employeeId: null, updatedAt: sql`now()` })
        .where(and(eq(D.applicantId, id), eq(D.employeeId, employee.id)));
      await tx
        .update(AP)
        .set({
          stage: "offer",
          employeeId: null,
          hiredAt: null,
          stageChangedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(AP.id, id));
      await tx
        .delete(schema.contracts)
        .where(and(eq(schema.contracts.employeeId, employee.id), eq(schema.contracts.state, "draft")));
      await tx.delete(E).where(eq(E.id, employee.id));
      await tx
        .update(schema.jobOpenings)
        .set({ state: "open", dateClose: null, updatedAt: sql`now()` })
        .where(and(eq(schema.jobOpenings.id, a.openingId), eq(schema.jobOpenings.autoClosed, true)));
      await this.activity.log(tx, {
        resModel: "applicant",
        resId: id,
        action: "comment",
        message: `Calon karyawan dibatalkan sebelum kontrak dimulai (${employee.employeeNumber})`,
      });
      return this.load(tx, id);
    });
  }

  private interviewValues(input: z.infer<typeof interviewSchema>) {
    return {
      scheduledAt: new Date(input.scheduledAt),
      interviewerId: input.interviewerId ?? null,
      location: input.location ?? null,
      result: input.result ?? null,
      score: input.score ?? null,
      done: input.done,
    };
  }

  private async load(tx: Db, id: string) {
    const a = await this.find(tx, id);
    const [opening] = await tx
      .select({ name: schema.jobOpenings.name })
      .from(schema.jobOpenings)
      .where(eq(schema.jobOpenings.id, a.openingId));
    const [reason] = a.refuseReasonId
      ? await tx
          .select({ name: schema.refuseReasons.name })
          .from(schema.refuseReasons)
          .where(eq(schema.refuseReasons.id, a.refuseReasonId))
      : [];
    const interviews = await tx
      .select({ interview: IV, interviewerName: schema.users.name })
      .from(IV)
      .leftJoin(schema.users, eq(schema.users.id, IV.interviewerId))
      .where(eq(IV.applicantId, id))
      .orderBy(asc(IV.scheduledAt));
    return {
      ...a,
      openingName: opening?.name ?? "",
      refuseReasonName: reason?.name ?? null,
      interviews: interviews.map((r) => ({ ...r.interview, interviewerName: r.interviewerName })),
    };
  }

  private async find(tx: Db, id: string, lock = false) {
    const q = tx
      .select()
      .from(AP)
      .where(and(eq(AP.id, id), eq(AP.companyId, currentContext().companyId)));
    const [row] = lock ? await q.for("update") : await q;
    if (!row) throw new NotFoundException("Pelamar tidak ditemukan");
    return row;
  }

  private async opening(tx: Db, id: string, lock = false) {
    const q = tx
      .select()
      .from(schema.jobOpenings)
      .where(
        and(eq(schema.jobOpenings.id, id), eq(schema.jobOpenings.companyId, currentContext().companyId)),
      );
    const [row] = lock ? await q.for("update") : await q;
    if (!row) throw fieldError("openingId", "Lowongan tidak ditemukan");
    return row;
  }
}

// ---- Checklist ----

@Controller("hr-checklist-templates")
class ChecklistTemplatesController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ChecklistService) private readonly checklists: ChecklistService,
  ) {}

  @Get()
  @RequirePermission("hr.read")
  list() {
    return this.tenantDb.run((tx) => this.checklists.templates(tx));
  }

  @Post()
  @RequirePermission("hr.manage")
  create(@Body() body: unknown) {
    const input = parse(checklistTemplateSchema, body);
    return this.tenantDb.run((tx) => this.checklists.saveTemplate(tx, input));
  }

  @Put(":id")
  @RequirePermission("hr.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(checklistTemplateSchema, body);
    return this.tenantDb.run((tx) => this.checklists.saveTemplate(tx, input, id));
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.checklists.removeTemplate(tx, id));
  }
}

@Controller("hr-checklists")
class ChecklistsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ChecklistService) private readonly checklists: ChecklistService,
  ) {}

  @Get()
  @RequirePermission("hr.read")
  list(@Query() query: { employeeId?: string; state?: string }) {
    return this.tenantDb.run((tx) => this.checklists.list(tx, query));
  }

  @Get(":id")
  @RequirePermission("hr.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.checklists.get(tx, id));
  }

  @Post()
  @RequirePermission("hr.write")
  start(@Body() body: unknown) {
    const input = parse(checklistStartSchema, body);
    return this.tenantDb.run((tx) => this.checklists.start(tx, input));
  }

  /** Penanggung jawab tugas atau HR (diperiksa ChecklistService). */
  @Post("tasks/:taskId")
  @HttpCode(200)
  toggle(@Param("taskId", ParseUUIDPipe) taskId: string, @Body() body: unknown) {
    const { done } = parse(z.object({ done: z.boolean() }), body);
    return this.tenantDb.run((tx) => this.checklists.toggle(tx, taskId, done));
  }
}

@Controller("me")
class PortalChecklistController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ChecklistService) private readonly checklists: ChecklistService,
  ) {}

  @Get("checklist-tasks")
  tasks() {
    return this.tenantDb.run((tx) => this.checklists.myTasks(tx));
  }
}

/** Rekrutmen, dokumen karyawan, checklist onboarding/offboarding, dan pengingat HR. */
@Module({
  imports: [HrModule],
  controllers: [
    DocumentsController,
    RemindersController,
    JobOpeningsController,
    ApplicantsController,
    ChecklistTemplatesController,
    ChecklistsController,
    PortalChecklistController,
  ],
  providers: [ActivityService, SequenceService, HrReminderService],
  exports: [HrReminderService],
})
export class RecruitmentModule {}
