/**
 * Pindahkan isi file DMS antara Postgres dan penyimpanan objek.
 *
 *   pnpm storage:migrate [-- --dry-run] [--batch 50] [--tenant <slug>] [--to s3|db]
 *
 * Butuh DATABASE_URL dan konfigurasi S3 (STORAGE_DRIVER=s3, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, ...).
 * Aman dijalankan ulang; jalankan setelah API berpindah ke STORAGE_DRIVER=s3 (blob lama tetap terbaca selama proses).
 */
import { createDb, loadEnv } from "@erp/db";
import { DmsBlobMigrator } from "../dms/blob-migrator.js";
import { S3ObjectStore, storageConfig } from "../dms/object-store.js";

loadEnv();
const argv = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name: string) => argv.includes(`--${name}`);
const value = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const to = (value("to") ?? "s3") as "s3" | "db";
if (to !== "s3" && to !== "db") throw new Error("--to harus s3 atau db");
const cfg = storageConfig({ ...process.env, STORAGE_DRIVER: "s3" });
if (cfg.driver !== "s3") throw new Error("Konfigurasi S3 belum lengkap");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL wajib");

const { db, client } = createDb(process.env.DATABASE_URL, { onnotice: () => {}, max: 2 });
const store = new S3ObjectStore(cfg);
try {
  await store.ping();
  const started = Date.now();
  const r = await new DmsBlobMigrator(db, store, cfg.prefix).run({
    to,
    dryRun: flag("dry-run"),
    batch: Number(value("batch") ?? 50),
    tenantSlug: value("tenant"),
    log: (l) => console.log(l),
  });
  const mb = (r.bytes / 1024 / 1024).toFixed(1);
  console.log(
    flag("dry-run")
      ? `dry-run: ${r.pending} blob (${mb} MB) akan dipindah ke ${to} dari ${r.tenants} tenant`
      : `selesai: ${r.moved} blob (${mb} MB) dipindah ke ${to}, gagal ${r.failed}, ${((Date.now() - started) / 1000).toFixed(0)} dtk`,
  );
  if (r.failed) process.exitCode = 1;
} finally {
  store.close();
  await client.end();
}
