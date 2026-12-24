import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { and, desc, eq, inArray, isNull, schema, sql, type Db } from "@erp/db";
import { businessToday, dmsShareDownloadSchema, dmsShareSchema } from "@erp/shared";
import type { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { ActivityService } from "../activity/activity.service.js";
import { Public, RequirePermission } from "../auth/decorators.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { CONFIG, type AppConfig } from "../config.js";
import { OWNER_DB, TenantDb } from "../common/database.js";
import { reportError } from "../common/error-reporting.js";
import { RateLimiter } from "../common/rate-limiter.js";
import { currentContext, runWithContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { ApprovalEngineService } from "../hr/approval-engine.service.js";
import { systemCategoryId } from "../hr/approval-categories.registry.js";
import { NotificationService } from "../notifications/notification.service.js";
import { DmsService, DmsStorage } from "./dms.service.js";

const D = schema.dmsDocuments;
const V = schema.dmsVersions;
const B = schema.dmsBlobs;
const SH = schema.dmsShares;
const L = schema.activityLogs;

/** Tanda catatan pengingat di riwayat dokumen (de-dup: satu pengingat per dokumen per 7 hari). */
const REMINDER_TAG = "Pengingat:";

/**
 * Alur kerja dokumen: persetujuan (kategori sistem DOKUMEN), tautan berbagi publik, pengingat masa berlaku & tinjauan,
 * dan ringkasan.
 */
@Injectable()
export class DmsWorkflowService implements OnModuleInit {
  constructor(
    @Inject(DmsService) private readonly dms: DmsService,
    @Inject(ApprovalEngineService) private readonly approvals: ApprovalEngineService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  onModuleInit() {
    // Keputusan persetujuan langsung memperbarui status dokumen (dalam transaksi keputusan).
    this.approvals.onOutcome(async (tx, requestId, state) => {
      const [doc] = await tx
        .select()
        .from(D)
        .where(and(eq(D.approvalRequestId, requestId), eq(D.state, "in_approval")));
      if (!doc) return;
      await tx
        .update(D)
        .set(
          state === "approved"
            ? { state: "active", approvedVersionId: doc.currentVersionId, updatedAt: sql`now()` }
            : { state: "draft", updatedAt: sql`now()` },
        )
        .where(eq(D.id, doc.id));
      await tx.insert(L).values({
        resModel: "dms_document",
        resId: doc.id,
        action: "comment",
        message:
          state === "approved"
            ? "Dokumen disetujui dan berlaku"
            : state === "refused"
              ? "Persetujuan dokumen ditolak; kembali menjadi draf"
              : "Pengajuan persetujuan dibatalkan",
        userId: null,
      });
    });
  }

  // ---- Persetujuan ----

  async submit(tx: Db, id: string) {
    const { doc } = await this.dms.find(tx, id, "write");
    if (doc.state === "in_approval") throw new BadRequestException("Dokumen sudah menunggu persetujuan");
    if (doc.state === "archived") throw new BadRequestException("Dokumen arsip tidak bisa diajukan");
    const [v] = await tx
      .select()
      .from(V)
      .where(eq(V.id, doc.currentVersionId ?? doc.id));
    const categoryId = await systemCategoryId(tx, doc.companyId, "DOKUMEN");
    const request = await this.approvals.createRequest(tx, {
      categoryId,
      subject: `Persetujuan dokumen ${doc.number} — ${doc.title}`.slice(0, 200),
      reference: doc.number,
      location: null,
      contact: null,
      date: businessToday(),
      description: [
        `${doc.title} (${doc.number})`,
        v ? `Versi ${v.version}: ${v.fileName}${v.note ? ` — ${v.note}` : ""}` : "",
        doc.description ?? "",
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 5000),
    } as Parameters<ApprovalEngineService["createRequest"]>[1]);
    await this.approvals.submit(tx, request.id);
    // Tanpa tahap penyetuju, permintaan bisa langsung disetujui saat diajukan.
    const [req] = await tx
      .select({ state: schema.approvalRequests.state })
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.id, request.id));
    const approved = req?.state === "approved";
    await tx
      .update(D)
      .set({
        state: approved ? "active" : "in_approval",
        approvalRequestId: request.id,
        approvedVersionId: approved ? doc.currentVersionId : doc.approvedVersionId,
        updatedAt: sql`now()`,
      })
      .where(eq(D.id, id));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: id,
      action: "update",
      message: "Diajukan untuk persetujuan",
    });
    return this.dms.get(tx, id);
  }

  async withdraw(tx: Db, id: string) {
    const { doc } = await this.dms.find(tx, id, "write");
    if (doc.state !== "in_approval" || !doc.approvalRequestId)
      throw new BadRequestException("Dokumen tidak sedang menunggu persetujuan");
    await this.approvals.cancel(tx, doc.approvalRequestId);
    await tx
      .update(D)
      .set({ state: "draft", updatedAt: sql`now()` })
      .where(eq(D.id, id));
    return this.dms.get(tx, id);
  }

  // ---- Tautan berbagi ----

  async createShare(tx: Db, id: string, input: z.infer<typeof dmsShareSchema>) {
    const { doc } = await this.dms.find(tx, id, "write");
    if (doc.state !== "active")
      throw new BadRequestException("Hanya dokumen yang berlaku yang bisa dibagikan");
    const token = randomBytes(32).toString("base64url");
    const [row] = await tx
      .insert(SH)
      .values({
        documentId: id,
        token,
        expiresAt: new Date(Date.now() + input.expiresInDays * 864e5),
        passwordHash: input.password ? await hashPassword(input.password) : null,
        maxDownloads: input.maxDownloads ?? null,
        createdBy: currentContext().userId,
      })
      .returning();
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: id,
      action: "update",
      message: `Tautan berbagi dibuat (berlaku ${input.expiresInDays} hari${input.password ? ", dengan kata sandi" : ""})`,
    });
    return this.shareView(row!);
  }

  private shareView(s: typeof SH.$inferSelect) {
    const now = Date.now();
    return {
      id: s.id,
      token: s.token,
      path: `/share/${s.token}`,
      expiresAt: s.expiresAt,
      protected: !!s.passwordHash,
      maxDownloads: s.maxDownloads,
      downloads: s.downloads,
      revokedAt: s.revokedAt,
      lastAccessAt: s.lastAccessAt,
      createdAt: s.createdAt,
      active:
        !s.revokedAt &&
        (!s.expiresAt || s.expiresAt.getTime() > now) &&
        (!s.maxDownloads || s.downloads < s.maxDownloads),
    };
  }

  async shares(tx: Db, id: string) {
    await this.dms.find(tx, id, "read");
    const rows = await tx.select().from(SH).where(eq(SH.documentId, id)).orderBy(desc(SH.createdAt));
    return rows.map((r) => this.shareView(r));
  }

  async revokeShare(tx: Db, shareId: string) {
    const [s] = await tx.select().from(SH).where(eq(SH.id, shareId));
    if (!s) throw new NotFoundException("Tautan tidak ditemukan");
    await this.dms.find(tx, s.documentId, "write");
    await tx
      .update(SH)
      .set({ revokedAt: sql`now()` })
      .where(eq(SH.id, shareId));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: s.documentId,
      action: "update",
      message: "Tautan berbagi dicabut",
    });
  }

  // ---- Pengingat ----

  /**
   * Pengingat dokumen berlaku yang masa berlaku atau tanggal tinjaunya ≤ `days` hari lagi (atau sudah lewat) di satu
   * perusahaan: notifikasi ke pemilik, paling banyak sekali per dokumen per 7 hari. Mengembalikan jumlah pengingat.
   */
  async runReminders(tx: Db, companyId: string, days = 30) {
    const today = businessToday();
    const rows = await tx.execute<{
      id: string;
      number: string;
      title: string;
      owner: string | null;
      valid_until: string | null;
      review_date: string | null;
    }>(sql`
      select d.id, d.number, d.title, coalesce(d.owner_id, d.created_by) as owner,
        d.valid_until::text as valid_until, d.review_date::text as review_date
      from dms_documents d
      where d.company_id = ${companyId} and d.deleted_at is null and d.state = 'active'
        and (d.valid_until <= ${today}::date + ${days}::int or d.review_date <= ${today}::date + ${days}::int)
        and not exists (
          select 1 from activity_logs l where l.res_model = 'dms_document' and l.res_id = d.id
            and l.message like ${`${REMINDER_TAG}%`} and l.created_at > now() - interval '7 days')`);
    let sent = 0;
    for (const r of rows) {
      const parts: string[] = [];
      if (r.valid_until && r.valid_until <= addDays(today, days))
        parts.push(
          r.valid_until < today ? `masa berlaku habis ${r.valid_until}` : `berlaku s.d. ${r.valid_until}`,
        );
      if (r.review_date && r.review_date <= addDays(today, days))
        parts.push(
          r.review_date < today ? `tinjauan terlambat sejak ${r.review_date}` : `tinjau ${r.review_date}`,
        );
      const message = `${REMINDER_TAG} ${parts.join("; ")}`;
      await tx
        .insert(L)
        .values({ resModel: "dms_document", resId: r.id, action: "comment", message, userId: null });
      if (r.owner)
        await this.notifications.notify(
          tx,
          [r.owner],
          {
            kind: "reminder",
            title: `Dokumen ${r.number} ${r.title}`.slice(0, 200),
            body: parts.join("; "),
            link: `/dms/documents/${r.id}`,
            companyId,
          },
          { includeSelf: true },
        );
      sent++;
    }
    return sent;
  }

  // ---- Ringkasan ----

  async summary(tx: Db) {
    const acc = await this.dms.accessContext(tx);
    const readable = acc.folders.filter((f) => acc.level(f.id) !== "none").map((f) => f.id);
    if (!readable.length)
      return { documents: 0, expiringSoon: 0, expired: 0, inApproval: 0, drafts: 0, bytes: 0 };
    const today = businessToday();
    const [r] = await tx
      .select({
        documents: sql<number>`count(*)::int`,
        expiringSoon: sql<number>`count(*) filter (where ${D.validUntil} >= ${today}::date and ${D.validUntil} <= ${today}::date + 30)::int`,
        expired: sql<number>`count(*) filter (where ${D.validUntil} < ${today}::date and ${D.state} = 'active')::int`,
        inApproval: sql<number>`count(*) filter (where ${D.state} = 'in_approval')::int`,
        drafts: sql<number>`count(*) filter (where ${D.state} = 'draft')::int`,
        bytes: sql<string>`coalesce(sum((select b.size from dms_versions v join dms_blobs b on b.id = v.blob_id where v.id = ${D.currentVersionId})), 0)`,
      })
      .from(D)
      .where(
        and(eq(D.companyId, currentContext().companyId), isNull(D.deletedAt), inArray(D.folderId, readable)),
      );
    return { ...r!, bytes: Number(r?.bytes ?? 0) };
  }
}

