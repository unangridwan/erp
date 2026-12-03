import {
  type OnApplicationShutdown,
  Controller,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { sql, type Db } from "@erp/db";
import { migrationFiles } from "@erp/db/migrate";
import type { Response } from "express";
import { Redis } from "ioredis";
import { Public } from "../auth/decorators.js";
import { OWNER_DB } from "../common/database.js";
import { metrics } from "../common/observability.js";
import { redisUrl } from "../common/rate-limiter.js";
import { S3ObjectStore } from "../dms/object-store.js";
import { CONFIG, type AppConfig } from "../config.js";

type Check = "ok" | "unreachable" | "skipped";

@Controller()
export class HealthController implements OnApplicationShutdown {
  private files?: string[];
  private redis?: Redis;
  private redisFor?: string;
  private objects?: S3ObjectStore;

  constructor(
    @Inject(OWNER_DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Liveness: proses hidup. */
  @Public()
  @Get("health")
  check() {
    return { status: "ok", service: "erp-api", time: new Date().toISOString() };
  }

  /**
   * Readiness untuk load balancer / orkestrator: database terjangkau, semua migrasi build ini sudah diterapkan, dan
   * Redis (bila dikonfigurasi) menjawab. Gagal salah satu → 503 dengan rincian per pemeriksaan.
   */
  @Public()
  @Get("health/ready")
  async ready() {
    const [db, redis, storage] = await Promise.all([this.checkDb(), this.checkRedis(), this.checkStorage()]);
    const ok =
      db.database === "ok" && db.pending.length === 0 && redis !== "unreachable" && storage !== "unreachable";
    const body = {
      status: ok ? "ok" : "error",
      database: db.database,
      migrations: db.migrations,
      pendingMigrations: db.pending,
      redis,
      storage,
    };
    if (!ok) throw new ServiceUnavailableException(body);
    return body;
  }

  private async checkDb(): Promise<{ database: Check; migrations: number; pending: string[] }> {
    try {
      const applied = new Set(
        [...(await this.db.execute<{ name: string }>(sql`select name from _migrations`))].map((r) => r.name),
      );
      this.files ??= await migrationFiles().catch(() => []);
      return { database: "ok", migrations: applied.size, pending: this.files.filter((f) => !applied.has(f)) };
    } catch {
      return { database: "unreachable", migrations: 0, pending: [] };
    }
  }

  private async checkRedis(): Promise<Check> {
    const url = redisUrl();
    if (!url) return "skipped";
    if (this.redis && this.redisFor !== url) {
      this.redis.disconnect();
      this.redis = undefined;
    }
    this.redisFor = url;
    this.redis ??= new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      retryStrategy: () => null,
    }).on("error", () => undefined);
    try {
      if (this.redis.status !== "ready") {
        this.redis.disconnect();
        await this.redis.connect();
      }
      const pong = await Promise.race([
        this.redis.ping(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000).unref()),
      ]);
      return pong === "PONG" ? "ok" : "unreachable";
    } catch {
      return "unreachable";
    }
  }

  /** Bucket penyimpanan objek terjangkau (hanya bila STORAGE_DRIVER=s3). */
  private async checkStorage(): Promise<Check> {
    const cfg = this.config.storage;
    if (cfg.driver !== "s3") return "skipped";
    this.objects ??= new S3ObjectStore(cfg);
    try {
      await Promise.race([
        this.objects.ping(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000).unref()),
      ]);
      return "ok";
    } catch {
      return "unreachable";
    }
  }

  async onApplicationShutdown() {
    this.objects?.close();
    this.redis?.disconnect();
  }

  /** Metrik Prometheus; aktif bila METRICS_TOKEN di-set (Authorization: Bearer <token>). */
  @Public()
  @Get("metrics")
  scrape(@Headers("authorization") auth: string | undefined, @Res() res: Response) {
    const token = this.config.metricsToken;
    if (!token) throw new NotFoundException();
    if (auth !== `Bearer ${token}`) throw new UnauthorizedException();
    res.type("text/plain; version=0.0.4").send(metrics.render());
  }
}
