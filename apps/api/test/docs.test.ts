import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
interface TreeRow {
  id: string;
  parentId: string | null;
  title: string;
  sequence: number;
  favorite: boolean;
}
interface Note {
  kind: string;
  title: string;
  link: string | null;
}

const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (text: string, ...extra: unknown[]) => ({
  type: "paragraph",
  content: [{ type: "text", text }, ...extra],
});
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("IHDR-gambar-uji"),
]);

describe.skipIf(!hasDb)("Docs/Wiki: halaman, versi, konflik, mention, gambar", { timeout: 90_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let vina: Api;
  let oki: Api;
  let noAccess: Api;
  const ids: Record<string, string> = {};
  let project = "";

  const upload = (who: Api, pageId: string, name: string, data: Buffer) =>
    request(app.getHttpServer())
      .post(`/docs/pages/${pageId}/files?name=${encodeURIComponent(name)}`)
      .set("Authorization", `Bearer ${who.token}`)
      .set("Content-Type", "application/octet-stream")
      .send(data);
  const tree = async (q = "") => (await a.get(`/docs/pages${q}`).expect(200)).body as TreeRow[];

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "docs");
    const me = (await a.get("/auth/me")).body;
    const role = (
      await a.post("/roles", { code: "lihat", name: "Lihat", permissions: ["project.read"] }).expect(201)
    ).body.id as string;
    const role2 = (
      await a.post("/roles", { code: "lain", name: "Lain", permissions: ["partner.read"] }).expect(201)
    ).body.id as string;
    for (const [email, r] of [
      ["vina@example.com", role],
      ["oki@example.com", role],
      ["umi@example.com", role2],
    ] as const) {
      const u = await a
        .post("/users", {
          name: email.split("@")[0],
          email,
          password: "rahasia123",
          roleIds: [r],
          companyIds: [me.activeCompanyId],
        })
        .expect(201);
      ids[email] = u.body.id;
    }
    const login = async (email: string) =>
      client(
        app,
        (
          await request(app.getHttpServer())
            .post("/auth/login")
            .send({ tenantSlug: a.slug, email, password: "rahasia123" })
            .expect(200)
        ).body.token,
      );
    vina = await login("vina@example.com");
    oki = await login("oki@example.com");
    noAccess = await login("umi@example.com");
    project = (await a.post("/projects", { name: "Peluncuran" }).expect(201)).body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("pohon halaman: buat, sub-halaman, template, urutan, pindah, siklus ditolak", async () => {
    const root = (await a.post("/docs/pages", { title: "Wiki Perusahaan", icon: "📚" }).expect(201)).body;
    const sop = (await a.post("/docs/pages", { parentId: root.id, template: "sop" }).expect(201)).body;
    expect(sop.title).toBe("SOP");
    expect(sop.projectId).toBeNull();
    const meet = (
      await vina.post("/docs/pages", { parentId: root.id, template: "meeting", title: "Rapat 1" }).expect(201)
    ).body;
    const proj = (await a.post("/docs/pages", { projectId: project, title: "Brief" }).expect(201)).body;
    ids.root = root.id;
    ids.sop = sop.id;
    ids.meet = meet.id;
    ids.proj = proj.id;

    const company = await tree();
    expect(company.map((p) => p.title)).toEqual(["Wiki Perusahaan", "SOP", "Rapat 1"]);
    expect((await tree(`?projectId=${project}`)).map((p) => p.title)).toEqual(["Brief"]);

    // Halaman proyek tidak bisa jadi induk halaman perusahaan.
    await a.post(`/docs/pages/${ids.sop}/move`, { parentId: proj.id, index: 0 }).expect(400);
    // Siklus: induk tidak bisa dipindah ke dalam anaknya.
    await a.post(`/docs/pages/${root.id}/move`, { parentId: sop.id, index: 0 }).expect(400);
    // Urutkan: Rapat 1 jadi yang pertama.
    await a.post(`/docs/pages/${meet.id}/move`, { parentId: root.id, index: 0 }).expect(200);
    const kids = (await tree()).filter((p) => p.parentId === root.id).sort((x, y) => x.sequence - y.sequence);
    expect(kids.map((p) => p.title)).toEqual(["Rapat 1", "SOP"]);

    const detail = (await a.get(`/docs/pages/${sop.id}`).expect(200)).body;
    expect(detail.crumbs.map((c: { title: string }) => c.title)).toEqual(["Wiki Perusahaan"]);
    expect(detail.contentText).toContain("Langkah-langkah");
    expect((await a.get(`/docs/pages/${root.id}`).expect(200)).body.children).toHaveLength(2);

    // Tanpa project.read: tidak bisa membuka Docs sama sekali.
    await noAccess.get("/docs/pages").expect(403);
    await noAccess.get(`/docs/pages/${root.id}`).expect(403);
  });

  it("simpan otomatis, konflik 409, isi berbahaya ditolak, cari", async () => {
    const p = (await a.get(`/docs/pages/${ids.meet}`).expect(200)).body;
    const saved = (
      await a
        .patch(`/docs/pages/${ids.meet}`, {
          content: doc(para("Keputusan: harga promo Rp 49.000")),
          baseUpdatedAt: p.updatedAt,
        })
        .expect(200)
    ).body;
    // Oki masih memegang versi lama → konflik dengan isi server.
    const conflict = await oki
      .patch(`/docs/pages/${ids.meet}`, { content: doc(para("versi oki")), baseUpdatedAt: p.updatedAt })
      .expect(409);
    expect(conflict.body.page.content.content[0].content[0].text).toContain("harga promo");
    // Dengan base terbaru, Oki bisa menyimpan.
    await oki
      .patch(`/docs/pages/${ids.meet}`, {
        content: doc(para("Keputusan: harga promo Rp 49.000; mulai Senin")),
        baseUpdatedAt: saved.updatedAt,
      })
      .expect(200);

    const bad = await a
      .patch(`/docs/pages/${ids.meet}`, {
        content: doc({
          type: "paragraph",
          content: [
            { type: "text", text: "klik", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] },
          ],
        }),
      })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain("Tautan tidak aman");
    await a.patch(`/docs/pages/${ids.meet}`, { content: doc({ type: "iframe" }) }).expect(400);

    const found = (await a.get("/docs/search?q=promo").expect(200)).body as { id: string; snippet: string }[];
    expect(found.map((f) => f.id)).toEqual([ids.meet]);
    expect(found[0]!.snippet).toContain("harga promo");
    expect((await a.get("/docs/search?q=tidakada").expect(200)).body).toEqual([]);
  });

  it("riwayat versi: simpan manual, pulihkan (isi saat ini ikut disimpan), maksimal 50", async () => {
    await a.post(`/docs/pages/${ids.meet}/versions`).expect(201);
    const versions = (await a.get(`/docs/pages/${ids.meet}/versions`).expect(200)).body as {
      id: string;
      manual: boolean;
    }[];
    expect(versions.some((v) => v.manual)).toBe(true);
    const manual = versions.find((v) => v.manual)!;
    expect(JSON.stringify((await a.get(`/docs/versions/${manual.id}`).expect(200)).body.content)).toContain(
      "mulai Senin",
    );
    await a.patch(`/docs/pages/${ids.meet}`, { content: doc(para("ditimpa")) }).expect(200);
    await a.post(`/docs/versions/${manual.id}/restore`).expect(200);
    const now = (await a.get(`/docs/pages/${ids.meet}`).expect(200)).body;
    expect(now.contentText).toContain("mulai Senin");
    const after = (await a.get(`/docs/pages/${ids.meet}/versions`).expect(200)).body as unknown[];
    expect(after.length).toBe(versions.length + 1);
    for (let i = 0; i < 52; i++) await a.post(`/docs/pages/${ids.meet}/versions`).expect(201);
    expect((await a.get(`/docs/pages/${ids.meet}/versions`).expect(200)).body).toHaveLength(50);
  });

  it("mention: notifikasi sekali per sebutan baru, hanya untuk yang berhak membaca", async () => {
    const mention = (id: string, label: string) => ({ type: "mention", attrs: { id, label, kind: "user" } });
    const vinaId = ids["vina@example.com"]!;
    const umiId = ids["umi@example.com"]!;
    await a
      .patch(`/docs/pages/${ids.sop}`, {
        content: doc(para("Tolong cek ", mention(vinaId, "vina"), mention(umiId, "umi"))),
      })
      .expect(200);
    await a
      .patch(`/docs/pages/${ids.sop}`, { content: doc(para("Tolong cek lagi ", mention(vinaId, "vina"))) })
      .expect(200);
    const notes = (await vina.get("/me/notifications").expect(200)).body as Note[];
    const mine = notes.filter((n) => n.kind === "mention" && n.link === `/docs/${ids.sop}`);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).toContain("SOP");
    // Umi tidak punya project.read → tidak diberi tahu.
    const umiNotes = (await noAccess.get("/me/notifications").expect(200)).body as Note[];
    expect(umiNotes.filter((n) => n.kind === "mention")).toHaveLength(0);

    const sugg = (await a.get("/docs/mention-search?q=vin").expect(200)).body;
    expect(sugg.users.map((u: { label: string }) => u.label)).toEqual(["vina"]);
    expect((await a.get("/docs/mention-search?q=SOP").expect(200)).body.pages[0].id).toBe(ids.sop);
  });

  it("kunci halaman, favorit, arsip & hapus permanen hanya oleh pengelola", async () => {
    // Vina (bukan pembuat, bukan pengelola) tidak bisa mengunci halaman admin.
    await vina.patch(`/docs/pages/${ids.sop}`, { locked: true }).expect(403);
    await a.patch(`/docs/pages/${ids.sop}`, { locked: true }).expect(200);
    await vina.patch(`/docs/pages/${ids.sop}`, { title: "SOP v2" }).expect(403);
    expect((await vina.get(`/docs/pages/${ids.sop}`).expect(200)).body.canEdit).toBe(false);
    await a.patch(`/docs/pages/${ids.sop}`, { locked: false }).expect(200);

    await vina.put(`/docs/pages/${ids.sop}/favorite`).expect(200);
    const home = (await vina.get("/docs/home").expect(200)).body;
    expect(home.favorites.map((f: { id: string }) => f.id)).toEqual([ids.sop]);
    expect((await a.get("/docs/home").expect(200)).body.favorites).toEqual([]);

    await a.post(`/docs/pages/${ids.root}/archive`).expect(200);
    expect(await tree()).toEqual([]);
    expect((await tree("?archived=1")).length).toBe(3);
    await a.patch(`/docs/pages/${ids.sop}`, { title: "x" }).expect(400);
    // Hapus permanen hanya dari arsip & hanya pembuat/pengelola.
    await vina.delete(`/docs/pages/${ids.root}`).expect(403);
    await a.post(`/docs/pages/${ids.sop}/restore`).expect(200);
    const restored = await tree();
    expect(restored.map((p) => [p.title, p.parentId])).toEqual([["SOP", null]]);
    await a.delete(`/docs/pages/${ids.root}`).expect(200);
    await a.get(`/docs/pages/${ids.meet}`).expect(404);
  });

  it("gambar: hanya gambar, akses mengikuti halaman, dipakai di isi", async () => {
    await upload(a, ids.proj, "skrip.svg", Buffer.from("<svg onload='x'/>")).expect(400);
    const f = (await upload(a, ids.proj, "denah.png", PNG).expect(201)).body as { id: string };
    await a
      .patch(`/docs/pages/${ids.proj}`, {
        content: doc({ type: "docImage", attrs: { fileId: f.id, alt: "Denah" } }),
      })
      .expect(200);
    const res = await vina.get(`/docs/files/${f.id}`).expect(200);
    expect(res.headers["content-type"]).toContain("image/png");
    await noAccess.get(`/docs/files/${f.id}`).expect(403);
    // Duplikat halaman menyalin isi (gambar tetap terbaca).
    const copy = (await a.post(`/docs/pages/${ids.proj}/duplicate`).expect(201)).body;
    expect(copy.title).toBe("Brief (salinan)");
    expect(copy.projectId).toBe(project);
  });

  it("komentar halaman & tautan dokumen", async () => {
    await vina
      .post(`/activity/doc_page/${ids.proj}/comments`, { message: "Siap ditinjau", mentions: [] })
      .expect(201);
    const log = (await a.get(`/activity/doc_page/${ids.proj}`).expect(200)).body as { message: string }[];
    expect(log.some((l) => l.message === "Siap ditinjau")).toBe(true);
    await a.get(`/links/doc_page/${ids.proj}`).expect(200);
  });
});
