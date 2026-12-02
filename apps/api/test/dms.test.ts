import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);

describe.skipIf(!hasDb)("Manajemen dokumen (DMS)", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string; token: string };
  let staf: Api & { token: string };
  let me: { activeCompanyId: string };
  let sop = "";
  let legal = "";
  let doc = "";
  let partner = "";
  let stafId = "";

  const upload = (who: { token: string }, name: string, data: Buffer) =>
    request(app.getHttpServer())
      .post(`/dms/upload?name=${encodeURIComponent(name)}`)
      .set("Authorization", `Bearer ${who.token}`)
      .set("Content-Type", "application/octet-stream")
      .send(data);
  const file = (who: { token: string }, id: string, q = "") =>
    request(app.getHttpServer())
      .get(`/dms/documents/${id}/file${q}`)
      .set("Authorization", `Bearer ${who.token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "dms");
    me = (await a.get("/auth/me")).body;
    const role = (
      await a.post("/roles", { code: "dok", name: "Dokumen", permissions: ["dms.write"] }).expect(201)
    ).body.id;
    stafId = (
      await a
        .post("/users", {
          name: "Staf Dokumen",
          email: "staf@example.com",
          password: "rahasia123",
          roleIds: [role],
          companyIds: [me.activeCompanyId],
        })
        .expect(201)
    ).body.id;
    const token = (
      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ tenantSlug: a.slug, email: "staf@example.com", password: "rahasia123" })
        .expect(200)
    ).body.token;
    staf = { ...client(app, token), token };
    partner = (await a.post("/partners", { name: "PT Pemasok Pupuk", isSupplier: true }).expect(201)).body.id;
  });
  afterAll(() => app?.close());

  it("folder: nama unik per lokasi, tidak bisa dipindah ke turunannya", async () => {
    sop = (await a.post("/dms/folders", { name: "SOP" }).expect(201)).body.id;
    legal = (await a.post("/dms/folders", { name: "Legal & Perizinan" }).expect(201)).body.id;
    const sub = (await a.post("/dms/folders", { name: "Gudang", parentId: sop }).expect(201)).body.id;
    await a.post("/dms/folders", { name: "sop" }).expect(400);
    await a.patch(`/dms/folders/${sop}`, { name: "SOP", parentId: sub }).expect(400);
    await a.post("/dms/folders", { name: "a/b" }).expect(400);
    expect(
      (await a.get("/dms/folders").expect(200)).body.map((f: { name: string }) => f.name).sort(),
    ).toEqual(["Gudang", "Legal & Perizinan", "SOP"]);
  });

  it("unggah mentah: cek tipe isi vs ekstensi, batas ukuran, file sama disimpan sekali", async () => {
    const up = (await upload(a, "Izin Usaha NIB.pdf", pdf("nib v1")).expect(201)).body;
    expect(up).toMatchObject({ fileName: "Izin Usaha NIB.pdf", mime: "application/pdf" });
    expect((await upload(a, "salinan.pdf", pdf("nib v1")).expect(201)).body.blobId).toBe(up.blobId);
    await upload(a, "program.pdf", Buffer.from("MZ\x90\x00 executable")).expect(400);
    await upload(a, "gambar.png", pdf("bukan png")).expect(400);
    await upload(a, "skrip.exe", pdf("x")).expect(400);
    await upload(a, "kosong.pdf", Buffer.alloc(0)).expect(400);
    await upload(a, "besar.pdf", Buffer.concat([pdf("x"), Buffer.alloc(26 * 1024 * 1024)])).expect(413);

    const d = (
      await a
        .post("/dms/documents", {
          folderId: legal,
          title: "NIB PT Pemasok",
          kind: "permit",
          tags: ["NIB", "izin"],
          issuedDate: "2026-01-10",
          validUntil: "2026-12-20",
          resModel: "partner",
          resId: partner,
          blobId: up.blobId,
          fileName: up.fileName,
        })
        .expect(201)
    ).body;
    doc = d.id;
    expect(d).toMatchObject({
      number: expect.stringMatching(/^DOC\/\d{4}\/0001$/),
      tags: ["nib", "izin"],
      state: "active",
    });
    expect(d.versions).toHaveLength(1);
  });

  it("versi baru, unduh versi lama, pulihkan versi", async () => {
    const v2 = (await upload(a, "NIB revisi.pdf", pdf("nib v2")).expect(201)).body;
    const d = (
      await a.post(`/dms/documents/${doc}/versions`, { ...v2, note: "Perubahan alamat" }).expect(201)
    ).body;
    expect(d.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await file(a, doc).expect(200)).body.toString()).toContain("nib v2");
    const old = d.versions.find((v: { version: number }) => v.version === 1).id;
    const res = await file(a, doc, `?version=${old}`).expect(200);
    expect(res.body.toString()).toContain("nib v1");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect((await file(a, doc, "?inline=1").expect(200)).headers["content-disposition"]).toContain("inline");
    const restored = (await a.post(`/dms/documents/${doc}/versions/${old}/restore`).expect(201)).body;
    expect(restored.current).toMatchObject({ version: 3, fileName: "Izin Usaha NIB.pdf" });
  });

  it("pencarian, tag, kedaluwarsa, tautan ke kontak", async () => {
    const q = async (s: string) => (await a.get(`/dms/documents?${s}`).expect(200)).body.items.length;
    expect(await q("q=pemasok")).toBe(1);
    expect(await q("q=revisi")).toBe(0); // nama file versi berjalan saja
    expect(await q("tag=NIB")).toBe(1);
    expect(await q("expiring=3650")).toBe(1);
    expect(await q(`resModel=partner&resId=${partner}`)).toBe(1);
    const links = (await a.get(`/links/partner/${partner}`).expect(200)).body;
    expect(JSON.stringify(links)).toContain(doc);
  });

  it("folder terbatas: staf tanpa aturan tidak melihat dokumen; dengan aturan baca tidak bisa ubah", async () => {
    // Folder perusahaan: staf bisa baca & tulis.
    expect((await staf.get("/dms/documents").expect(200)).body.items).toHaveLength(1);
    await staf.put(`/dms/folders/${legal}/access`, { access: "restricted", rules: [] }).expect(403);
    await a.put(`/dms/folders/${legal}/access`, { access: "restricted", rules: [] }).expect(200);
    expect((await staf.get("/dms/documents").expect(200)).body.items).toHaveLength(0);
    await staf.get(`/dms/documents/${doc}`).expect(404);
    await file(staf, doc).expect(404);
    await staf.get(`/activity/dms_document/${doc}`).expect(404);
    expect(
      (await staf.get("/dms/folders").expect(200)).body.map((f: { name: string }) => f.name),
    ).not.toContain("Legal & Perizinan");
    await a
      .put(`/dms/folders/${legal}/access`, {
        access: "restricted",
        rules: [{ userId: stafId, level: "read" }],
      })
      .expect(200);
    expect((await staf.get(`/dms/documents/${doc}`).expect(200)).body.level).toBe("read");
    await staf.patch(`/dms/documents/${doc}`, { folderId: legal, title: "Ubah" }).expect(403);
    const up = (await upload(staf, "x.pdf", pdf("staf")).expect(201)).body;
    await staf.post("/dms/documents", { folderId: legal, title: "Baru", ...up }).expect(403);
    await staf
      .post("/dms/documents", { folderId: sop, title: "SOP Penerimaan Barang", kind: "sop", ...up })
      .expect(201);
  });

  it("tempat sampah, pulihkan, hapus permanen (pengelola), folder berisi tidak bisa dihapus", async () => {
    await a.delete(`/dms/folders/${legal}`).expect(400);
    await a.delete(`/dms/documents/${doc}`).expect(204);
    expect((await a.get("/dms/documents?q=pemasok").expect(200)).body.items).toHaveLength(0);
    expect((await a.get("/dms/documents?trash=1").expect(200)).body.items).toHaveLength(1);
    await a.post(`/dms/documents/${doc}/restore`).expect(201);
    expect((await a.get("/dms/documents?q=pemasok").expect(200)).body.items).toHaveLength(1);
    await a.delete(`/dms/documents/${doc}?purge=1`).expect(400);
    await a.delete(`/dms/documents/${doc}`).expect(204);
    await staf.delete(`/dms/documents/${doc}?purge=1`).expect(403);
    await a.delete(`/dms/documents/${doc}?purge=1`).expect(204);
    await a.get(`/dms/documents/${doc}`).expect(404);
    await a.delete(`/dms/folders/${legal}`).expect(204);
  });

  it("chatter & riwayat aktivitas dokumen", async () => {
    const id = (await a.get("/dms/documents?q=penerimaan").expect(200)).body.items[0].id;
    await a.post(`/activity/dms_document/${id}/comments`, { message: "Mohon ditinjau" }).expect(201);
    const log = (await a.get(`/activity/dms_document/${id}`).expect(200)).body;
    expect(JSON.stringify(log)).toContain("Mohon ditinjau");
  });
});
