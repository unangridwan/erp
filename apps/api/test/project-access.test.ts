import type { INestApplication } from "@nestjs/common";
import { sql, type Db } from "@erp/db";
import { businessToday, mondayOf } from "@erp/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OWNER_DB } from "../src/common/database.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
const day = (n: number) =>
  new Date(Date.parse(`${businessToday()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Tiga pengguna: pm (project.write), staf (project.write), tamu internal (project.read). */
describe.skipIf(!hasDb)("Proyek P4: ruang, akses, tamu portal, beban kerja", { timeout: 120_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let budi: Api;
  let sari: Api;
  let rudi: Api;
  let companyId = "";
  const user: Record<string, string> = {};
  const emp: Record<string, string> = {};
  let space = "";
  let secret = "";
  let secretTask = "";
  let secretPage = "";
  let general = "";

  const tree = async (api: Api) =>
    (await api.get("/project-spaces").expect(200)).body as {
      spaces: { id: string; name: string; role: number; isDefault: boolean }[];
      folders: { id: string; name: string }[];
      projects: { id: string; name: string; spaceId: string | null; favorite: boolean }[];
    };
  const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "projp4");
    companyId = (await a.get("/auth/me")).body.activeCompanyId;
    const role = async (code: string, permissions: string[]) =>
      (await a.post("/roles", { code, name: code, permissions }).expect(201)).body.id as string;
    const write = await role("pm", ["project.write", "dms.write"]);
    const read = await role("baca", ["project.read"]);
    for (const [key, name, roleId] of [
      ["budi", "Budi PM", write],
      ["sari", "Sari Staf", write],
      ["rudi", "Rudi Baca", read],
    ] as const) {
      user[key] = (
        await a
          .post("/users", {
            name,
            email: `${key}@example.com`,
            password: "rahasia123",
            roleIds: [roleId],
            companyIds: [companyId],
          })
          .expect(201)
      ).body.id;
      emp[key] = (
        await a
          .post("/employees", {
            name,
            userId: user[key],
            contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 8650000 },
          })
          .expect(201)
      ).body.id;
    }
    const login = async (key: string) =>
      client(
        app,
        (
          await request(app.getHttpServer())
            .post("/auth/login")
            .send({ tenantSlug: a.slug, email: `${key}@example.com`, password: "rahasia123" })
            .expect(200)
        ).body.token,
      );
    [budi, sari, rudi] = [await login("budi"), await login("sari"), await login("rudi")];

    // Budi membuat ruang privat berisi satu proyek, tugas, dan halaman.
    space = (await budi.post("/project-spaces", { name: "Direksi", privacy: "private" }).expect(201)).body.id;
    secret = (await budi.post("/projects", { name: "Akuisisi Rahasia", spaceId: space }).expect(201)).body.id;
    secretTask = (
      await budi.post("/project-tasks", { projectId: secret, name: "Nego harga rahasia" }).expect(201)
    ).body.id;
    secretPage = (await budi.post("/docs/pages", { projectId: secret, title: "Catatan rahasia" }).expect(201))
      .body.id;
    general = (await a.post("/projects", { name: "Operasional" }).expect(201)).body.id;
  });
  afterAll(() => app?.close());

  it("proyek tanpa ruang masuk ruang bawaan Umum; ruang & folder tampil di pohon", async () => {
    const t = await tree(a);
    const umum = t.spaces.find((s) => s.isDefault)!;
    expect(umum.name).toBe("Umum");
    expect(t.projects.find((p) => p.id === general)!.spaceId).toBe(umum.id);
    await a.put(`/project-spaces/${umum.id}`, { name: "Umum", privacy: "private" }).expect(400);
    await a.delete(`/project-spaces/${umum.id}`).expect(400);

    const folder = (await a.post(`/project-spaces/${umum.id}/folders`, { name: "Klien" }).expect(201)).body
      .id;
    await a.post(`/project-spaces/${umum.id}/folders`, { name: "klien" }).expect(400);
    await a.put(`/projects/${general}/location`, { spaceId: umum.id, folderId: folder }).expect(200);
    await a.put(`/projects/${general}/location`, { spaceId: space, folderId: folder }).expect(400); // folder ruang lain
    expect((await a.get(`/projects?folderId=${folder}`).expect(200)).body).toHaveLength(1);
    await a.delete(`/project-spaces/folders/${folder}`).expect(204);
    expect((await a.get(`/projects/${general}`).expect(200)).body).toMatchObject({ folder: null });

    await sari.put(`/projects/${general}/favorite`, { favorite: true }).expect(200);
    expect((await tree(sari)).projects.find((p) => p.id === general)!.favorite).toBe(true);
    expect((await tree(a)).projects.find((p) => p.id === general)!.favorite).toBe(false);
  });

  it("ruang privat: semua pintu 404/kosong untuk bukan anggota, terbuka untuk pemilik & project.manage", async () => {
    const t = await tree(sari);
    expect(names(t.spaces)).toEqual(["Umum"]);
    expect(names(t.projects)).toEqual(["Operasional"]);
    for (const url of [
      `/project-spaces/${space}`,
      `/projects/${secret}`,
      `/projects/${secret}/tasks`,
      `/projects/${secret}/summary`,
      `/projects/${secret}/milestones`,
      `/projects/${secret}/automations`,
      `/projects/${secret}/access`,
      `/projects/workload?spaceId=${space}`,
      `/project-tasks/${secretTask}`,
      `/project-tasks/${secretTask}/watchers`,
      `/project-tasks/${secretTask}/guest-thread`,
      `/docs/pages/${secretPage}`,
      `/docs/pages?projectId=${secret}`,
      `/docs/pages?spaceId=${space}`,
      `/activity/project/${secret}`,
      `/activity/project_task/${secretTask}`,
      `/activity/project_task/${secretTask}/people`,
      `/links/project/${secret}`,
      `/links/project_task/${secretTask}`,
      `/links/doc_page/${secretPage}`,
    ]) {
      await sari.get(url).expect(404);
      await budi.get(url).expect(200);
      await a.get(url).expect(200);
    }
    await sari.patch(`/project-tasks/${secretTask}`, { name: "x" }).expect(404);
    await sari.delete(`/project-tasks/${secretTask}`).expect(404);
    await sari.post(`/activity/project_task/${secretTask}/comments`, { message: "halo" }).expect(404);
    await sari.put(`/projects/${secret}/favorite`, { favorite: true }).expect(404);
    await sari.post("/projects", { name: "Susup", spaceId: space }).expect(404);

    // Daftar & pencarian tidak membocorkan nama.
    for (const url of [
      "/projects?state=all",
      "/project-profitability?state=all",
      "/docs/home",
      "/docs/search?q=rahasia",
      "/docs/mention-search?q=rahasia",
      "/projects/workload",
      "/timesheets",
    ]) {
      expect(JSON.stringify((await sari.get(url).expect(200)).body).toLowerCase()).not.toContain("rahasia");
    }
    expect((await budi.get("/docs/search?q=rahasia").expect(200)).body).toHaveLength(1);
  });

  it("lampiran DMS pada tugas privat ikut tersembunyi", async () => {
    const folder = (await budi.post("/dms/folders", { name: "Berkas" }).expect(201)).body.id;
    const blob = (
      await request(app.getHttpServer())
        .post("/dms/upload?name=nego.txt")
        .set("Authorization", `Bearer ${budi.token}`)
        .set("Content-Type", "application/octet-stream")
        .send(Buffer.from("isi rahasia"))
        .expect(201)
    ).body;
    const doc = (
      await budi
        .post("/dms/documents", {
          folderId: folder,
          title: "Nego",
          ...blob,
          resModel: "project_task",
          resId: secretTask,
        })
        .expect(201)
    ).body.id;
    await budi.get(`/dms/documents/${doc}`).expect(200);
    await a.get(`/dms/documents/${doc}`).expect(200);
    await sari.get(`/dms/documents/${doc}`).expect(404);
    expect((await sari.get("/dms/documents").expect(200)).body.items).toEqual([]);
  });

  it("anggota ruang viewer hanya baca & komentar; editor bisa mengubah; pemilik mengatur anggota", async () => {
    const save = (members: { userId: string; role: string }[]) =>
      budi.put(`/project-spaces/${space}/members`, { members });
    await save([{ userId: user.sari!, role: "viewer" }]).expect(400); // mengunci diri sendiri
    await save([
      { userId: user.budi!, role: "owner" },
      { userId: user.sari!, role: "viewer" },
    ]).expect(200);

    await sari.get(`/projects/${secret}`).expect(200);
    expect((await sari.get(`/projects/${secret}/tasks`).expect(200)).body).toMatchObject({
      canEdit: false,
      canManage: false,
    });
    await sari.post(`/activity/project_task/${secretTask}/comments`, { message: "Setuju" }).expect(201);
    const page = await sari.get(`/docs/pages/${secretPage}`).expect(200);
    expect(page.body).toMatchObject({ canEdit: false, canManage: false });
    const denied = [
      () => sari.patch(`/project-tasks/${secretTask}`, { name: "x" }),
      () => sari.post("/project-tasks", { projectId: secret, name: "x" }),
      () => sari.post(`/project-tasks/${secretTask}/checklist`, { name: "x" }),
      () => sari.post(`/project-tasks/${secretTask}/duplicate`),
      () => sari.post("/project-tasks/bulk", { ids: [secretTask], set: { priority: "high" } }),
      () => sari.post("/project-tasks/reorder", { ids: [secretTask] }),
      () => sari.delete(`/project-tasks/${secretTask}`),
      () => sari.put(`/projects/${secret}`, { name: "x" }),
      () => sari.post(`/projects/${secret}/milestones`, { name: "M1", amount: 1 }),
      () => sari.put(`/projects/${secret}/access`, { privacy: "space", users: [] }),
      () => sari.patch(`/docs/pages/${secretPage}`, { title: "x" }),
      () => sari.post(`/docs/pages/${secretPage}/archive`),
      () => sari.post("/docs/pages", { projectId: secret, title: "x" }),
      () => sari.post(`/project-spaces/${space}/folders`, { name: "x" }),
      () => sari.put(`/project-spaces/${space}/members`, { members: [] }),
    ];
    for (const send of denied) await send().expect(403);

    await save([
      { userId: user.budi!, role: "owner" },
      { userId: user.sari!, role: "editor" },
    ]).expect(200);
    await sari.patch(`/project-tasks/${secretTask}`, { priority: "high" }).expect(200);
    await sari.put(`/projects/${secret}`, { name: "Akuisisi Rahasia", managerId: user.sari }).expect(400);
    await sari.put(`/projects/${secret}/members`, { members: [{ employeeId: emp.rudi }] }).expect(400);
    await sari.put(`/project-spaces/${space}/members`, { members: [] }).expect(403);
    await save([{ userId: user.budi!, role: "owner" }]).expect(200);
    await sari.get(`/projects/${secret}`).expect(404);
  });

  it("proyek privat & akses per orang mengalahkan peran ruang; dibagikan tanpa membocorkan ruangnya", async () => {
    // Privat di ruang terbuka: hilang dari orang lain, kecuali yang diberi akses.
    const p = (await budi.post("/projects", { name: "Kontrak Baru", privacy: "private" }).expect(201)).body
      .id;
    await sari.get(`/projects/${p}`).expect(404);
    await budi
      .put(`/projects/${p}/access`, { privacy: "private", users: [{ userId: user.rudi, role: "viewer" }] })
      .expect(200);
    await rudi.get(`/projects/${p}`).expect(200);
    expect(
      ((await rudi.get("/me/notifications").expect(200)).body as { link: string }[]).map((n) => n.link),
    ).toContain(`/projects/${p}`);

    // Penanggung jawab harus punya akses.
    const task = (await budi.post("/project-tasks", { projectId: p, name: "Tinjau" }).expect(201)).body.id;
    await budi.patch(`/project-tasks/${task}`, { assigneeIds: [emp.sari] }).expect(400);
    await budi.patch(`/project-tasks/${task}`, { assigneeIds: [emp.rudi] }).expect(200);
    // Menyebut orang tanpa akses ditolak; saran sebutan hanya yang punya akses.
    await budi
      .post(`/activity/project_task/${task}/comments`, { message: "cek", mentions: [user.sari] })
      .expect(400);
    const people = (await budi.get(`/activity/project_task/${task}/people`).expect(200)).body as {
      id: string;
    }[];
    expect(people.map((x) => x.id)).toContain(user.rudi);
    expect(people.map((x) => x.id)).not.toContain(user.sari);

    // Pengikut yang aksesnya dicabut tidak diberi tahu lagi, dan tugasnya hilang dari Tugas Saya.
    const mine = async () => names((await rudi.get("/me/tasks").expect(200)).body.tasks);
    expect(await mine()).toContain("Tinjau");
    await budi.put(`/projects/${p}/access`, { privacy: "private", users: [] }).expect(200);
    expect(await mine()).not.toContain("Tinjau");
    const count = async () => ((await rudi.get("/me/notifications").expect(200)).body as unknown[]).length;
    const before = await count();
    await budi.post(`/activity/project_task/${task}/comments`, { message: "rahasia internal" }).expect(201);
    expect(await count()).toBe(before);

    // Anggota proyek di ruang privat melihat proyeknya, bukan ruangnya.
    await budi.put(`/projects/${secret}/members`, { members: [{ employeeId: emp.sari }] }).expect(200);
    const t = await tree(sari);
    expect(names(t.spaces)).toEqual(["Umum"]);
    expect(t.projects.find((x) => x.id === secret)).toMatchObject({ spaceId: null });
    expect((await sari.get(`/projects/${secret}`).expect(200)).body.space).toBeNull();
    const row = ((await sari.get("/projects?state=all").expect(200)).body as { id: string }[]).find(
      (x) => x.id === secret,
    );
    expect(row).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain("Direksi");
    // Akses viewer per proyek mengalahkan keanggotaan.
    await budi
      .put(`/projects/${secret}/access`, { privacy: "space", users: [{ userId: user.sari, role: "viewer" }] })
      .expect(200);
    await sari.patch(`/project-tasks/${secretTask}`, { priority: "low" }).expect(403);
    await budi.put(`/projects/${secret}/access`, { privacy: "space", users: [] }).expect(200);
    await budi.put(`/projects/${secret}/members`, { members: [] }).expect(200);
    await sari.get(`/projects/${secret}`).expect(404);
  });

  it("halaman Docs milik ruang mengikuti akses ruang", async () => {
    const page = (await budi.post("/docs/pages", { spaceId: space, title: "Wiki direksi" }).expect(201)).body
      .id;
    await budi.post("/docs/pages", { spaceId: space, projectId: secret, title: "x" }).expect(400);
    expect((await budi.get(`/docs/pages/${page}`).expect(200)).body.space).toMatchObject({ name: "Direksi" });
    expect((await budi.get(`/docs/pages?spaceId=${space}`).expect(200)).body).toHaveLength(1);
    await sari.get(`/docs/pages/${page}`).expect(404);
    expect((await sari.get("/docs/search?q=direksi").expect(200)).body).toEqual([]);
    // Pohon perusahaan tidak memuat halaman ruang.
    expect(
      names(
        (await budi.get("/docs/pages").expect(200)).body.map((p: { title: string }) => ({ name: p.title })),
      ),
    ).not.toContain("Wiki direksi");
    await budi.delete(`/project-spaces/${space}`).expect(400); // masih berisi
  });

  it("tamu portal: hanya proyek & tugas yang dibagikan, percakapan terpisah dari komentar internal", async () => {
    const server = app.getHttpServer();
    const partner = async (name: string, email: string) =>
      (await a.post("/partners", { name, email, isCustomer: true }).expect(201)).body.id as string;
    const [client1, client2] = [
      await partner("PT Klien", "klien@x.id"),
      await partner("PT Lain", "lain@x.id"),
    ];
    const portal = async (id: string) => {
      const invite = (await a.post(`/partners/${id}/portal-invite`, {}).expect(200)).body;
      const token = decodeURIComponent(invite.inviteUrl.split("#token=")[1]);
      const s = (
        await request(server)
          .post("/portal/auth/accept")
          .send({ token, password: "rahasia-kuat-9" })
          .expect(200)
      ).body;
      const auth = (r: request.Test) => r.set("Authorization", `Bearer ${s.token}`);
      return {
        get: (url: string) => auth(request(server).get(url)),
        post: (url: string, body: object) => auth(request(server).post(url)).send(body),
      };
    };
    const guest = await portal(client1);
    const stranger = await portal(client2);

    const mk = async (name: string) =>
      (await a.post("/project-tasks", { projectId: general, name, dateDeadline: day(5) }).expect(201)).body
        .id;
    const shared = await mk("Uji terima");
    const internal = await mk("Hitung margin internal");
    await a.patch(`/project-tasks/${shared}`, { visibleToGuest: true }).expect(200);
    await a.post(`/projects/${general}/milestones`, { name: "Go-live", amount: 7654321 }).expect(201);
    await a.post(`/activity/project_task/${shared}/comments`, { message: "catatan dapur" }).expect(201);

    expect((await guest.get("/portal/projects").expect(200)).body).toEqual([]);
    await a.post(`/projects/${general}/guests`, { partnerId: client1 }).expect(200);
    expect((await guest.get("/portal/projects").expect(200)).body).toMatchObject([
      { id: general, tasks: 1, tasksDone: 0 },
    ]);
    const detail = (await guest.get(`/portal/projects/${general}`).expect(200)).body;
    expect(names(detail.items)).toEqual(["Uji terima"]);
    expect(names(detail.milestones)).toEqual(["Go-live"]);
    expect(JSON.stringify(detail)).not.toContain("7654321");
    await guest.get(`/portal/project-tasks/${internal}`).expect(404);
    await guest.post(`/portal/project-tasks/${internal}/comments`, { message: "x" }).expect(404);
    await guest.get(`/portal/projects/${secret}`).expect(404);
    for (const url of [`/portal/projects/${general}`, `/portal/project-tasks/${shared}`])
      await stranger.get(url).expect(404);
    await stranger.post(`/portal/project-tasks/${shared}/comments`, { message: "x" }).expect(404);
    // Token portal tidak membuka API internal.
    await guest.get(`/projects/${general}`).expect(401);

    await sari.put(`/project-tasks/${shared}/watch`, { watching: true }).expect(200);
    await guest.post(`/portal/project-tasks/${shared}/comments`, { message: "Kapan mulai?" }).expect(201);
    expect(
      ((await sari.get("/me/notifications").expect(200)).body as { title: string }[]).some((n) =>
        n.title.includes("(pelanggan) berkomentar"),
      ),
    ).toBe(true);
    await a.post(`/project-tasks/${shared}/guest-thread`, { message: "Senin depan" }).expect(200);
    const task = (await guest.get(`/portal/project-tasks/${shared}`).expect(200)).body;
    expect(
      task.messages.map((m: { message: string; fromGuest: boolean }) => [m.message, m.fromGuest]),
    ).toEqual([
      ["Kapan mulai?", true],
      ["Senin depan", false],
    ]);
    await rudi.post(`/project-tasks/${shared}/guest-thread`, { message: "x" }).expect(403);
    await a.post(`/project-tasks/${internal}/guest-thread`, { message: "x" }).expect(400);

    // Lihat saja, disembunyikan lagi, lalu dicabut.
    await a.post(`/projects/${general}/guests`, { partnerId: client1, canComment: false }).expect(200);
    await guest.post(`/portal/project-tasks/${shared}/comments`, { message: "x" }).expect(403);
    await a.patch(`/project-tasks/${shared}`, { visibleToGuest: false }).expect(200);
    await guest.get(`/portal/project-tasks/${shared}`).expect(404);
    await a.post(`/projects/${general}/guests/${client1}/remove`).expect(204);
    await guest.get(`/portal/projects/${general}`).expect(404);
  });

  it("beban kerja: sisa estimasi per orang × minggu vs kapasitas, belum dijadwalkan, ringkasan ruang", async () => {
    const p = (await a.post("/projects", { name: "Beban" }).expect(201)).body.id;
    const next = mondayOf(day(7));
    const plus = (n: number) => new Date(Date.parse(next) + n * 864e5).toISOString().slice(0, 10);
    const mk = (body: object) => a.post("/project-tasks", { projectId: p, ...body }).expect(201);
    await mk({
      name: "Berat",
      assigneeIds: [emp.budi],
      estimateHours: 50,
      dateStart: next,
      dateDeadline: plus(4),
    });
    await mk({
      name: "Berdua",
      assigneeIds: [emp.budi, emp.sari],
      estimateHours: 20,
      dateStart: next,
      dateDeadline: plus(4),
    });
    await mk({ name: "Nanti", assigneeIds: [emp.sari], estimateHours: 8 });
    await mk({ name: "Telat", assigneeIds: [emp.sari], dateDeadline: day(-3) });

    const w = (await a.get("/projects/workload?weeks=3").expect(200)).body;
    expect(w.weeks).toHaveLength(3);
    expect(w.weeks[1].from).toBe(next);
    const person = (key: string) => w.people.find((x: { employeeId: string }) => x.employeeId === emp[key]);
    expect(person("budi").weeks[1].hours).toBe(60);
    expect(person("budi").weeks[1].level).toBe("over");
    expect(person("sari").weeks[1].hours).toBe(10);
    expect(person("sari").unscheduled).toEqual({ tasks: 1, hours: 8 });
    expect(w.tasks.find((t: { name: string }) => t.name === "Telat").overdue).toBe(true);
    expect(w.spaces.find((s: { name: string }) => s.name === "Umum").overdue).toBeGreaterThanOrEqual(1);
    // Kapasitas ≤ 40 jam (hari libur mengurangi).
    expect(person("budi").weeks[1].capacity).toBeLessThanOrEqual(40);
    // Cuti disetujui: sehari penuh mengurangi 8 jam, setengah hari 4 jam; cuti yang belum disetujui tidak dihitung.
    const cap = async () =>
      (await a.get("/projects/workload?weeks=6").expect(200)).body.people.find(
        (x: { employeeId: string }) => x.employeeId === emp.budi,
      ).weeks as { capacity: number }[];
    const base = await cap();
    // Minggu pertama (sesudah minggu ini) tanpa hari libur.
    const wk = base.findIndex((x, i) => i > 0 && x.capacity === 40);
    expect(wk).toBeGreaterThan(0);
    const at = (n: number) =>
      new Date(Date.parse(w.weeks[0].from) + (wk * 7 + n) * 864e5).toISOString().slice(0, 10);
    const type = (await a.get("/leave-types").expect(200)).body as { items?: { id: string }[] } & {
      id: string;
    }[];
    const leaveTypeId = (type.items ?? type)[0]!.id;
    const leave = (from: string, to: string, state: string, half: string | null) =>
      app.get<Db>(OWNER_DB).execute(sql`
        insert into leave_requests (tenant_id, company_id, employee_id, leave_type_id, date_from, date_to, days, state, half_day)
        select tenant_id, company_id, id, ${leaveTypeId}, ${from}, ${to}, 1, ${state}, ${half}
        from employees where id = ${emp.budi}`);
    await leave(at(0), at(0), "approved", null);
    await leave(at(1), at(1), "approved", "am");
    await leave(at(2), at(2), "confirm", null);
    expect((await cap())[wk]!.capacity).toBe(28);
    await a.get("/projects/workload?weeks=99").expect(400);

    // Alihkan tugas ke orang lain → beban ikut pindah.
    const berat = w.tasks.find((t: { name: string }) => t.name === "Berat");
    await a.patch(`/project-tasks/${berat.id}`, { assigneeIds: [emp.sari] }).expect(200);
    const after = (await a.get("/projects/workload?weeks=3").expect(200)).body;
    expect(after.people.find((x: { employeeId: string }) => x.employeeId === emp.sari).weeks[1].hours).toBe(
      60,
    );
  });
});
