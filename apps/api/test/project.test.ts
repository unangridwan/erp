import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

const monday = "2026-12-07";
const day = (n: number) => new Date(Date.parse(`${monday}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe.skipIf(!hasDb)("Proyek, tugas & timesheet", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let budi: Api;
  let sari: Api;
  let viewer: Api;
  let budiUser = "";
  let partner = "";
  let project = "";
  const emp: Record<string, string> = {};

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

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "proj");
    const me = (await a.get("/auth/me")).body;
    const role = async (code: string, permissions: string[]) =>
      (await a.post("/roles", { code, name: code, permissions }).expect(201)).body.id as string;
    const pm = await role("pm", ["project.write", "partner.read"]);
    const staff = await role("staf", []);
    const view = await role("lihat", ["project.read"]);
    const user = async (name: string, email: string, roleId: string) =>
      (
        await a
          .post("/users", {
            name,
            email,
            password: "rahasia123",
            roleIds: [roleId],
            companyIds: [me.activeCompanyId],
          })
          .expect(201)
      ).body.id as string;
    budiUser = await user("Budi PM", "budi@example.com", pm);
    const sariUser = await user("Sari Staf", "sari@example.com", staff);
    await user("Vina Viewer", "vina@example.com", view);
    for (const [k, name, userId, wage] of [
      ["budi", "Budi PM", budiUser, 17300000],
      ["sari", "Sari Staf", sariUser, 8650000],
      ["dodi", "Dodi Luar", null, 7000000],
    ] as const) {
      emp[k] = (
        await a
          .post("/employees", {
            name,
            ...(userId ? { userId } : {}),
            contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage },
          })
          .expect(201)
      ).body.id;
    }
    partner = (await a.post("/partners", { name: "PT Klien", isCustomer: true }).expect(201)).body.id;
    budi = await login("budi@example.com");
    sari = await login("sari@example.com");
    viewer = await login("vina@example.com");
  });
  afterAll(() => app?.close());

  it("proyek: validasi penagihan, kode otomatis, anggota, hak akses", async () => {
    await budi.post("/projects", { name: "Implementasi ERP", billingType: "time_material" }).expect(400);
    await sari.post("/projects", { name: "X" }).expect(403);
    const p = (
      await budi
        .post("/projects", {
          name: "Implementasi ERP",
          partnerId: partner,
          billingType: "time_material",
          billRate: "250000",
          budgetHours: "100",
          budgetCost: "10000000",
          dateStart: "2026-12-01",
        })
        .expect(201)
    ).body;
    project = p.id;
    expect(p.code).toMatch(/^PRJ/);
    expect(p.managerId).toBe(budiUser);
    expect(p.canManage).toBe(true);
    const members = (
      await budi
        .put(`/projects/${project}/members`, {
          members: [
            { employeeId: emp.budi, role: "PM" },
            { employeeId: emp.sari, role: "Konsultan", billRate: "300000" },
          ],
        })
        .expect(200)
    ).body.members;
    expect(members.map((m: { name: string }) => m.name)).toEqual(["Budi PM", "Sari Staf"]);
    expect((await viewer.get("/projects").expect(200)).body).toHaveLength(1);
    await viewer.put(`/projects/${project}/members`, { members: [] }).expect(403);
  });

  it("tugas & kanban: tahap bawaan, pindah ke Selesai menandai selesai", async () => {
    const board = (await budi.get(`/projects/${project}/tasks`).expect(200)).body;
    expect(board.stages.map((s: { name: string }) => s.name)).toEqual([
      "Baru",
      "Dikerjakan",
      "Ditinjau",
      "Selesai",
    ]);
    const t1 = (
      await budi
        .post("/project-tasks", {
          projectId: project,
          name: "Analisis kebutuhan",
          assigneeId: emp.sari,
          estimateHours: "16",
        })
        .expect(201)
    ).body;
    expect(t1.stageId).toBe(board.stages[0].id);
    const done = board.stages.find((s: { isDone: boolean }) => s.isDone).id;
    const moved = (await budi.post(`/project-tasks/${t1.id}/move`, { stageId: done }).expect(200)).body;
    expect(moved.doneAt).toBeTruthy();
    await budi.post(`/project-tasks/${t1.id}/move`, { stageId: board.stages[1].id }).expect(200);
    await budi
      .patch(`/project-tasks/${t1.id}`, { assigneeId: emp.dodi, dateDeadline: "2026-12-20" })
      .expect(200);
    await budi.patch(`/project-tasks/${t1.id}`, { parentId: t1.id }).expect(400);
    await sari.post("/project-tasks", { projectId: project, name: "X" }).expect(403);
  });

  it("timesheet: hanya anggota, isi seminggu, batas 24 jam/hari, ajukan → setujui (bukan milik sendiri), biaya dibekukan", async () => {
    const mine = (await sari.get("/me/timesheet-projects").expect(200)).body;
    expect(mine).toEqual([expect.objectContaining({ id: project })]);
    const task = mine[0].tasks[0].id;
    // Dodi bukan anggota & tak punya akun → tak bisa; project lain tidak boleh.
    await sari
      .put("/me/timesheets/week", {
        weekStart: monday,
        rows: [{ projectId: project, taskId: task, hours: { [day(0)]: 25 } }],
      })
      .expect(400);
    const week = (
      await sari
        .put("/me/timesheets/week", {
          weekStart: monday,
          rows: [
            { projectId: project, taskId: task, hours: { [day(0)]: 8, [day(1)]: 6, [day(2)]: 0 } },
            { projectId: project, hours: { [day(0)]: 2 } },
          ],
        })
        .expect(200)
    ).body;
    expect(week.map((w: { hours: string }) => w.hours).sort()).toEqual(["2.00", "6.00", "8.00"]);
    // Total hari Senin 10 jam; tambahan 15 jam → melebihi 24.
    await sari.post("/me/timesheets", { projectId: project, date: day(0), hours: 15 }).expect(400);
    // Ubah minggu: Selasa jadi 0 → draf dihapus.
    await sari
      .put("/me/timesheets/week", {
        weekStart: monday,
        rows: [{ projectId: project, taskId: task, hours: { [day(0)]: 8, [day(1)]: 0 } }],
      })
      .expect(200);
    expect((await sari.get(`/me/timesheets?from=${monday}&to=${day(6)}`).expect(200)).body).toHaveLength(2);

    expect(
      (await sari.post("/me/timesheets/submit", { from: monday, to: day(6) }).expect(200)).body.count,
    ).toBe(2);
    // Yang sudah diajukan tidak bisa dikurangi lewat isian minggu.
    await sari
      .put("/me/timesheets/week", {
        weekStart: monday,
        rows: [{ projectId: project, taskId: task, hours: { [day(0)]: 4 } }],
      })
      .expect(400);

    // Budi (PM) mengisi timesheet sendiri lalu mengajukan; tidak bisa menyetujui miliknya.
    await budi
      .put("/me/timesheets/week", {
        weekStart: monday,
        rows: [{ projectId: project, hours: { [day(3)]: 3 } }],
      })
      .expect(200);
    await budi.post("/me/timesheets/submit", { from: monday, to: day(6) }).expect(200);
    const queue = (await budi.get("/timesheets/to-approve").expect(200)).body as {
      id: string;
      employeeId: string;
      hours: string;
    }[];
    expect(queue).toHaveLength(3);
    const own = queue.find((q) => q.employeeId === emp.budi)!;
    await budi.post("/timesheets/approve", { ids: [own.id] }).expect(403);
    await viewer.post("/timesheets/approve", { ids: [own.id] }).expect(403);
    const sariIds = queue.filter((q) => q.employeeId === emp.sari).map((q) => q.id);
    await budi.post("/timesheets/approve", { ids: sariIds }).expect(200);
    const approved = (await budi.get(`/timesheets?projectId=${project}&state=approved`).expect(200)).body as {
      hours: string;
      costRate: string;
      costAmount: string;
      billRate: string;
    }[];
    // Upah 8.650.000 ÷ 173 = 50.000/jam; tarif tagih anggota 300.000.
    expect(approved.map((x) => [x.hours, x.costRate, x.costAmount, x.billRate]).sort()).toEqual([
      ["2.00", "50000.00", "100000.00", "300000.00"],
      ["8.00", "50000.00", "400000.00", "300000.00"],
    ]);
    // Admin (project.manage via *) menolak timesheet Budi dengan alasan; Budi bisa mengajukan ulang.
    await a.post("/timesheets/reject", { ids: [own.id], reason: "Salah proyek" }).expect(200);
    expect((await budi.get(`/me/timesheets?from=${monday}&to=${day(6)}`).expect(200)).body[0]).toMatchObject({
      state: "rejected",
      rejectReason: "Salah proyek",
    });
  });

  it("ringkasan proyek: jam per status, biaya, progres anggaran & tugas", async () => {
    const s = (await budi.get(`/projects/${project}/summary`).expect(200)).body;
    expect(s.hours).toMatchObject({ approved: 10, rejected: 3, submitted: 0, total: 10 });
    expect(s.cost).toBe(500000);
    expect(s.progress).toMatchObject({ hoursPct: 10, costPct: 5, tasksPct: 0 });
    expect(s.members.find((m: { name: string }) => m.name === "Sari Staf")).toMatchObject({
      approved: 10,
      cost: 500000,
    });
    expect(s.tasks).toMatchObject({ total: 1, done: 0 });
    // Proyek dengan timesheet tidak bisa dihapus.
    await a.delete(`/projects/${project}`).expect(400);
  });
});