const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Penjadwal pengingat dokumen (tiap 6 jam; de-dup per dokumen per 7 hari). */
@Injectable()
export class DmsReminderScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("DmsReminder");
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(OWNER_DB) private readonly ownerDb: Db,
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(DmsWorkflowService) private readonly workflow: DmsWorkflowService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.dmsReminder.scheduler) return;
    this.timer = setInterval(
      () =>
        void this.runAll().catch((e: unknown) => {
          this.logger.error(e);
          reportError(e, { job: "dms-reminder" });
        }),
      6 * 60 * 60_000,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async runAll() {
    const tenants = await this.ownerDb.select({ id: schema.tenants.id }).from(schema.tenants);
    let sent = 0;
    for (const t of tenants) {
      const companies = await this.ownerDb
        .select({ id: schema.companies.id })
        .from(schema.companies)
        .where(eq(schema.companies.tenantId, t.id));
      for (const c of companies)
        sent += await runWithContext(
          { tenantId: t.id, userId: "", companyIds: [c.id], companyId: c.id, permissions: [] },
          () => this.tenantDb.runAs(t.id, (tx) => this.workflow.runReminders(tx, c.id)),
        );
    }
    if (sent) this.logger.log(`${sent} pengingat dokumen dikirim`);
    return sent;
  }
}

