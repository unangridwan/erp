import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createDb, eq, schema, withTenant, type Db } from "@erp/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module.js";
import { DmsBlobMigrator } from "../src/dms/blob-migrator.js";
import { DmsStorage, OBJECT_STORE } from "../src/dms/dms.service.js";
import { MemoryObjectStore, S3ObjectStore, storageConfig } from "../src/dms/object-store.js";
import { createApp, hasDb, signup } from "./helpers.js";

const B = schema.dmsBlobs;
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);
const binary = (req: request.Test) =>
  req.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => cb(null, Buffer.concat(chunks)));
  });

describe.skipIf(!hasDb)("DMS: penyimpanan objek (S3) & migrasi blob", { timeout: 120_000 }, () => {
  const store = new MemoryObjectStore();
  let s3App: INestApplication;
  let dbApp: INestApplication;
  let owner: { db: Db; end: () => Promise<void> };
  let a: Awaited<ReturnType<typeof signup>>;
  let tenantId = "";
  let folder = "";

  const upload = (app: INestApplication, name: string, data: Buffer) =>
    request(app.getHttpServer())
      .post(`/dms/upload?name=${encodeURIComponent(name)}`)
      .set("Authorization", `Bearer ${a.token}`)
      .set("Content-Type", "application/octet-stream")
      .send(data)
      .expect(201);
  const newDoc = async (app: INestApplication, title: string, data: Buffer) => {
    const up = (await upload(app, `${title}.pdf`, data)).body;
    const doc = (
      await request(app.getHttpServer())
        .post("/dms/documents")
        .set("Authorization", `Bearer ${a.token}`)
        .send({ folderId: folder, title, ...up })
        .expect(201)
    ).body;
    return { doc: doc.id as string, blobId: up.blobId as string };
  };
  const download = (app: INestApplication, id: string) =>
    binary(
      request(app.getHttpServer()).get(`/dms/documents/${id}/file`).set("Authorization", `Bearer ${a.token}`),
    ).expect(200);
  const blob = (id: string) =>
    withTenant(owner.db, tenantId, async (tx) => (await tx.select().from(B).where(eq(B.id, id)))[0]!);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORE)
      .useValue(store)
      .compile();
    s3App = ref.createNestApplication();
    await s3App.init();
    dbApp = await createApp();
    const h = createDb(process.env.DATABASE_URL!, { max: 2 });
    owner = { db: h.db, end: () => h.client.end() };
    a = await signup(s3App, "dmss3");
    tenantId = (await a.get("/auth/me").expect(200)).body.tenantId;
    folder = (await a.post("/dms/folders", { name: "Arsip" }).expect(201)).body.id;
  });
  afterAll(async () => {
    await s3App?.close();
    await dbApp?.close();
    await owner?.end();
  });

  it("unggah menyimpan isi di bucket (baris hanya kunci); unduh & dedupe sha256", async () => {
    const { doc, blobId } = await newDoc(s3App, "Kontrak Sewa", pdf("kontrak sewa"));
    const row = await blob(blobId);
    expect(row.data).toBeNull();
    expect(row.storageKey).toBe(`dms/${tenantId}/${row.sha256}`);
    expect(store.objects.get(row.storageKey!)?.mime).toBe("application/pdf");
    expect(((await download(s3App, doc)).body as Buffer).toString()).toContain("kontrak sewa");

    const again = (await upload(s3App, "salinan.pdf", pdf("kontrak sewa"))).body;
    expect(again.blobId).toBe(blobId);
    expect([...store.objects.keys()].filter((k) => k.includes(tenantId))).toHaveLength(1);
  });

  it("unduh lewat tautan berbagi membaca dari bucket", async () => {
    const { doc } = await newDoc(s3App, "Sertifikat ISO", pdf("iso 9001"));
    const share = (await a.post(`/dms/documents/${doc}/shares`, { expiresInDays: 1 }).expect(201)).body;
    const res = await binary(
      request(s3App.getHttpServer()).post(`/public/dms/share/${share.token}/download`).send({}),
    ).expect(200);
    expect((res.body as Buffer).toString()).toContain("iso 9001");
  });

  it("hapus permanen menghapus objek setelah commit; rollback tidak menghapus apa pun", async () => {
    const { doc, blobId } = await newDoc(s3App, "Notulen Lama", pdf("notulen lama"));
    const key = (await blob(blobId)).storageKey!;
    // collect di transaksi yang batal: baris & objek tetap ada.
    const storage = s3App.get(DmsStorage);
    await expect(
      withTenant(owner.db, tenantId, async (tx) => {
        await tx.delete(schema.dmsDocuments).where(eq(schema.dmsDocuments.id, doc));
        expect(await storage.collect(tx, [blobId])).toEqual([key]);
        throw new Error("batal");
      }),
    ).rejects.toThrow("batal");
    expect(store.objects.has(key)).toBe(true);
    expect(await blob(blobId)).toBeTruthy();

    await a.delete(`/dms/documents/${doc}`).expect(204);
    await a.delete(`/dms/documents/${doc}?purge=1`).expect(204);
    expect(store.objects.has(key)).toBe(false);
  });

  it("mode campuran & migrasi blob: DB → bucket → DB, dry-run, idempoten", async () => {
    // Dokumen dibuat saat driver masih `db`: isi di Postgres, tetap terbaca oleh API ber-driver s3.
    const { doc, blobId } = await newDoc(dbApp, "SOP Gudang", pdf("sop gudang v1"));
    expect((await blob(blobId)).data).not.toBeNull();
    expect(((await download(s3App, doc)).body as Buffer).toString()).toContain("sop gudang v1");
    // Sebaliknya, file di bucket tidak bisa dibaca API ber-driver db (pesan jelas, bukan 500).
    const inBucket = await newDoc(s3App, "Izin Usaha", pdf("izin usaha"));
    await request(dbApp.getHttpServer())
      .get(`/dms/documents/${inBucket.doc}/file`)
      .set("Authorization", `Bearer ${a.token}`)
      .expect(503);

    const slug = a.slug;
    const migrator = new DmsBlobMigrator(owner.db, store, "dms/");
    const dry = await migrator.run({ to: "s3", dryRun: true, tenantSlug: slug });
    expect(dry).toMatchObject({ tenants: 1, pending: 1, moved: 0 });
    expect((await blob(blobId)).data).not.toBeNull();

    expect(await migrator.run({ to: "s3", tenantSlug: slug })).toMatchObject({ moved: 1, failed: 0 });
    const moved = await blob(blobId);
    expect(moved.data).toBeNull();
    expect(store.objects.has(moved.storageKey!)).toBe(true);
    expect(((await download(s3App, doc)).body as Buffer).toString()).toContain("sop gudang v1");
    expect(await migrator.run({ to: "s3", tenantSlug: slug })).toMatchObject({ moved: 0 });

    // Kembali ke Postgres: semua blob tenant terbaca lagi oleh API ber-driver db.
    const back = await migrator.run({ to: "db", tenantSlug: slug });
    expect(back.failed).toBe(0);
    expect(back.moved).toBeGreaterThanOrEqual(3);
    expect((await blob(blobId)).storageKey).toBeNull();
    expect(((await download(dbApp, inBucket.doc)).body as Buffer).toString()).toContain("izin usaha");
  });
});

