import { and, eq, isNotNull, isNull, schema, sql, withTenant, type Db } from "@erp/db";
import { blobKey, type ObjectStore } from "./object-store.js";

const B = schema.dmsBlobs;

export interface MigrateOptions {
  /** `s3`: Postgres → bucket; `db`: bucket → Postgres. */
  to: "s3" | "db";
  dryRun?: boolean;
  batch?: number;
  tenantSlug?: string;
  log?: (line: string) => void;
}

export interface MigrateResult {
  tenants: number;
  moved: number;
  bytes: number;
  failed: number;
  pending: number;
}

/**
 * Pindahkan isi blob DMS antara Postgres dan penyimpanan objek. Per baris: unggah → verifikasi ukuran → kosongkan
 * kolom lama dalam transaksi kecil, sehingga proses bisa dihentikan dan diulang kapan saja (idempoten).
 */
export class DmsBlobMigrator {
  constructor(
    private readonly db: Db,
    private readonly store: ObjectStore,
    private readonly prefix: string,
  ) {}

  async run(opts: MigrateOptions): Promise<MigrateResult> {
    const log = opts.log ?? (() => {});
    const batch = Math.max(1, opts.batch ?? 50);
    const tenants = await this.db
      .select({ id: schema.tenants.id, slug: schema.tenants.slug })
      .from(schema.tenants)
      .where(opts.tenantSlug ? eq(schema.tenants.slug, opts.tenantSlug) : sql`true`);
    const result: MigrateResult = { tenants: tenants.length, moved: 0, bytes: 0, failed: 0, pending: 0 };
    const todo = opts.to === "s3" ? and(isNotNull(B.data), isNull(B.storageKey)) : isNull(B.data);

    for (const t of tenants) {
      let lastId = "00000000-0000-0000-0000-000000000000";
      for (;;) {
        const rows = await withTenant(this.db, t.id, (tx) =>
          tx
            .select({ id: B.id, sha256: B.sha256, size: B.size, mime: B.mime })
            .from(B)
            .where(and(todo, sql`${B.id} > ${lastId}::uuid`))
            .orderBy(B.id)
            .limit(batch),
        );
        if (!rows.length) break;
        lastId = rows[rows.length - 1]!.id;
        if (opts.dryRun) {
          result.pending += rows.length;
          result.bytes += rows.reduce((s, r) => s + r.size, 0);
          continue;
        }
        for (const r of rows) {
          try {
            await (opts.to === "s3" ? this.toObject(t.id, r) : this.toDb(t.id, r.id));
            result.moved++;
            result.bytes += r.size;
          } catch (e) {
            result.failed++;
            log(`gagal ${t.slug}/${r.id}: ${(e as Error).message}`);
          }
        }
      }
      log(`${t.slug}: selesai`);
    }
    return result;
  }

  private async toObject(tenantId: string, r: { id: string; sha256: string; size: number; mime: string }) {
    const key = blobKey(this.prefix, tenantId, r.sha256);
    await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx.select({ data: B.data }).from(B).where(eq(B.id, r.id)).for("update");
      if (!row?.data) return;
      await this.store.put(key, row.data, r.mime);
      const size = await this.store.size(key);
      if (size !== row.data.length) throw new Error(`ukuran objek ${size} ≠ ${row.data.length}`);
      await tx.update(B).set({ storageKey: key, data: null }).where(eq(B.id, r.id));
    });
  }

  private async toDb(tenantId: string, id: string) {
    await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ key: B.storageKey, size: B.size })
        .from(B)
        .where(eq(B.id, id))
        .for("update");
      if (!row?.key) return;
      const data = await this.store.get(row.key);
      if (data.length !== row.size) throw new Error(`ukuran objek ${data.length} ≠ ${row.size}`);
      // Kunci objek dibiarkan tercatat: objek bisa dihapus manual dari bucket setelah semua dipindah.
      await tx.update(B).set({ data, storageKey: null }).where(eq(B.id, id));
    });
  }
}