@Controller("dms")
export class DmsWorkflowController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(DmsWorkflowService) private readonly flow: DmsWorkflowService,
  ) {}

  @Get("summary")
  @RequirePermission("dms.read")
  summary() {
    return this.tenantDb.run((tx) => this.flow.summary(tx));
  }

  @Post("documents/:id/submit")
  @RequirePermission("dms.write")
  submit(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.flow.submit(tx, id));
  }

  @Post("documents/:id/withdraw")
  @RequirePermission("dms.write")
  withdraw(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.flow.withdraw(tx, id));
  }

  @Get("documents/:id/shares")
  @RequirePermission("dms.read")
  shares(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.flow.shares(tx, id));
  }

  @Post("documents/:id/shares")
  @RequirePermission("dms.write")
  createShare(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(dmsShareSchema, body);
    return this.tenantDb.run((tx) => this.flow.createShare(tx, id, input));
  }

  @Delete("shares/:id")
  @HttpCode(204)
  @RequirePermission("dms.write")
  async revoke(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.flow.revokeShare(tx, id));
  }

  /** Jalankan pengingat masa berlaku & tinjauan untuk perusahaan aktif sekarang. */
  @Post("reminders/run")
  @RequirePermission("dms.manage")
  run() {
    return this.tenantDb.run(async (tx) => ({
      sent: await this.flow.runReminders(tx, currentContext().companyId),
    }));
  }
}

