import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Post,
  Req,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { and, asc, eq, inArray, schema, sql, type Db } from "@erp/db";
import { DEFAULT_PUSH_GROUPS, pushSubscriptionSchema, pushUnsubscribeSchema } from "@erp/shared";
import type { Request } from "express";
import webpush from "web-push";
import { OWNER_DB, TenantDb } from "../common/database.js";
import { reportError } from "../common/error-reporting.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { CONFIG, type AppConfig } from "../config.js";

const N = schema.notifications;
const S = schema.pushSubscriptions;
const MAX_FAILURES = 5;

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Pengirim push (bawaan: Web Push dengan VAPID); test memakai transport palsu. */
export interface PushTransport {
  /** Lempar error dengan `statusCode` (404/410 = langganan tidak berlaku lagi). */
  send(target: PushTarget, payload: string): Promise<void>;
}
export const PUSH_TRANSPORT = Symbol("PUSH_TRANSPORT");

@Injectable()
export class WebPushTransport implements PushTransport {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async send(target: PushTarget, payload: string) {
    const { publicKey, privateKey, subject } = this.config.push;
    if (!publicKey || !privateKey) throw new Error("Kunci VAPID belum diatur");
    await webpush.sendNotification(target, payload, {
      TTL: 3600,
      vapidDetails: { subject, publicKey, privateKey },
    });
  }
}

/** Payload push: judul, isi singkat, tautan, dan tag (notifikasi sejenis saling menggantikan). */
export function pushPayload(n: {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
}) {
  return JSON.stringify({
    title: n.title,
    body: n.body ? n.body.slice(0, 240) : "",
    link: n.link ?? "/",
    tag: `${n.kind}:${n.link ?? n.id}`,
  });
}

/**
 * Pengirim push web (outbox): notifikasi `push_state = pending` dikirim ke semua perangkat langganan penerimanya setelah
 * transaksi pembuatnya selesai. Langganan yang ditolak layanan push (404/410) dihapus; gagal lain dihitung dan langganan
 * dihapus setelah 5 kali berturut-turut.
 */
@Injectable()
export class PushSender implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("PushSender");
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(OWNER_DB) private readonly ownerDb: Db,
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.push.scheduler || !this.config.push.publicKey) return;
    this.timer = setInterval(
      () =>
        void this.flush().catch((e: unknown) => {
          this.logger.error(e);
          reportError(e, { job: "push-sender" });
        }),
      15_000,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Kirim push tertunda (semua tenant atau tenant tertentu); mengembalikan jumlah notifikasi terkirim. */
  async flush(tenantIds?: string[]) {
    if (this.running) return 0;
    this.running = true;
    try {
      const tenants =
        tenantIds ??
        (
          await this.ownerDb
            .selectDistinct({ id: N.tenantId })
            .from(N)
            .where(eq(N.pushState, "pending"))
            .limit(100)
        ).map((t) => t.id);
      let sent = 0;
      for (const tenantId of tenants) sent += await this.flushTenant(tenantId);
      return sent;
    } finally {
      this.running = false;
    }
  }

  private async flushTenant(tenantId: string) {
    const pending = await this.tenantDb.runAs(tenantId, (tx) =>
      tx.select().from(N).where(eq(N.pushState, "pending")).orderBy(asc(N.createdAt)).limit(200),
    );
    let sent = 0;
    for (const n of pending) {
      const ok = await this.tenantDb.runAs(tenantId, (tx) => this.sendTo(tx, n.userId, pushPayload(n)));
      await this.tenantDb.runAs(tenantId, (tx) =>
        tx
          .update(N)
          .set({ pushState: ok > 0 ? "sent" : "failed" })
          .where(eq(N.id, n.id)),
      );
      if (ok > 0) sent++;
    }
    return sent;
  }

  /** Kirim satu payload ke semua langganan pengguna; mengembalikan jumlah perangkat yang menerima. */
  async sendTo(tx: Db, userId: string, payload: string) {
    const subs = await tx.select().from(S).where(eq(S.userId, userId));
    let ok = 0;
    for (const s of subs) {
      try {
        await this.transport.send(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
        );
        await tx
          .update(S)
          .set({ failures: 0, lastUsedAt: sql`now()` })
          .where(eq(S.id, s.id));
        ok++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410 || s.failures + 1 >= MAX_FAILURES)
          await tx.delete(S).where(eq(S.id, s.id));
        else
          await tx
            .update(S)
            .set({ failures: s.failures + 1 })
            .where(eq(S.id, s.id));
        this.logger.warn(`Push ke ${s.id} gagal${status ? ` (${status})` : ""}: ${(e as Error).message}`);
      }
    }
    return ok;
  }
}

/** Langganan push perangkat milik pengguna yang login. */
@Controller("me/push")
export class PushController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(PushSender) private readonly sender: PushSender,
  ) {}

  /** Kunci publik VAPID (null = push belum dikonfigurasi), jumlah perangkat, dan kelompok yang aktif. */
  @Get()
  status() {
    return this.tenantDb.run(async (tx) => {
      const userId = currentContext().userId;
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(S)
        .where(eq(S.userId, userId));
      const [u] = await tx
        .select({ kinds: schema.users.pushKinds })
        .from(schema.users)
        .where(eq(schema.users.id, userId));
      return {
        publicKey: this.config.push.publicKey,
        subscriptions: count?.n ?? 0,
        kinds: u?.kinds ?? DEFAULT_PUSH_GROUPS,
      };
    });
  }

  /** Simpan langganan perangkat ini (endpoint yang sama dipindahkan ke pengguna yang login). */
  @Post("subscriptions")
  @HttpCode(201)
  subscribe(@Body() body: unknown, @Req() req: Request) {
    const input = parse(pushSubscriptionSchema, body);
    return this.tenantDb.run(async (tx) => {
      const userId = currentContext().userId;
      const values = {
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
        failures: 0,
      };
      await tx
        .insert(S)
        .values(values)
        .onConflictDoUpdate({ target: [S.tenantId, S.endpoint], set: values });
      return { ok: true };
    });
  }

  /** Hapus langganan perangkat ini (hanya milik sendiri). */
  @Delete("subscriptions")
  @HttpCode(200)
  unsubscribe(@Body() body: unknown) {
    const input = parse(pushUnsubscribeSchema, body);
    return this.tenantDb.run(async (tx) => {
      const removed = await tx
        .delete(S)
        .where(and(eq(S.endpoint, input.endpoint), eq(S.userId, currentContext().userId)))
        .returning({ id: S.id });
      return { removed: removed.length };
    });
  }

  /** Kirim push uji ke semua perangkat pengguna sekarang juga. */
  @Post("test")
  @HttpCode(200)
  test() {
    return this.tenantDb.run(async (tx) => {
      const userId = currentContext().userId;
      const devices = (
        await tx
          .select({ id: S.id })
          .from(S)
          .where(inArray(S.userId, [userId]))
      ).length;
      const sent = this.config.push.publicKey
        ? await this.sender.sendTo(
            tx,
            userId,
            pushPayload({
              id: "test",
              kind: "push.test",
              title: "Notifikasi uji",
              body: "Notifikasi push ERP berfungsi di perangkat ini.",
              link: "/",
            }),
          )
        : 0;
      return { devices, sent };
    });
  }
}
