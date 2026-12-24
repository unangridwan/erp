import type { INestApplication } from "@nestjs/common";
import { sql, type Db } from "@erp/db";
import { businessToday } from "@erp/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OWNER_DB } from "../src/common/database.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
interface Note {
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
}
interface MyTask {
  id: string;
  name: string;
  bucket: string;
  done: boolean;
  doneStageId: string | null;
}
const day = (n: number) =>
  new Date(Date.parse(`${businessToday()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe.skipIf(!hasDb)(
  "Proyek P3: Tugas Saya, timer, berulang, pengikut, otomasi, template",
  { timeout: 120_000 },
  () => {
    let app: INestApplication;
    let owner: Db;
    let a: Api & { slug: string };
    let budi: Api;
    let sari: Api;
    let budiUser = "";
    let sariUser = "";
    let project = "";
    let other = "";
    const emp: Record<string, string> = {};
    const notes = async (api: Api) => (await api.get("/me/notifications").expect(200)).body as Note[];
    const board = async () =>
      (await a.get(`/projects/${project}/tasks`).expect(200)).body as {
        stages: { id: string; name: string; isDone: boolean }[];
        tasks: {
          id: string;
          name: string;
          stageId: string;
          priority: string;
          dateDeadline: string | null;
          tags: string[];
          assigneeIds: string[];
        }[];
      };
    const newTask = async (body: object, api: Api = a) =>
      (await api.post("/project-tasks", { projectId: project, ...body }).expect(201)).body as { id: string };

    beforeAll(async () => {
      app = await createApp();
      owner = app.get(OWNER_DB);
      a = await signup(app, "projp3");
      const me = (await a.get("/auth/me")).body;
      const role = async (code: string, permissions: string[]) =>
        (await a.post("/roles", { code, name: code, permissions }).expect(201)).body.id as string;
      const pm = await role("pm", ["project.write"]);
      const staff = await role("staf", ["project.read"]);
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
      sariUser = await user("Sari Staf", "sari@example.com", staff);
      for (const [k, name, userId] of [
        ["budi", "Budi PM", budiUser],
        ["sari", "Sari Staf", sariUser],
      ] as const)
        emp[k] = (
          await a
            .post("/employees", {
              name,
              userId,
              contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 8650000 },
            })
            .expect(201)
        ).body.id;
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
      budi = await login("budi@example.com");
      sari = await login("sari@example.com");
      project = (await a.post("/projects", { name: "Operasional Klien", managerId: budiUser }).expect(201))
        .body.id;
      await a
        .put(`/projects/${project}/members`, {
          members: [{ employeeId: emp.budi }, { employeeId: emp.sari }],
        })
        .expect(200);
      other = (await a.post("/projects", { name: "Proyek Lain" }).expect(201)).body.id;
    });
    afterAll(() => app?.close());

    it("Tugas Saya: canEdit per tugas mengikuti hak ubah tanggal", async () => {
      const t = await newTask({ name: "Kalender", assigneeIds: [emp.budi, emp.sari], dateDeadline: day(3) });
      const mine = async (api: Api) =>
        ((await api.get("/me/tasks").expect(200)).body.tasks as { id: string; canEdit: boolean }[]).find(
          (x) => x.id === t.id,
        )!.canEdit;
      expect(await mine(budi)).toBe(true); // project.write
      expect(await mine(sari)).toBe(false); // project.read saja → PATCH juga ditolak
      await sari.patch(`/project-tasks/${t.id}`, { dateDeadline: day(4) }).expect(403);
      await budi.patch(`/project-tasks/${t.id}`, { dateDeadline: day(4) }).expect(200);
      await a.delete(`/project-tasks/${t.id}`).expect(204);
    });

    it("Tugas Saya: kelompok tenggat, checklist milik saya, tandai selesai, tambah cepat", async () => {
      const late = await newTask({
        name: "Laporan terlambat",
        assigneeIds: [emp.sari],
        dateDeadline: day(-2),
      });
      await newTask({ name: "Telepon klien", assigneeIds: [emp.sari], dateDeadline: day(0) });
      await newTask({ name: "Ide tanpa tanggal", assigneeIds: [emp.sari] });
      const budiTask = await newTask({ name: "Proposal", assigneeIds: [emp.budi] });
      await a
        .post(`/project-tasks/${budiTask.id}/checklist`, { name: "Cek harga", assigneeId: emp.sari })
        .expect(201);

      // Sari ditugaskan → ia mengikuti & mendapat notifikasi penugasan.
      expect(
        (await notes(sari)).some((n) => n.kind === "task_assigned" && n.title.includes("Telepon klien")),
      ).toBe(true);

      let mine = (await sari.get("/me/tasks").expect(200)).body as {
        tasks: MyTask[];
        checklist: { name: string }[];
        projects: { id: string }[];
      };
      const bucket = (name: string) => mine.tasks.find((t) => t.name === name)?.bucket;
      expect(bucket("Laporan terlambat")).toBe("overdue");
      expect(bucket("Telepon klien")).toBe("today");
      expect(bucket("Ide tanpa tanggal")).toBe("none");
      expect(bucket("Proposal")).toBe("none"); // lewat checklist milik Sari
      expect(mine.checklist.map((c) => c.name)).toEqual(["Cek harga"]);
      expect(mine.projects.map((p) => p.id)).toEqual([project]);
      // Butir checklist milik sendiri bisa dicentang tanpa project.write; butir orang lain tidak.
      const myItem = (mine.checklist as { id: string; name: string }[])[0]!;
      const otherItem = (
        await a.post(`/project-tasks/${budiTask.id}/checklist`, { name: "Kirim" }).expect(201)
      ).body as { id: string };
      expect(
        (await sari.post(`/me/tasks/checklist/${myItem.id}`, { done: true }).expect(200)).body.done,
      ).toBe(true);
      await sari.post(`/me/tasks/checklist/${otherItem.id}`, { done: true }).expect(403);

      await sari.post(`/me/tasks/${late.id}/complete`, {}).expect(200);
      // Budi bukan penanggung jawab & tidak... punya project.write → boleh; Sari tidak boleh menyelesaikan tugas Budi.
      await sari.post(`/me/tasks/${budiTask.id}/complete`, {}).expect(403);
      mine = (await sari.get("/me/tasks").expect(200)).body;
      expect(mine.tasks.some((t) => t.name === "Laporan terlambat")).toBe(false);
      mine = (await sari.get("/me/tasks?done=1").expect(200)).body;
      expect(mine.tasks.find((t) => t.name === "Laporan terlambat")?.done).toBe(true);

      const quick = (await sari.post("/me/tasks", { projectId: project, name: "Catat keluhan" }).expect(201))
        .body;
      expect(quick.assigneeId).toBe(emp.sari);
      await sari.post("/me/tasks", { projectId: other, name: "Bukan anggota" }).expect(400);
      expect(
        ((await a.get("/me/tasks").expect(200)).body as { employeeId: string | null }).employeeId,
      ).toBeNull();
    });

    it("timer: satu per orang, ganti tugas, berhenti → timesheet draf; > 12 jam wajib isi jam", async () => {
      const t1 = await newTask({ name: "Analisis data", assigneeIds: [emp.sari] });
      const t2 = await newTask({ name: "Rapat internal", assigneeIds: [emp.sari] });
      await a.post(`/me/timer/start/${t1.id}`).expect(400); // admin bukan karyawan
      const started = (await sari.post(`/me/timer/start/${t1.id}`).expect(200)).body;
      expect(started.timer.taskName).toBe("Analisis data");
      await owner.execute(sql`update project_timers set started_at = now() - interval '100 minutes'`);
      const switched = (await sari.post(`/me/timer/start/${t2.id}`).expect(200)).body;
      expect(Number(switched.stopped.hours)).toBe(1.75);
      expect(switched.stopped.state).toBe("draft");
      expect(switched.stopped.taskId).toBe(t1.id);
      expect(
        ((await sari.get("/me/timer").expect(200)).body as { timer: { taskId: string } }).timer.taskId,
      ).toBe(t2.id);

      await owner.execute(sql`update project_timers set started_at = now() - interval '13 hours'`);
      await sari.post("/me/timer/stop", {}).expect(400);
      expect(((await sari.get("/me/timer").expect(200)).body as { timer: unknown }).timer).not.toBeNull();
      const stopped = (
        await sari.post("/me/timer/stop", { hours: 2, description: "Rapat mingguan" }).expect(200)
      ).body;
      expect(Number(stopped.timesheet.hours)).toBe(2);
      expect(stopped.timesheet.description).toBe("Rapat mingguan");
      expect(((await sari.get("/me/timer").expect(200)).body as { timer: unknown }).timer).toBeNull();
      await sari.post("/me/timer/stop", {}).expect(404);
      // Buang timer tanpa timesheet.
      await sari.post(`/me/timer/start/${t1.id}`).expect(200);
      expect((await sari.post("/me/timer/stop", { discard: true }).expect(200)).body.timesheet).toBeNull();
    });

    it("tugas berulang: selesai → kejadian berikutnya dengan checklist direset; batas jumlah", async () => {
      const b = await board();
      const done = b.stages.find((s) => s.isDone)!;
      const t = await newTask({
        name: "Laporan mingguan",
        assigneeIds: [emp.sari],
        dateStart: "2026-12-07",
        dateDeadline: "2026-12-08",
      });
      await a
        .patch(`/project-tasks/${t.id}`, { recurrence: { freq: "weekly", interval: 9, weekdays: [9] } })
        .expect(400);
      await a.patch(`/project-tasks/${t.id}`, { recurrence: { freq: "weekly", count: 2 } }).expect(200);
      await a.post(`/project-tasks/${t.id}/checklist`, { name: "Kirim ke klien", done: true }).expect(201);
      await a.patch(`/project-tasks/${t.id}`, { stageId: done.id }).expect(200);
      let rows = (await board()).tasks.filter((x) => x.name === "Laporan mingguan");
      expect(rows).toHaveLength(2);
      const next = rows.find((x) => x.id !== t.id)!;
      expect(next.dateDeadline).toBe("2026-12-15");
      expect(next.assigneeIds).toEqual([emp.sari]);
      const detail = (await a.get(`/project-tasks/${next.id}`).expect(200)).body as {
        checklist: { name: string; done: boolean }[];
        recurrence: { freq: string } | null;
      };
      expect(detail.checklist).toEqual([expect.objectContaining({ name: "Kirim ke klien", done: false })]);
      expect(detail.recurrence?.freq).toBe("weekly");
      // Membuka lagi & menutup tugas lama tidak menggandakan.
      await a.patch(`/project-tasks/${t.id}`, { stageId: b.stages[0]!.id }).expect(200);
      await a.patch(`/project-tasks/${t.id}`, { stageId: done.id }).expect(200);
      // Kejadian kedua = batas (count 2): menyelesaikannya tidak membuat yang ketiga.
      await a.patch(`/project-tasks/${next.id}`, { stageId: done.id }).expect(200);
      rows = (await board()).tasks.filter((x) => x.name === "Laporan mingguan");
      expect(rows).toHaveLength(2);
    });

    it("pengikut: status berubah & komentar memberi tahu pengikut; ikuti/berhenti", async () => {
      const t = await newTask({ name: "Kontrak vendor", assigneeIds: [emp.budi] }, budi);
      const w = (await sari.get(`/project-tasks/${t.id}/watchers`).expect(200)).body as {
        watching: boolean;
        users: { id: string }[];
      };
      expect(w.watching).toBe(false);
      expect(w.users.map((u) => u.id)).toEqual([budiUser]);
      expect(
        (await sari.put(`/project-tasks/${t.id}/watch`, { watching: true }).expect(200)).body.watching,
      ).toBe(true);
      const b = await board();
      await budi.patch(`/project-tasks/${t.id}`, { stageId: b.stages[1]!.id }).expect(200);
      const n = await notes(sari);
      expect(n.some((x) => x.kind === "task_status" && x.title.startsWith("Kontrak vendor:"))).toBe(true);
      // Komentar admin → pengikut (Budi & Sari) diberi tahu; admin jadi pengikut.
      await a
        .post(`/activity/project_task/${t.id}/comments`, { message: "Draf sudah dikirim", mentions: [] })
        .expect(201);
      expect((await notes(budi)).some((x) => x.kind === "comment" && x.body === "Draf sudah dikirim")).toBe(
        true,
      );
      expect((await a.get(`/project-tasks/${t.id}/watchers`).expect(200)).body.watching).toBe(true);
      expect(
        (await sari.put(`/project-tasks/${t.id}/watch`, { watching: false }).expect(200)).body.watching,
      ).toBe(false);
    });

    it("otomasi: status → tugaskan & notifikasi; checklist selesai → status; lewat tenggat sekali", async () => {
      const b = await board();
      const review = b.stages.find((s) => s.name === "Ditinjau")!;
      const done = b.stages.find((s) => s.isDone)!;
      await sari
        .post(`/projects/${project}/automations`, {
          name: "x",
          trigger: { type: "task_created" },
          actions: [{ type: "set_priority", priority: "high" }],
        })
        .expect(403);
      await a
        .post(`/projects/${project}/automations`, {
          name: "Salah",
          trigger: { type: "task_created" },
          actions: [{ type: "set_status", stageId: "00000000-0000-4000-8000-000000000000" }],
        })
        .expect(400);
      await budi
        .post(`/projects/${project}/automations`, {
          name: "Tinjauan ke manajer",
          trigger: { type: "status_changed", stageId: review.id },
          actions: [
            { type: "assign", employeeIds: [emp.budi], mode: "add" },
            { type: "notify", to: ["manager"], message: "Ada tugas yang perlu ditinjau" },
          ],
        })
        .expect(201);
      await a
        .post(`/projects/${project}/automations`, {
          name: "Checklist beres → selesai",
          trigger: { type: "checklist_completed" },
          actions: [{ type: "set_status", stageId: done.id }],
        })
        .expect(201);
      const lateRule = (
        await a
          .post(`/projects/${project}/automations`, {
            name: "Terlambat → mendesak",
            trigger: { type: "due_passed" },
            conditions: { tags: ["klien"] },
            actions: [
              { type: "set_priority", priority: "urgent" },
              { type: "add_tags", tags: ["eskalasi"] },
            ],
          })
          .expect(201)
      ).body as { id: string };

      const t = await newTask({ name: "Desain brosur", assigneeIds: [emp.sari] });
      await a.patch(`/project-tasks/${t.id}`, { stageId: review.id }).expect(200);
      let row = (await board()).tasks.find((x) => x.id === t.id)!;
      expect(row.assigneeIds).toEqual([emp.sari, emp.budi]);
      expect(
        (await notes(budi)).some(
          (n) => n.kind === "task_automation" && n.body === "Ada tugas yang perlu ditinjau",
        ),
      ).toBe(true);
      const log = JSON.stringify((await a.get(`/activity/project_task/${t.id}`).expect(200)).body);
      expect(log).toContain('Otomasi \\"Tinjauan ke manajer\\" dijalankan');

      const item = (await a.post(`/project-tasks/${t.id}/checklist`, { name: "Cetak contoh" }).expect(201))
        .body;
      await a.patch(`/project-tasks/checklist/${item.id}`, { done: true }).expect(200);
      row = (await board()).tasks.find((x) => x.id === t.id)!;
      expect(row.stageId).toBe(done.id);

      const late = await newTask({ name: "Tagihan klien", tags: ["Klien"], dateDeadline: day(-1) });
      await newTask({ name: "Internal telat", dateDeadline: day(-1) });
      await sari.post("/projects/reminders/run").expect(403);
      const run1 = (await a.post("/projects/reminders/run").expect(200)).body;
      expect(run1.automations).toBeGreaterThanOrEqual(1);
      row = (await board()).tasks.find((x) => x.id === late.id)!;
      expect(row.priority).toBe("urgent");
      expect(row.tags).toEqual(["Klien", "eskalasi"]);
      expect((await board()).tasks.find((x) => x.name === "Internal telat")!.priority).toBe("normal");
      await a.patch(`/project-tasks/${late.id}`, { priority: "low" }).expect(200);
      await a.post("/projects/reminders/run").expect(200);
      expect((await board()).tasks.find((x) => x.id === late.id)!.priority).toBe("low");
      const rules = (await a.get(`/projects/${project}/automations`).expect(200)).body as {
        rules: { id: string; runCount: number }[];
      };
      expect(rules.rules.find((r) => r.id === lateRule.id)!.runCount).toBe(1);
      await sari.delete(`/project-automations/${lateRule.id}`).expect(403);
      await a.delete(`/project-automations/${lateRule.id}`).expect(204);
    });

    it("pengingat tenggat besok: penanggung jawab & pengikut, sekali per hari", async () => {
      await newTask({ name: "Kirim penawaran", assigneeIds: [emp.sari], dateDeadline: day(1) });
      await a.post("/projects/reminders/run").expect(200);
      await a.post("/projects/reminders/run").expect(200);
      const due = (await notes(sari)).filter(
        (n) => n.kind === "task_due" && n.title === "Tenggat besok: Kirim penawaran",
      );
      expect(due).toHaveLength(1);
    });

    it("template: bawaan & proyek template disalin dengan tanggal digeser", async () => {
      const list = (await a.get("/projects/templates").expect(200)).body as {
        builtin: { key: string }[];
        projects: unknown[];
      };
      expect(list.builtin.map((t) => t.key)).toContain("client_onboarding");
      const fromBuiltin = (
        await budi
          .post("/projects/from-template", {
            template: "client_onboarding",
            name: "Implementasi PT Maju",
            dateStart: "2027-01-04",
          })
          .expect(201)
      ).body as { id: string; dateEnd: string };
      expect(fromBuiltin.dateEnd).toBe("2027-02-08");
      const nb = (await a.get(`/projects/${fromBuiltin.id}/tasks`).expect(200)).body as {
        tasks: { name: string; dateStart: string; blockedBy: string[]; checklistTotal: number }[];
      };
      expect(nb.tasks).toHaveLength(6);
      const kickoff = nb.tasks.find((t) => t.name === "Rapat kickoff dengan klien")!;
      expect(kickoff.dateStart).toBe("2027-01-04");
      expect(kickoff.checklistTotal).toBe(4);
      expect(nb.tasks.find((t) => t.name === "Go-live & pendampingan")!.blockedBy).toHaveLength(1);
      const pages = (await a.get(`/docs/pages?projectId=${fromBuiltin.id}`).expect(200)).body as {
        title: string;
      }[];
      expect(pages.map((p) => p.title).sort()).toEqual(["Lingkup & kebutuhan", "Notulen kickoff"]);

      // Proyek biasa dijadikan template → disembunyikan dari daftar, lalu disalin.
      const src = (await a.post("/projects", { name: "Audit Gudang", dateStart: "2026-12-01" }).expect(201))
        .body as {
        id: string;
      };
      await a.put(`/projects/${src.id}/members`, { members: [{ employeeId: emp.sari }] }).expect(200);
      const field = (
        await a.post(`/projects/${src.id}/fields`, { name: "Lokasi", fieldType: "text" }).expect(201)
      ).body as { id: string };
      const parent = (
        await a
          .post("/project-tasks", {
            projectId: src.id,
            name: "Hitung stok",
            assigneeIds: [emp.sari],
            dateStart: "2026-12-01",
            dateDeadline: "2026-12-03",
            customValues: { [field.id]: "Gudang A" },
          })
          .expect(201)
      ).body as { id: string };
      const child = (
        await a
          .post("/project-tasks", {
            projectId: src.id,
            parentId: parent.id,
            name: "Rak 1",
            dateDeadline: "2026-12-02",
          })
          .expect(201)
      ).body as { id: string };
      await a.post(`/project-tasks/${child.id}/dependencies`, { dependsOnId: parent.id }).expect(201);
      await a.post("/docs/pages", { title: "SOP audit", projectId: src.id }).expect(201);
      await budi.put(`/projects/${src.id}/template`, { isTemplate: true }).expect(403);
      await a.put(`/projects/${src.id}/template`, { isTemplate: true }).expect(200);
      const regular = (await a.get("/projects").expect(200)).body as { id: string }[];
      expect(regular.some((p) => p.id === src.id)).toBe(false);
      expect(
        ((await a.get("/projects?templates=1").expect(200)).body as { id: string }[]).map((p) => p.id),
      ).toEqual([src.id]);
      await a
        .post("/projects/from-template", { sourceId: project, name: "X", dateStart: "2027-01-01" })
        .expect(400);
      const copy = (
        await a
          .post("/projects/from-template", {
            sourceId: src.id,
            name: "Audit Gudang Q1",
            dateStart: "2027-03-01",
          })
          .expect(201)
      ).body as { id: string; isTemplate: boolean };
      expect(copy.isTemplate).toBe(false);
      const cb = (await a.get(`/projects/${copy.id}/tasks`).expect(200)).body as {
        fields: { id: string }[];
        tasks: {
          id: string;
          name: string;
          parentId: string | null;
          dateStart: string | null;
          dateDeadline: string | null;
          assigneeIds: string[];
          customValues: Record<string, unknown>;
          blockedBy: string[];
        }[];
      };
      const p2 = cb.tasks.find((t) => t.name === "Hitung stok")!;
      const c2 = cb.tasks.find((t) => t.name === "Rak 1")!;
      expect(p2.dateStart).toBe("2027-03-01");
      expect(p2.dateDeadline).toBe("2027-03-03");
      expect(p2.assigneeIds).toEqual([emp.sari]);
      expect(p2.customValues).toEqual({ [cb.fields[0]!.id]: "Gudang A" });
      expect(cb.fields[0]!.id).not.toBe(field.id);
      expect(c2.parentId).toBe(p2.id);
      expect(c2.blockedBy).toEqual([p2.id]);
      expect(
        ((await a.get(`/docs/pages?projectId=${copy.id}`).expect(200)).body as { title: string }[]).map(
          (p) => p.title,
        ),
      ).toEqual(["SOP audit"]);
    });
  },
);
