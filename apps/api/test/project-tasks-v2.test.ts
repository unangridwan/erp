import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
interface BoardTask {
  id: string;
  name: string;
  stageId: string;
  assigneeId: string | null;
  assigneeIds: string[];
  priority: string;
  tags: string[];
  customValues: Record<string, unknown>;
  done: boolean;
  doneAt: string | null;
  blocked: boolean;
  blockedBy: string[];
  checklistTotal: number;
  checklistDone: number;
  sequence: number;
}
interface Board {
  stages: { id: string; name: string; category: string; isDone: boolean; projectId: string | null }[];
  customStages: boolean;
  tasks: BoardTask[];
  fields: { id: string; name: string }[];
  views: { id: string; name: string; shared: boolean }[];
  people: { id: string; name: string }[];
}

describe.skipIf(!hasDb)(
  "Proyek v2: tugas kaya, status per proyek, dependensi, view",
  { timeout: 90_000 },
  () => {
    let app: INestApplication;
    let a: Api & { slug: string };
    let viewer: Api;
    let other: Api;
    let project = "";
    const emp: Record<string, string> = {};
    const board = async (api: Api = a) =>
      (await api.get(`/projects/${project}/tasks`).expect(200)).body as Board;
    const task = async (name: string) => (await board()).tasks.find((t) => t.name === name)!;
    const newTask = async (body: object) =>
      (await a.post("/project-tasks", { projectId: project, ...body }).expect(201)).body as { id: string };

    beforeAll(async () => {
      app = await createApp();
      a = await signup(app, "projv2");
      const me = (await a.get("/auth/me")).body;
      const role = (
        await a.post("/roles", { code: "lihat", name: "Lihat", permissions: ["project.read"] }).expect(201)
      ).body.id as string;
      for (const email of ["vina@example.com", "oki@example.com"])
        await a
          .post("/users", {
            name: email,
            email,
            password: "rahasia123",
            roleIds: [role],
            companyIds: [me.activeCompanyId],
          })
          .expect(201);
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
      viewer = await login("vina@example.com");
      other = await login("oki@example.com");
      for (const name of ["Budi", "Sari", "Tono"])
        emp[name] = (
          await a
            .post("/employees", {
              name,
              contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 8650000 },
            })
            .expect(201)
        ).body.id;
      project = (await a.post("/projects", { name: "Peluncuran Produk" }).expect(201)).body.id;
      await a
        .put(`/projects/${project}/members`, {
          members: [{ employeeId: emp.Budi }, { employeeId: emp.Sari }],
        })
        .expect(200);
    });
    afterAll(() => app?.close());

    it("banyak penanggung jawab, tag & tanggal; edit sebagian tercatat; penanggung jawab utama untuk KPI", async () => {
      const t = await newTask({
        name: "Desain kemasan",
        assigneeIds: [emp.Budi, emp.Sari],
        tags: ["Desain", "desain", "kemasan"],
        dateStart: "2026-12-07",
        dateDeadline: "2026-12-11",
      });
      let row = await task("Desain kemasan");
      expect(row.assigneeIds).toEqual([emp.Budi, emp.Sari]);
      expect(row.assigneeId).toBe(emp.Budi);
      expect(row.tags).toEqual(["Desain", "kemasan"]);
      const b = await board();
      expect(b.people.map((p) => p.name)).toEqual(["Budi", "Sari"]);
      expect(b.stages[0]!.category).toBe("todo");
      expect(row.stageId).toBe(b.stages[0]!.id);

      await a.patch(`/project-tasks/${t.id}`, { priority: "urgent" }).expect(200);
      await a.patch(`/project-tasks/${t.id}`, { assigneeIds: [emp.Sari] }).expect(200);
      row = await task("Desain kemasan");
      expect(row.priority).toBe("urgent");
      expect(row.assigneeId).toBe(emp.Sari);
      expect(row.dateStart ?? (row as unknown as { dateStart: string }).dateStart).toBeTruthy();
      await a.patch(`/project-tasks/${t.id}`, { dateStart: "2026-12-20" }).expect(400);
      await a
        .patch(`/project-tasks/${t.id}`, { assigneeIds: [emp.Tono, "00000000-0000-4000-8000-000000000000"] })
        .expect(400);

      const log = (await a.get(`/activity/project_task/${t.id}`).expect(200)).body as {
        message: string | null;
      }[];
      const text = JSON.stringify(log);
      expect(text).toContain("Prioritas: Normal → Mendesak");
      expect(text).toContain("Penanggung jawab: Sari");

      await viewer.patch(`/project-tasks/${t.id}`, { priority: "low" }).expect(403);

      // Deskripsi berformat (editor Docs): disanitasi, teks polos ikut diisi untuk pencarian/KPI.
      const doc = {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Lingkup" }] },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Lihat " },
              {
                type: "text",
                text: "brief",
                marks: [{ type: "link", attrs: { href: "https://contoh.id" } }],
              },
            ],
          },
        ],
      };
      await a.patch(`/project-tasks/${t.id}`, { descriptionDoc: doc }).expect(200);
      let detail = (await a.get(`/project-tasks/${t.id}`).expect(200)).body as {
        description: string | null;
        descriptionDoc: { content: unknown[] } | null;
      };
      expect(detail.descriptionDoc?.content).toHaveLength(2);
      expect(detail.description).toContain("Lingkup");
      expect(detail.description).toContain("brief");
      await a
        .patch(`/project-tasks/${t.id}`, {
          descriptionDoc: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "x",
                    marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
                  },
                ],
              },
            ],
          },
        })
        .expect(400);
      await a.patch(`/project-tasks/${t.id}`, { descriptionDoc: { type: "script" } }).expect(400);
      // Mengubah lewat teks polos mengosongkan versi berformat.
      await a.patch(`/project-tasks/${t.id}`, { description: "Teks biasa" }).expect(200);
      detail = (await a.get(`/project-tasks/${t.id}`).expect(200)).body;
      expect(detail.descriptionDoc).toBeNull();
      expect(detail.description).toBe("Teks biasa");
    });

    it("field kustom: nilai divalidasi, pilihan yang dihapus dibersihkan, field dihapus", async () => {
      const field = (
        await a
          .post(`/projects/${project}/fields`, {
            name: "Fase",
            fieldType: "select",
            options: [
              { id: "riset", label: "Riset" },
              { id: "produksi", label: "Produksi" },
            ],
          })
          .expect(201)
      ).body as { id: string };
      const money = (
        await a.post(`/projects/${project}/fields`, { name: "Biaya", fieldType: "currency" }).expect(201)
      ).body as { id: string };
      await viewer.post(`/projects/${project}/fields`, { name: "X", fieldType: "text" }).expect(403);
      const t = await newTask({
        name: "Riset pasar",
        customValues: { [field.id]: "riset", [money.id]: "2500000" },
      });
      expect((await task("Riset pasar")).customValues).toEqual({ [field.id]: "riset", [money.id]: 2500000 });
      await a.patch(`/project-tasks/${t.id}`, { customValues: { [field.id]: "tidak-ada" } }).expect(400);
      await a.patch(`/project-tasks/${t.id}`, { customValues: { [money.id]: null } }).expect(200);
      expect((await task("Riset pasar")).customValues).toEqual({ [field.id]: "riset" });

      await a
        .put(`/project-fields/${field.id}`, {
          name: "Fase",
          fieldType: "select",
          options: [{ id: "produksi", label: "Produksi" }],
        })
        .expect(200);
      expect((await task("Riset pasar")).customValues).toEqual({});
      await a.put(`/project-fields/${field.id}`, { name: "Fase", fieldType: "text" }).expect(400);
      await a.patch(`/project-tasks/${t.id}`, { customValues: { [money.id]: 10 } }).expect(200);
      await a.delete(`/project-fields/${money.id}`).expect(204);
      expect((await task("Riset pasar")).customValues).toEqual({});
      expect((await board()).fields.map((f) => f.name)).toEqual(["Fase"]);
    });

    it("dependensi: siklus ditolak, selesai diblokir kecuali dipaksa pengelola; checklist & duplikat", async () => {
      const A = await newTask({ name: "Kontrak pemasok" });
      const B = await newTask({ name: "Produksi batch 1" });
      const C = await newTask({ name: "Distribusi" });
      await a.post(`/project-tasks/${B.id}/dependencies`, { dependsOnId: A.id }).expect(201);
      await a.post(`/project-tasks/${C.id}/dependencies`, { dependsOnId: B.id }).expect(201);
      await a.post(`/project-tasks/${A.id}/dependencies`, { dependsOnId: C.id }).expect(400);
      await a.post(`/project-tasks/${B.id}/dependencies`, { dependsOnId: A.id }).expect(400);
      await a.post(`/project-tasks/${A.id}/dependencies`, { dependsOnId: A.id }).expect(400);

      const b = await board();
      const done = b.stages.find((s) => s.isDone)!;
      expect(b.tasks.find((t) => t.id === B.id)!.blocked).toBe(true);
      const res = await a.post(`/project-tasks/${B.id}/move`, { stageId: done.id }).expect(400);
      expect(JSON.stringify(res.body)).toContain("Kontrak pemasok");
      await a.post(`/project-tasks/${A.id}/move`, { stageId: done.id }).expect(200);
      expect((await task("Kontrak pemasok")).doneAt).toBeTruthy();
      expect((await task("Produksi batch 1")).blocked).toBe(false);
      await a.post(`/project-tasks/${B.id}/move`, { stageId: done.id }).expect(200);
      // C menunggu B (sudah selesai) → boleh; lalu buka lagi A dan paksa selesai tugas lain yang menunggu.
      const D = await newTask({ name: "Iklan" });
      await a.post(`/project-tasks/${D.id}/dependencies`, { dependsOnId: C.id }).expect(201);
      await a.patch(`/project-tasks/${D.id}`, { stageId: done.id, force: true }).expect(200);
      expect((await task("Iklan")).done).toBe(true);

      const detail = (await a.get(`/project-tasks/${C.id}`).expect(200)).body;
      expect(detail.waitingOn.map((d: { name: string }) => d.name)).toEqual(["Produksi batch 1"]);
      expect(detail.blocks.map((d: { name: string }) => d.name)).toEqual(["Iklan"]);
      await a.delete(`/project-tasks/${C.id}/dependencies/${detail.waitingOn[0].id}`).expect(204);

      const i1 = (await a.post(`/project-tasks/${C.id}/checklist`, { name: "Pilih ekspedisi" }).expect(201))
        .body;
      await a.post(`/project-tasks/${C.id}/checklist`, { name: "Kirim sampel", done: true }).expect(201);
      await a.patch(`/project-tasks/checklist/${i1.id}`, { done: true }).expect(200);
      expect((await task("Distribusi")).checklistDone).toBe(2);
      const copy = (await a.post(`/project-tasks/${C.id}/duplicate`).expect(201)).body as {
        id: string;
        name: string;
      };
      expect(copy.name).toBe("Distribusi (salinan)");
      const dup = await task("Distribusi (salinan)");
      expect([dup.checklistTotal, dup.checklistDone]).toEqual([2, 0]);
    });

    it("status per proyek: salin dari bawaan, tugas dipetakan, is_done selaras, status perusahaan tidak berubah", async () => {
      const before = await board();
      expect(before.customStages).toBe(false);
      const [todo, doing, review, done] = before.stages;
      const res = await a
        .put(`/projects/${project}/stages`, {
          stages: [
            { id: todo!.id, name: "Backlog", category: "todo", color: "#94a3b8" },
            { id: doing!.id, name: "Dikerjakan", category: "active", color: "#2563eb" },
            { name: "QA", category: "active", color: "#7c3aed" },
            { id: done!.id, name: "Rilis", category: "done", color: "#16a34a" },
          ],
        })
        .expect(200);
      const after = await board();
      expect(after.customStages).toBe(true);
      expect(after.stages.map((s) => s.name)).toEqual(["Backlog", "Dikerjakan", "QA", "Rilis"]);
      expect(after.stages.every((s) => s.projectId === project)).toBe(true);
      expect(after.stages.find((s) => s.name === "Rilis")!.isDone).toBe(true);
      const ids = new Set(after.stages.map((s) => s.id));
      expect(after.tasks.every((t) => ids.has(t.stageId))).toBe(true);
      expect(after.tasks.find((t) => t.name === "Kontrak pemasok")!.stageId).toBe(res.body[3].id);
      void review;
      const company = (await a.get("/project-stages?limit=100").expect(200)).body;
      const companyNames = (company.items ?? company).map((s: { name: string }) => s.name);
      expect(companyNames).toEqual(["Baru", "Dikerjakan", "Ditinjau", "Selesai"]);
      await viewer.put(`/projects/${project}/stages`, { stages: res.body }).expect(403);

      // Ubah kategori "QA" menjadi selesai → tugas di QA menjadi selesai.
      const qa = after.stages.find((s) => s.name === "QA")!;
      const t = await newTask({ name: "Uji kualitas", stageId: qa.id });
      await a
        .put(`/projects/${project}/stages`, {
          stages: after.stages.map((s) => ({ ...s, category: s.id === qa.id ? "done" : s.category })),
        })
        .expect(200);
      expect((await task("Uji kualitas")).doneAt).toBeTruthy();
      void t;

      await a.delete(`/projects/${project}/stages`).expect(200);
      const reset = await board();
      expect(reset.customStages).toBe(false);
      expect(reset.stages.map((s) => s.name)).toEqual(["Baru", "Dikerjakan", "Ditinjau", "Selesai"]);
      expect(reset.tasks.find((x) => x.name === "Kontrak pemasok")!.done).toBe(true);
      expect(reset.tasks.find((x) => x.name === "Riset pasar")!.done).toBe(false);
    });

    it("massal, urut ulang & view milik sendiri vs bersama", async () => {
      const b = await board();
      const open = b.tasks.filter((t) => !t.done).slice(0, 2);
      await a
        .post("/project-tasks/bulk", {
          ids: open.map((t) => t.id),
          set: { priority: "high", addTags: ["Q1"], addAssigneeIds: [emp.Budi] },
        })
        .expect(200);
      const after = await board();
      for (const t of open) {
        const row = after.tasks.find((x) => x.id === t.id)!;
        expect(row.priority).toBe("high");
        expect(row.tags).toContain("Q1");
        expect(row.assigneeIds).toContain(emp.Budi);
      }
      await a
        .post("/project-tasks/bulk", { ids: open.map((t) => t.id), set: { removeTags: ["q1"] } })
        .expect(200);
      expect((await board()).tasks.find((x) => x.id === open[0]!.id)!.tags).not.toContain("Q1");

      const order = [...open].reverse().map((t) => t.id);
      await a.post("/project-tasks/reorder", { ids: order }).expect(200);
      const seq = (await board()).tasks
        .filter((t) => order.includes(t.id))
        .sort((x, y) => x.sequence - y.sequence);
      expect(seq.map((t) => t.id)).toEqual(order);

      const temp = await newTask({ name: "Sementara" });
      await a.post("/project-tasks/bulk", { ids: [temp.id], action: "delete" }).expect(200);
      expect((await board()).tasks.some((t) => t.name === "Sementara")).toBe(false);

      const mine = (
        await viewer
          .post(`/projects/${project}/views`, {
            name: "Tugas mendesak",
            kind: "list",
            config: { filters: [{ field: "priority", op: "is", value: ["urgent"] }] },
          })
          .expect(201)
      ).body;
      expect(mine.shared).toBe(false);
      await viewer
        .post(`/projects/${project}/views`, { name: "Bersama", kind: "board", shared: true })
        .expect(403);
      await viewer
        .post(`/projects/${project}/views`, {
          name: "X",
          kind: "list",
          config: { filters: [{ field: "nope", op: "is" }] },
        })
        .expect(400);
      const shared = (
        await a
          .post(`/projects/${project}/views`, { name: "Timeline", kind: "gantt", shared: true })
          .expect(201)
      ).body;
      expect((await board(viewer)).views.map((v) => v.name)).toEqual(["Tugas mendesak", "Timeline"]);
      expect((await board(other)).views.map((v) => v.name)).toEqual(["Timeline"]);
      await other.patch(`/project-views/${mine.id}`, { name: "Curi" }).expect(404);
      await viewer.patch(`/project-views/${shared.id}`, { name: "Ubah" }).expect(403);
      await viewer.patch(`/project-views/${mine.id}`, { config: { groupBy: "assignee" } }).expect(200);
      await viewer.delete(`/project-views/${mine.id}`).expect(204);
      await viewer.delete(`/project-views/${shared.id}`).expect(403);
    });
  },
);