/** Tautan berbagi publik (tanpa login): info dokumen & unduh dengan kata sandi opsional. */
@Controller("public/dms/share")
export class DmsShareController {
  constructor(
    @Inject(OWNER_DB) private readonly db: Db,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(DmsStorage) private readonly storage: DmsStorage,
  ) {}

  private async load(token: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) throw new NotFoundException("Tautan tidak ditemukan");
    const [row] = await this.db
      .select({ share: SH, doc: D, version: V, size: B.size, mime: B.mime, company: schema.companies.name })
      .from(SH)
      .innerJoin(D, and(eq(D.id, SH.documentId), eq(D.tenantId, SH.tenantId)))
      .innerJoin(V, and(eq(V.id, D.currentVersionId), eq(V.tenantId, SH.tenantId)))
      .innerJoin(B, and(eq(B.id, V.blobId), eq(B.tenantId, SH.tenantId)))
      .innerJoin(schema.companies, eq(schema.companies.id, D.companyId))
      .where(eq(SH.token, token));
    // Dicabut, dokumen dihapus/tidak berlaku: seolah tidak ada. Kedaluwarsa/batas unduhan: 410 agar jelas bagi penerima.
    if (!row || row.share.revokedAt || row.doc.deletedAt || row.doc.state !== "active")
      throw new NotFoundException("Tautan tidak ditemukan");
    if (row.share.expiresAt && row.share.expiresAt.getTime() <= Date.now())
      throw new GoneException("Tautan sudah kedaluwarsa");
    if (row.share.maxDownloads && row.share.downloads >= row.share.maxDownloads)
      throw new GoneException("Batas unduhan tautan sudah tercapai");
    return row;
  }

  @Public()
  @Get(":token")
  async info(@Param("token") token: string, @Req() req: Request) {
    await this.limiter.consume(`dms-share:${req.ip ?? "unknown"}`, 120, 15 * 60_000);
    const r = await this.load(token);
    // Berkata sandi: identitas dokumen baru diketahui setelah kata sandi benar (lewat unduhan).
    const open = !r.share.passwordHash;
    return {
      title: open ? r.doc.title : null,
      number: open ? r.doc.number : null,
      company: r.company,
      fileName: open ? r.version.fileName : null,
      size: open ? r.size : null,
      mime: open ? r.mime : null,
      version: open ? r.version.version : null,
      protected: !!r.share.passwordHash,
      expiresAt: r.share.expiresAt,
      downloadsLeft: r.share.maxDownloads ? r.share.maxDownloads - r.share.downloads : null,
    };
  }

  @Public()
  @Post(":token/download")
  @HttpCode(200)
  async download(
    @Param("token") token: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Batas lebih ketat untuk percobaan kata sandi.
    await this.limiter.consume(`dms-share-dl:${req.ip ?? "unknown"}`, 30, 15 * 60_000);
    const input = parse(dmsShareDownloadSchema, body ?? {});
    const r = await this.load(token);
    if (r.share.passwordHash) {
      // Selain per IP, percobaan dibatasi per tautan agar tebakan dari banyak alamat juga berhenti.
      const key = `dms-share-pw:${r.share.id}`;
      await this.limiter.consume(key, 20, 15 * 60_000);
      if (!(await verifyPassword(input.password ?? "", r.share.passwordHash)))
        throw new ForbiddenException("Kata sandi salah");
      await this.limiter.reset(key);
    }
    const [blob] = await this.db
      .select({ data: B.data, storageKey: B.storageKey })
      .from(B)
      .where(and(eq(B.id, r.version.blobId), eq(B.tenantId, r.share.tenantId)));
    // Hitung unduhan secara atomik (batas tetap berlaku saat unduhan bersamaan).
    const [counted] = await this.db
      .update(SH)
      .set({ downloads: sql`${SH.downloads} + 1`, lastAccessAt: sql`now()` })
      .where(
        and(eq(SH.id, r.share.id), sql`(${SH.maxDownloads} is null or ${SH.downloads} < ${SH.maxDownloads})`),
      )
      .returning({ downloads: SH.downloads });
    if (!counted) throw new GoneException("Batas unduhan tautan sudah tercapai");
    await this.db.insert(L).values({
      tenantId: r.share.tenantId,
      resModel: "dms_document",
      resId: r.doc.id,
      action: "comment",
      message: `Diunduh lewat tautan berbagi (${counted.downloads}${r.share.maxDownloads ? `/${r.share.maxDownloads}` : ""}) dari ${req.ip ?? "?"}`,
      userId: null,
    });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.type(r.mime);
    res.attachment(r.version.fileName);
    res.send(await this.storage.content(blob!));
  }
}
