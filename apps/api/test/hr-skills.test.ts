import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

describe.skipIf(!hasDb)("Matriks kompetensi", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let staff: Api;
  let dept = "";
  let job = "";
  const emp: Record<string, string> = {};
  const sk: Record<string, string> = {};

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "skills");
    const me = (await a.get("/auth/me")).body;
    const role = (await a.post("/roles", { code: "staf", name: "Staf", permissions: [] }).expect(201)).body
      .id;
    const userId = (
      await a
        .post("/users", {
          name: "Tono",
          email: "tono@example.com",
          password: "rahasia123",
          roleIds: [role],
          companyIds: [me.activeCompanyId],
        })
        .expect(201)
    ).body.id;
    dept = (await a.post("/departments", { name: "Bengkel" }).expect(201)).body.id;
    job = (await a.post("/job-positions", { name: "Mekanik" }).expect(201)).body.id;
    for (const [k, name, uid] of [
      ["ani", "Ani Mekanik", null],
      ["budi", "Budi Mekanik", null],
      ["tono", "Tono Staf", userId],
    ] as const) {
      emp[k] = (
        await a
          .post("/employees", {
            name,
            joinDate: "2025-01-01",
            departmentId: dept,
            jobId: job,
            ...(uid ? { userId: uid } : {}),
          })
          .expect(201)
      ).body.id;
    }
    staff = client(
      app,
      (
        await request(app.getHttpServer())
          .post("/auth/login")
          .send({ tenantSlug: a.slug, email: "tono@example.com", password: "rahasia123" })
          .expect(200)
      ).body.token,
    );
  });
  afterAll(() => app?.close());

  it("katalog: nama unik, hanya hr.manage, hapus ditolak bila dipakai", async () => {
    for (const [k, name] of [
      ["las", "Pengelasan"],
      ["mesin", "Mesin diesel"],
      ["k3", "K3"],
    ])
      sk[k] = (await a.post("/skills", { name, category: "Teknis" }).expect(201)).body.id;
    await a.post("/skills", { name: "pengelasan" }).expect(400);
    await staff.post("/skills", { name: "X" }).expect(403);
    const tmp = (await a.post("/skills", { name: "Sementara" }).expect(201)).body.id;
    await a.delete(`/skills/${tmp}`).expect(204);
  });

  it("kebutuhan jabatan, tingkat karyawan, gap & matriks", async () => {
    await a
      .put(`/job-positions/${job}/skills`, {
        skills: [
          { skillId: sk.las, level: 3 },
          { skillId: sk.mesin, level: 2 },
        ],
      })
      .expect(200);
    await staff.put(`/job-positions/${job}/skills`, { skills: [] }).expect(403);
    await a.delete(`/skills/${sk.las}`).expect(400);

    const ani = (
      await a
        .put(`/employees/${emp.ani}/skills`, {
          skills: [
            { skillId: sk.las, level: 4 },
            { skillId: sk.mesin, level: 1 },
            { skillId: sk.k3, level: 2 },
          ],
        })
        .expect(200)
    ).body;
    expect(ani.match).toBe(80);
    expect(ani.required.map((r: { name: string; status: string }) => [r.name, r.status])).toEqual([
      ["Mesin diesel", "partial"],
      ["Pengelasan", "met"],
    ]);
    expect(ani.extra).toEqual([expect.objectContaining({ name: "K3", level: 2 })]);

    const matrix = (await a.get(`/skills/matrix?departmentId=${dept}`).expect(200)).body;
    expect(matrix.employees).toHaveLength(3);
    const row = matrix.employees.find((e: { id: string }) => e.id === emp.budi);
    expect(row).toMatchObject({ match: 0, gaps: 2 });
    expect(row.cells[sk.las]).toEqual({ required: 3, level: null, status: "missing" });
    expect(matrix.skills.find((s: { id: string }) => s.id === sk.las)).toMatchObject({
      required: 3,
      met: 1,
      short: 2,
    });
    await staff.get("/skills/matrix").expect(403);

    // Hapus tingkat (null).
    const cleared = (
      await a.put(`/employees/${emp.ani}/skills`, { skills: [{ skillId: sk.k3, level: null }] }).expect(200)
    ).body;
    expect(cleared.extra).toEqual([]);
  });

  it("pelatihan: saran peserta, lulus menaikkan tingkat (tidak menurunkan), portal & hak akses", async () => {
    const t = (
      await a
        .post("/trainings", {
          name: "Las lanjutan",
          dateStart: "2027-03-01",
          dateEnd: "2027-03-03",
          skills: [{ skillId: sk.las, level: 3 }],
        })
        .expect(201)
    ).body;
    expect(t.skills).toEqual([expect.objectContaining({ name: "Pengelasan", level: 3 })]);

    // Ani sudah tingkat 4 → tidak disarankan; Budi & Tono belum punya.
    const sug = (await a.get(`/trainings/${t.id}/suggestions`).expect(200)).body;
    expect(sug.map((s: { name: string }) => s.name).sort()).toEqual(["Budi Mekanik", "Tono Staf"]);
    expect(sug[0].gaps[0]).toMatch(/Pengelasan 0\/3/);

    // Portal: pelatihan disarankan untuk gap saya.
    const mine = (await staff.get("/me/skills").expect(200)).body;
    expect(mine.trainings).toEqual([
      expect.objectContaining({ id: t.id, skills: ["Pengelasan"], enrolled: false }),
    ]);
    await staff.get(`/employees/${emp.ani}/skills`).expect(403);
    await staff.get(`/employees/${emp.tono}/skills`).expect(200);

    await a.post(`/trainings/${t.id}/participants`, { employeeIds: [emp.ani, emp.tono] }).expect(200);
    const parts = (await a.get(`/trainings/${t.id}`).expect(200)).body.participants as {
      id: string;
      employeeId: string;
    }[];
    for (const p of parts)
      await a.put(`/trainings/${t.id}/participants/${p.id}`, { state: "completed" }).expect(200);

    const tono = (await a.get(`/employees/${emp.tono}/skills`).expect(200)).body;
    expect(tono.required.find((r: { name: string }) => r.name === "Pengelasan")).toMatchObject({
      level: 3,
      status: "met",
      source: "training",
      assessedDate: "2027-03-03",
    });
    const ani = (await a.get(`/employees/${emp.ani}/skills`).expect(200)).body;
    expect(ani.required.find((r: { name: string }) => r.name === "Pengelasan")).toMatchObject({
      level: 4,
      source: "manual",
    });
    expect(
      (await a.get(`/trainings/${t.id}/suggestions`).expect(200)).body.map((s: { name: string }) => s.name),
    ).toEqual(["Budi Mekanik"]);
  });
});
