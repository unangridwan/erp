import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessToday } from "@erp/shared";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
const today = businessToday();
const shift = (n: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;
const layout = { x: 0, y: 0, w: 6, h: 4 };

interface RunResult {
  key: string;
  matches: number;
  recipients: number;
  notified: number;
}
const byKey = (rows: RunResult[]) => Object.fromEntries(rows.map((r) => [r.key, r]));

/**
 * D1c: data proyek terbaca di BI (dataset & dashboard bawaan), KPI pribadi (termasuk swalayan tanpa hak modul),
 * peringatan dini, dan Pekerjaan Saya.
 */
describe.skipIf(!hasDb)("Proyek: BI, KPI, peringatan & Pekerjaan Saya", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let pm: Api;
  let staf: Api;
  let me: { userId: string; activeCompanyId: string };
  let project = "";
  let pmId = "";
  let stafId = "";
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
  const addUser = async (code: string, name: string, email: string, permissions: string[]) => {
    const role = (await a.post("/roles", { code, name, permissions }).expect(201)).body.id;
    return (
      await a
        .post("/users", {
          name,
          email,
          password: "rahasia123",
          roleIds: [role],
          companyIds: [me.activeCompanyId],
        })
        .expect(201)
    ).body.id as string;
  };

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "projins");
    me = (await a.get("/auth/me")).body;
    pmId = await addUser("pmx", "Manajer Proyek", "pm@example.com", ["project.manage"]);
    // Staf tanpa hak modul Proyek: tetap bisa mengisi timesheet & melihat KPI-nya sendiri.
    stafId = await addUser("stf", "Staf Lapangan", "staf@example.com", ["sales.read"]);
    pm = await login("pm@example.com");
    staf = await login("staf@example.com");
    emp.admin = (
      await a
        .post("/employees", {
          name: "Admin Konsultan",
          userId: me.userId,
          contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 17300000 },
        })
        .expect(201)
    ).body.id;
    emp.staf = (
      await a
        .post("/employees", {
          name: "Staf Lapangan",
          userId: stafId,
          contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 8650000 },
        })
        .expect(201)
    ).body.id;
    const partner = (await a.post("/partners", { name: "PT Klien", isCustomer: true }).expect(201)).body.id;
    project = (
      await a
        .post("/projects", {
          name: "Implementasi kebun",
          partnerId: partner,
          managerId: pmId,
          billingType: "time_material",
          billRate: "250000",
          budgetCost: "1000000",
          budgetHours: "40",
        })
        .expect(201)
    ).body.id;
    await a
      .put(`/projects/${project}/members`, {
        members: [{ employeeId: emp.admin }, { employeeId: emp.staf }],
      })
      .expect(200);

    // Tugas: staf lewat tenggat (belum selesai); admin satu selesai terlambat, satu selesai tepat waktu.
    const stages = (await a.get("/project-stages").expect(200)).body.items as {
      id: string;
      isDone: boolean;
    }[];
    const done = stages.find((s) => s.isDone)!.id;
    const task = (name: string, assigneeId: string, dateDeadline: string) =>
      a.post("/project-tasks", { projectId: project, name, assigneeId, dateDeadline }).expect(201);
    await task("Survei lahan", emp.staf, shift(-5));
    const late = (await task("Rencana kerja", emp.admin, shift(-3))).body.id;
    const onTime = (await task("Laporan awal", emp.admin, shift(10))).body.id;
    for (const id of [late, onTime]) await a.post(`/project-tasks/${id}/move`, { stageId: done }).expect(200);

    // Timesheet hari ini: admin 8 jam billable + 4 jam non-billable, staf 6 jam.
    await a.post("/me/timesheets", { projectId: project, date: today, hours: 8 }).expect(201);
    await a
      .post("/me/timesheets", { projectId: project, date: today, hours: 4, billable: false })
      .expect(201);
    await staf.post("/me/timesheets", { projectId: project, date: today, hours: 6 }).expect(201);
    await a.post("/me/timesheets/submit", { from: today, to: today }).expect(200);
    await staf.post("/me/timesheets/submit", { from: today, to: today }).expect(200);
  });
  afterAll(() => app?.close());

  it("Pekerjaan Saya: tugas, timesheet minggu ini & yang menunggu persetujuan", async () => {
    const s = (await staf.get("/me/work").expect(200)).body;
    expect(s.projects.tasks).toEqual([expect.objectContaining({ name: "Survei lahan", overdue: true })]);
    expect(s.projects.week).toMatchObject({ submitted: 6, total: 6 });
    expect(s.summary).toMatchObject({ tasks: 1, tasksOverdue: 1, timesheetsToApprove: 0 });
    // Manajer proyek (tanpa data karyawan) melihat semua timesheet diajukan; admin tidak menghitung miliknya.
    expect((await pm.get("/me/work").expect(200)).body.projects).toMatchObject({ tasks: [], toApprove: 3 });
    expect((await a.get("/me/work").expect(200)).body.projects.toApprove).toBe(1);

    const ids = ((await pm.get(`/timesheets?projectId=${project}`).expect(200)).body as { id: string }[]).map(
      (t) => t.id,
    );
    await pm.post("/timesheets/approve", { ids }).expect(200);
    // Tanpa data karyawan & tanpa antrean: bagian proyek tidak ditampilkan.
    expect((await pm.get("/me/work").expect(200)).body.projects).toBeNull();
    expect((await staf.get("/me/work").expect(200)).body.projects.week).toMatchObject({ approved: 6 });
  });

  it("dataset BI timesheet, proyek & tugas sama dengan profitabilitas; dashboard bawaan Proyek", async () => {
    const visuals = (
      await a
        .post("/bi/query", {
          from: monthStart,
          to: shift(31),
          visuals: [
            {
              id: "t",
              type: "table",
              dataset: "timesheets",
              layout,
              axis: [{ column: "employee" }, { column: "billable" }],
              values: [
                { id: "h", column: "hours", fn: "sum" },
                { id: "c", column: "cost", fn: "sum" },
                { id: "b", column: "billValue", fn: "sum" },
              ],
            },
            {
              id: "p",
              type: "table",
              dataset: "projects",
              layout,
              ignorePeriod: true,
              axis: [{ column: "name" }],
              values: [
                { id: "h", column: "hours", fn: "sum" },
                { id: "l", column: "laborCost", fn: "sum" },
                { id: "w", column: "wip", fn: "sum" },
                { id: "u", column: "budgetUsed", fn: "sum" },
              ],
            },
            {
              id: "k",
              type: "table",
              dataset: "project_tasks",
              layout,
              ignorePeriod: true,
              axis: [{ column: "task" }, { column: "onTime" }, { column: "overdue" }],
              values: [{ id: "n", column: "*", fn: "count" }],
            },
          ],
        })
        .expect(200)
    ).body.visuals;
    const [ts, pr, tk] = visuals as { rows: Record<string, unknown>[] }[];
    expect(ts!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ employee: "Admin Konsultan", billable: "Ya", h: 8, c: 800000, b: 2000000 }),
        expect.objectContaining({ employee: "Admin Konsultan", billable: "Tidak", h: 4, c: 400000, b: 0 }),
        expect.objectContaining({ employee: "Staf Lapangan", billable: "Ya", h: 6, c: 300000, b: 1500000 }),
      ]),
    );
    const profit = (await a.get(`/projects/${project}/profitability`).expect(200)).body;
    expect(profit.laborCost).toBe(1500000);
    expect(pr!.rows).toEqual([
      expect.objectContaining({
        name: "Implementasi kebun",
        h: 18,
        l: profit.laborCost,
        w: profit.wip,
        u: 150,
      }),
    ]);
    expect(tk!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ task: "Survei lahan", onTime: "—", overdue: "Ya" }),
        expect.objectContaining({ task: "Rencana kerja", onTime: "Tidak", overdue: "Tidak" }),
        expect.objectContaining({ task: "Laporan awal", onTime: "Ya", overdue: "Tidak" }),
      ]),
    );

    const list = (await a.get("/dashboards").expect(200)).body.builtin as { key: string }[];
    expect(list.map((d) => d.key)).toContain("project");
    const run = (
      await a.post("/bi/query", { builtin: "project", from: monthStart, to: shift(31) }).expect(200)
    ).body.visuals as { id: string; card?: { value: number | null } }[];
    expect(run.length).toBeGreaterThanOrEqual(8);
    // Pengguna tanpa hak Proyek tidak melihat dashboard Proyek.
    expect(
      ((await staf.get("/dashboards").expect(200)).body.builtin as { key: string }[]).map((d) => d.key),
    ).not.toContain("project");
  });

  it("KPI pribadi proyek, juga swalayan untuk karyawan tanpa hak modul", async () => {
    const q = `/me/kpis?from=${monthStart}&to=${today}`;
    const mine = Object.fromEntries(
      ((await a.get(q).expect(200)).body.items as { code: string; value: number | null }[]).map((k) => [
        k.code,
        k.value,
      ]),
    );
    expect(mine["project.hours"]).toBe(12);
    // 8 dari 12 jam disetujui billable.
    expect(mine["project.utilization"]).toBe(66.67);
    expect(mine["project.tasks_on_time"]).toBe(50);

    const own = Object.fromEntries(
      ((await staf.get(q).expect(200)).body.items as { code: string; value: number | null }[]).map((k) => [
        k.code,
        k.value,
      ]),
    );
    expect(own).toMatchObject({ "project.hours": 6, "project.utilization": 100 });
    // Rincian penyusun hanya baris milik sendiri.
    const rows = (await staf.get(`/me/kpis/project.hours/rows?from=${monthStart}&to=${today}`).expect(200))
      .body;
    expect(rows.rows).toHaveLength(1);
    // Data proyek lain tetap tertutup bagi staf.
    await staf.get("/projects").expect(403);
  });

  it("peringatan: anggaran proyek, tugas lewat tenggat, timesheet minggu lalu belum diajukan", async () => {
    const preview = byKey((await a.get("/alerts/preview").expect(200)).body);
    expect(preview.project_budget!.matches).toBe(1);
    expect(preview.project_task_overdue!.matches).toBe(1);
    // Admin & staf adalah anggota proyek berjalan tanpa timesheet diajukan minggu lalu.
    expect(preview.timesheet_missing!.matches).toBe(2);

    for (const key of ["project_budget", "project_task_overdue", "timesheet_missing"])
      await a
        .put(`/alerts/rules/${key}`, {
          active: true,
          params: {},
          recipients: key === "project_budget" ? ["owner"] : ["owner", "manager"],
        })
        .expect(200);
    const run = byKey(
      (
        await a
          .post("/alerts/run", { keys: ["project_budget", "project_task_overdue", "timesheet_missing"] })
          .expect(200)
      ).body,
    );
    // Anggaran → manajer proyek; tugas → penanggung jawab + manajer proyek; timesheet → masing-masing karyawan.
    expect(run.project_budget).toMatchObject({ matches: 1, recipients: 1, notified: 1 });
    expect(run.project_task_overdue).toMatchObject({ matches: 1, recipients: 2, notified: 2 });
    expect(run.timesheet_missing).toMatchObject({ matches: 2, recipients: 2, notified: 2 });

    const pmNotes = (await pm.get("/me/alerts").expect(200)).body as { title: string; body: string }[];
    expect(pmNotes.find((n) => n.title.includes("Anggaran proyek"))!.body).toContain("terpakai 150%");
    const stafNotes = (await staf.get("/me/alerts").expect(200)).body as { title: string }[];
    expect(stafNotes.map((n) => n.title).sort()).toEqual([
      "Peringatan: Timesheet belum diajukan (1)",
      "Peringatan: Tugas proyek lewat tenggat (1)",
    ]);
    // Sekali per orang per aturan per hari.
    const again = byKey(
      (
        await a
          .post("/alerts/run", { keys: ["project_budget", "project_task_overdue", "timesheet_missing"] })
          .expect(200)
      ).body,
    );
    expect(
      again.project_budget!.notified +
        again.project_task_overdue!.notified +
        again.timesheet_missing!.notified,
    ).toBe(0);
  });
});