/** Driver S3 nyata (MinIO di CI, moto/MinIO lokal): set S3_TEST_ENDPOINT & kredensial uji. */
describe.skipIf(!process.env.S3_TEST_ENDPOINT)("S3ObjectStore terhadap layanan S3-compatible", () => {
  const cfg = storageConfig({
    STORAGE_DRIVER: "s3",
    S3_ENDPOINT: process.env.S3_TEST_ENDPOINT,
    S3_BUCKET: process.env.S3_TEST_BUCKET ?? "erp-test",
    S3_ACCESS_KEY: process.env.S3_TEST_ACCESS_KEY ?? "minioadmin",
    S3_SECRET_KEY: process.env.S3_TEST_SECRET_KEY ?? "minioadmin",
    S3_REGION: "us-east-1",
    S3_FORCE_PATH_STYLE: "true",
  });
  const s3 = cfg.driver === "s3" ? new S3ObjectStore(cfg) : null;
  afterAll(() => s3?.close());

  it("put/get/size/delete & ping bucket", async () => {
    await s3!.ping();
    const key = `uji/${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const data = Buffer.from("%PDF-1.4\n% objek uji\n%%EOF\n");
    await s3!.put(key, data, "application/pdf");
    expect(await s3!.size(key)).toBe(data.length);
    expect((await s3!.get(key)).equals(data)).toBe(true);
    await s3!.delete([key]);
    expect(await s3!.size(key)).toBeNull();
  });
});

describe("konfigurasi penyimpanan", () => {
  it("bawaan db; s3 wajib bucket & kunci; awalan dinormalkan", () => {
    expect(storageConfig({})).toEqual({ driver: "db" });
    expect(() => storageConfig({ STORAGE_DRIVER: "s3" })).toThrow(/S3_BUCKET/);
    expect(() => storageConfig({ STORAGE_DRIVER: "disk" })).toThrow(/tidak dikenal/);
    expect(
      storageConfig({
        STORAGE_DRIVER: "s3",
        S3_BUCKET: "b",
        S3_ACCESS_KEY: "k",
        S3_SECRET_KEY: "s",
        S3_PREFIX: "file",
      }),
    ).toMatchObject({ driver: "s3", prefix: "file/", region: "auto", forcePathStyle: false });
  });
});
