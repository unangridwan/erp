import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessToday } from "@erp/shared";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);
const today = businessToday();
const shift = (n: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe.skipIf(!hasDb)("Dokumen: persetujuan, berbagi, pengingat, BI", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string; token: string };
  let rina: Api;
  let folder = "";
  let sop = "";
  let permit = "";

  const http = () => request(app.getHttpServer());
  const newDoc = async (title: string, extra: object = {}) => {
    const up = (
      await http()
        .post(`/dms/upload?name=${encodeURIComponent(`${title}.pdf`)}`)
        .set("Authorization", `Bearer ${a.token}`)
        .set("Content-Type", "application/octet-stream")
        .send(pdf(title))
        .expect(201)
    ).body;
    return (await a.post("/dms/documents", { folderId: folder, title, ...up, ...extra }).expect(201)).body
      .id as string;
  };

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "dmsflow");
    const me = (await a.get("/auth/me")).body;
    const admin = ((await a.get("/roles").expect(200)).body as { id: string; code: string }[]).find(
      (r) => r.code === "admin",
    )!;
    await a
      .post("/users", {
        name: "Rina Direktur",
        email: "rina@example.com",
        password: "rahasia123",
        roleIds: [admin.id],
        companyIds: [me.activeCompanyId],
      })
      .expect(201);
    rina = client(
      app,
      (
        await http()
          .post("/auth/login")
          .send({ tenantSlug: a.slug, email: "rina@example.com", password: "rahasia123" })
          .expect(200)
      ).body.token,
    );
    folder = (await a.post("/dms/folders", { name: "SOP" }).expect(201)).body.id;
  });
  afterAll(() => app?.close());

  it("persetujuan: draf → ajukan (terkunci) → disetujui berlaku; ditolak kembali draf; tarik", async () => {
    sop = await newDoc("SOP Penerimaan Barang", { kind: "sop", state: "draft" });
    expect((await a.get(`/dms/documents/${sop}`).expect(200)).body.state).toBe("draft");
    const sub = (await a.post(`/dms/documents/${sop}/submit`).expect(201)).body;
    expect(sub.state).toBe("in_approval");
    // Terkunci selama menunggu.
    await a.patch(`/dms/documents/${sop}`, { folderId: folder, title: "Ubah" }).expect(400);
    await a.delete(`/dms/documents/${sop}`).expect(400);
    await a.post(`/dms/documents/${sop}/submit`).expect(400);
    const req = (await a.get(`/approval-requests/${sub.approvalRequestId}`).expect(200)).body;
    expect(req.category.code).toBe("DOKUMEN");
    await rina.post(`/approval-requests/${req.id}/approve`, {}).expect(200);
    const ok = (await a.get(`/dms/documents/${sop}`).expect(200)).body;
    expect(ok).toMatchObject({ state: "active", approvedVersionId: ok.current.id });

    // Revisi: ajukan lagi lalu ditolak → draf.
    const again = (await a.post(`/dms/documents/${sop}/submit`).expect(201)).body;
    await rina.post(`/approval-requests/${again.approvalRequestId}/refuse`, { note: "Lengkapi" }).expect(200);
    expect((await a.get(`/dms/documents/${sop}`).expect(200)).body.state).toBe("draft");
    // Tarik pengajuan.
    await a.post(`/dms/documents/${sop}/submit`).expect(201);
    expect((await a.post(`/dms/documents/${sop}/withdraw`).expect(201)).body.state).toBe("draft");
    await a.post(`/dms/documents/${sop}/withdraw`).expect(400);
  });

  it("tautan berbagi: hanya dokumen berlaku; kata sandi, batas unduhan, cabut", async () => {
    await a.post(`/dms/documents/${sop}/shares`, { expiresInDays: 7 }).expect(400); // draf
    permit = await newDoc("Izin Lingkungan", {
      kind: "permit",
      validUntil: shift(10),
      reviewDate: shift(60),
    });
    const s = (
      await a
        .post(`/dms/documents/${permit}/shares`, { expiresInDays: 7, password: "rahasia1", maxDownloads: 1 })
        .expect(201)
    ).body;
    expect(s).toMatchObject({ protected: true, downloads: 0, active: true });
    await a.post(`/dms/documents/${permit}/shares`, { password: "123" }).expect(400);

    const info = (await http().get(`/public/dms/share/${s.token}`).expect(200)).body;
    // Identitas dokumen berkata sandi tidak dibuka sebelum kata sandi benar.
    expect(info).toMatchObject({
      title: null,
      number: null,
      fileName: null,
      size: null,
      protected: true,
      downloadsLeft: 1,
    });
    await http().get("/public/dms/share/bukan-token").expect(404);
    await http().post(`/public/dms/share/${s.token}/download`).send({ password: "salah" }).expect(403);
    const dl = await http()
      .post(`/public/dms/share/${s.token}/download`)
      .send({ password: "rahasia1" })
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((dl.body as Buffer).toString()).toContain("Izin Lingkungan");
    await http().post(`/public/dms/share/${s.token}/download`).send({ password: "rahasia1" }).expect(410);
    expect((await a.get(`/dms/documents/${permit}/shares`).expect(200)).body[0]).toMatchObject({
      downloads: 1,
      active: false,
    });
    expect(dl.headers["content-disposition"]).toContain("Izin Lingkungan.pdf");
    // Tanpa sandi, lalu dicabut → tidak ditemukan.
    const open = (await a.post(`/dms/documents/${permit}/shares`, { expiresInDays: 1 }).expect(201)).body;
    await http().post(`/public/dms/share/${open.token}/download`).send({}).expect(200);
    await a.delete(`/dms/shares/${open.id}`).expect(204);
    await http().get(`/public/dms/share/${open.token}`).expect(404);
    const log = JSON.stringify((await a.get(`/activity/dms_document/${permit}`).expect(200)).body);
    expect(log).toContain("Diunduh lewat tautan berbagi");
  });

  it("pengingat masa berlaku/tinjauan sekali per minggu; peringatan; ringkasan; dataset BI", async () => {
    expect((await a.post("/dms/reminders/run").expect(201)).body.sent).toBe(1);
    expect((await a.post("/dms/reminders/run").expect(201)).body.sent).toBe(0);
    const notes = (await a.get("/me/notifications").expect(200)).body;
    expect(JSON.stringify(notes)).toContain("Izin Lingkungan");

    const preview = (await a.get("/alerts/preview").expect(200)).body as { key: string; matches: number }[];
    expect(preview.find((p) => p.key === "dms_expiring")!.matches).toBe(1);

    expect((await a.get("/dms/summary").expect(200)).body).toMatchObject({
      documents: 2,
      expiringSoon: 1,
      expired: 0,
      drafts: 1,
      inApproval: 0,
    });
    const visuals = (
      await a
        .post("/bi/query", {
          visuals: [
            {
              id: "d",
              type: "table",
              dataset: "dms_documents",
              layout: { x: 0, y: 0, w: 6, h: 4 },
              ignorePeriod: true,
              axis: [{ column: "state" }, { column: "expiry" }],
              values: [{ id: "n", column: "*", fn: "count" }],
            },
          ],
        })
        .expect(200)
    ).body.visuals as { rows: Record<string, unknown>[] }[];
    expect(visuals[0]!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ state: "Berlaku", expiry: "2. ≤ 30 hari", n: 1 }),
        expect.objectContaining({ state: "Draf", expiry: "Tanpa masa berlaku", n: 1 }),
      ]),
    );
  });
});
