import { sql } from "@erp/db";
import { addDays, businessToday } from "@erp/shared";
import type { INestApplication } from "@nestjs/common";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AutomationEngine } from "../src/automation/automation.engine.js";
import { TenantDb } from "../src/common/database.js";
import { createApp, hasDb, signup } from "./helpers.js";

const inDays = (n: number) => addDays(businessToday(), n);

/** Regresi audit bug otomasi & rekrutmen. */
describe.skipIf(!hasDb)("Audit bug: otomasi & rekrutmen", () => {
  let app: INestApplication;
  let engine: AutomationEngine;
  let a: Awaited<ReturnType<typeof signup>>;
  let tenantId = "";
  let companyId = "";
  let me = "";
  let hookServer: Server;
  let hookUrl = "";
  let hookStatus = 200;
  let hookDelay = 0;
  let hooks = 0;

  const query = async (q: ReturnType<typeof sql>) =>
    [...(await app.get(TenantDb).runAs(tenantId, (tx) => tx.execute(q)))] as Record<string, unknown>[];
  const notes = async (text: string) =>
    ((await a.get("/me/notifications").expect(200)).body as { title: string }[]).filter((n) =>
      n.title.includes(text),
    ).length;
  const rule = async (body: object) => (await a.post("/automation-rules", body).expect(201)).body;
  const stop = (id: string) => query(sql`update automation_rules set active = false where id = ${id}`);
  const notify = (title: string) => ({ type: "notify", users: [me], title });

  beforeAll(async () => {
    hookServer = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        hooks++;
        setTimeout(() => res.writeHead(hookStatus).end("x"), hookDelay);
      });
    });
    await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
    app = await createApp();
    await app.listen(0);
    engine = app.get(AutomationEngine);
    a = await signup(app, "bugar");
    const who = (await a.get("/auth/me").expect(200)).body;
    tenantId = who.tenantId;
    companyId = who.activeCompanyId;
    me = who.userId;
    for (const key of ["satu", "dua"])
      await a.post("/custom-fields", { model: "partner", key, label: key, fieldType: "text" }).expect(201);
  });
  afterAll(async () => {
    await app?.close();
    hookServer?.close();
  });

  describe("otomasi", () => {
    it("aturan tanggal yang gagal: hanya aksi gagal yang diulang, berjeda, maksimal 3 kali", async () => {
      await a.post("/employees", { name: "Emp Tanggal", joinDate: businessToday() }).expect(201);
      hookStatus = 500;
      hooks = 0;
      const r = await rule({
        name: "Tanggal",
        model: "employee",
        trigger: "date",
        dateField: "join_date",
        actions: [notify("ULANG {{name}}"), { type: "webhook", url: hookUrl }],
      });
      const back = () =>
        query(
          sql`update automation_runs set created_at = created_at - interval '31 minutes' where rule_id = ${r.id}`,
        );
      await query(sql`update automation_rules set updated_at = now() - interval '1 day' where id = ${r.id}`);
      for (let i = 0; i < 3; i++) await engine.runDue(new Date(), [tenantId]);
      expect(hooks).toBe(1); // masih dalam jeda
      for (let i = 0; i < 4; i++) {
        await back();
        await engine.runDue(new Date(), [tenantId]);
      }
      expect(hooks).toBe(3);
      expect(await notes("ULANG")).toBe(1);
      // Aturan diperbaiki → dicoba lagi, lalu selesai.
      hookStatus = 200;
      await query(sql`update automation_rules set updated_at = now() where id = ${r.id}`);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(1);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(0);
      expect(hooks).toBe(4);
      expect(await notes("ULANG")).toBe(1);
      await stop(r.id);
    });

    it("dua aksi ubah field kustom sama-sama tersimpan; webhook lambat tidak menahan data", async () => {
      const r = await rule({
        name: "Dua field",
        model: "partner",
        trigger: "created",
        actions: [
          { type: "set_field", field: "custom.satu", value: "A" },
          { type: "set_field", field: "custom.dua", value: "{{custom.satu}}B" },
          { type: "webhook", url: hookUrl },
        ],
      });
      const p = (await a.post("/partners", { name: "Mitra", isCustomer: true }).expect(201)).body.id;
      hookDelay = 2500;
      const running = engine.processPending([tenantId]);
      await new Promise((x) => setTimeout(x, 600));
      const start = Date.now();
      await a.patch(`/partners/${p}`, { city: "Bogor" }).expect(200);
      expect(Date.now() - start).toBeLessThan(1500);
      await running;
      hookDelay = 0;
      expect((await a.get(`/partners/${p}`).expect(200)).body.custom).toMatchObject({ satu: "A", dua: "AB" });
      await stop(r.id);
    });

    it("dua proses bersamaan tidak menjalankan aksi dua kali", async () => {
      const r = await rule({
        name: "Ganda",
        model: "partner",
        trigger: "created",
        actions: [notify("GANDA {{name}}")],
      });
      await a.post("/partners", { name: "Mitra ganda", isCustomer: true }).expect(201);
      await Promise.all([engine.processPending([tenantId]), engine.processPending([tenantId])]);
      expect(await notes("GANDA")).toBe(1);
      await stop(r.id);
      const d = await rule({
        name: "Ganda tanggal",
        model: "employee",
        trigger: "date",
        dateField: "join_date",
        actions: [notify("BERSAMA {{name}}")],
      });
      await Promise.all([engine.runDue(new Date(), [tenantId]), engine.runDue(new Date(), [tenantId])]);
      expect(await notes("BERSAMA")).toBe(1);
      await stop(d.id);
    });

    it("jadwal: memindai semua data (> 1.000), uji manual tidak melewatkan jadwal, pengaktifan tidak mengejar", async () => {
      await query(sql`insert into partners (tenant_id, company_id, name, is_customer)
        select ${tenantId}, ${companyId}, 'Massal ' || g, true from generate_series(1, 2100) g`);
      await query(sql`update partners set city = 'SASARAN' where id in (
        (select id from partners order by id limit 1) union (select id from partners order by id desc limit 1))`);
      await query(sql`update automation_events set processed_at = now() where processed_at is null`);
      const body = {
        name: "Jadwal",
        model: "partner",
        trigger: "scheduled",
        frequency: "daily",
        hour: 0,
        conditions: [{ field: "city", op: "eq", value: "SASARAN" }],
        actions: [notify("JADWAL {{name}}")],
      };
      const r = await rule(body);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(0); // baru dibuat: tidak mengejar jadwal lewat
      await query(
        sql`update automation_rules set activated_at = now() - interval '3 days' where id = ${r.id}`,
      );
      expect((await a.post(`/automation-rules/${r.id}/run`, {}).expect(200)).body.executed).toBe(2);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(2);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(0);
      await a.put(`/automation-rules/${r.id}`, { ...body, active: false }).expect(200);
      await query(sql`update automation_rules set activated_at = now() - interval '9 days',
        last_run_at = now() - interval '9 days' where id = ${r.id}`);
      await a.put(`/automation-rules/${r.id}`, body).expect(200);
      expect(await engine.runDue(new Date(), [tenantId])).toBe(0);
      await stop(r.id);
    });
  });

  describe("rekrutmen", () => {
    let reason = "";
    beforeAll(async () => {
      reason = (await a.get("/refuse-reasons").expect(200)).body[0].id;
    });
    const opening = async (name: string, quota = 1) =>
      (await a.post("/job-openings", { name, quota }).expect(201)).body.id as string;
    const apply = async (openingId: string, name: string) =>
      (await a.post("/applicants", { openingId, name }).expect(201)).body.id as string;
    const offer = async (applicant: string, accept = true) => {
      const o = (
        await a
          .post(`/applicants/${applicant}/offers`, {
            body: "Surat rahasia",
            wage: "9000000",
            startDate: inDays(10),
            validUntil: inDays(5),
          })
          .expect(201)
      ).body.id as string;
      await a.post(`/job-offers/${o}/send`).expect(200);
      if (accept) await a.post(`/job-offers/${o}/accept`).expect(200);
      return o;
    };
    const refuse = (applicant: string) =>
      a.post(`/applicants/${applicant}/stage`, { stage: "refused", refuseReasonId: reason }).expect(200);
    const states = async (applicant: string) =>
      (await a.get(`/applicants/${applicant}/offers`).expect(200)).body.map(
        (o: { state: string }) => o.state,
      );

    it("penerimaan bersamaan tidak melewati kuota; kuota tidak bisa di bawah yang diterima", async () => {
      const o = await opening("Kuota");
      const people = [await apply(o, "A"), await apply(o, "B"), await apply(o, "C")];
      for (const p of people) await offer(p);
      const res = await Promise.all(people.map((p) => a.post(`/applicants/${p}/hire`, {})));
      expect(res.map((r) => r.status).sort()).toEqual([200, 400, 400]);
      await a.patch(`/job-openings/${o}`, { quota: 2, state: "open" }).expect(200);
      const next = people[res.findIndex((r) => r.status === 400)]!;
      await a.post(`/applicants/${next}/hire`, {}).expect(200);
      await a.patch(`/job-openings/${o}`, { quota: 1 }).expect(400);
      // Yang sudah diterima tidak bisa dipindah lowongan atau dijadwalkan wawancara.
      await a.put(`/applicants/${next}`, { openingId: await opening("Lain"), name: "X" }).expect(400);
      await a.post(`/applicants/${next}/interviews`, { scheduledAt: `${inDays(2)}T03:00:00Z` }).expect(400);
    });

    it("lowongan ditutup manual: tanggal tutup tercatat, tidak menerima pelamar, tidak dibuka oleh pembatalan", async () => {
      const o = await opening("Tutup", 3);
      const first = await apply(o, "D");
      const second = await apply(o, "E");
      const accepted = await offer(first);
      await offer(second);
      await a.post(`/applicants/${first}/hire`, {}).expect(200);
      await a.patch(`/job-openings/${o}`, { state: "closed", dateClose: null }).expect(200);
      expect((await a.get(`/job-openings/${o}`).expect(200)).body).toMatchObject({
        state: "closed",
        dateClose: businessToday(),
      });
      await a.post(`/applicants/${second}/hire`, {}).expect(400);
      await a.post(`/job-offers/${accepted}/cancel`).expect(400); // sudah diproses kontraknya
      await a.post(`/applicants/${first}/cancel-hire`).expect(200);
      expect((await a.get(`/job-openings/${o}`).expect(200)).body.state).toBe("closed");
      // Penawaran lama dibatalkan → bisa ditawari ulang.
      await a.post(`/job-offers/${accepted}/cancel`).expect(200);
      await offer(first);
      expect((await states(first)).sort()).toEqual(["accepted", "cancel"]);
    });

    it("lowongan yang tertutup karena kuota dibuka lagi saat penerimaan dibatalkan", async () => {
      const o = await opening("Otomatis");
      const p = await apply(o, "F");
      await offer(p);
      await a.post(`/applicants/${p}/hire`, {}).expect(200);
      expect((await a.get(`/job-openings/${o}`)).body.state).toBe("closed");
      await a.post(`/applicants/${p}/cancel-hire`).expect(200);
      expect((await a.get(`/job-openings/${o}`)).body).toMatchObject({ state: "open", dateClose: null });
    });

    it("menolak pelamar membatalkan penawarannya; terima & tolak bersamaan hanya satu yang berlaku", async () => {
      const o = await opening("Tolak", 3);
      const p = await apply(o, "G");
      const sent = await offer(p, false);
      await refuse(p);
      expect(await states(p)).toEqual(["cancel"]);
      await a.post(`/job-offers/${sent}/accept`).expect(400);
      await a.post(`/applicants/${p}/interviews`, { scheduledAt: `${inDays(2)}T03:00:00Z` }).expect(400);
      const q = await apply(o, "H");
      const both = await offer(q, false);
      const res = await Promise.all([
        a.post(`/job-offers/${both}/accept`),
        a.post(`/job-offers/${both}/decline`, {}),
      ]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
    });

    it("anonimisasi menghapus isi & nilai penawaran (UU PDP)", async () => {
      const p = await apply(await opening("Anonim"), "Rahasiawati");
      await offer(p);
      await a.post(`/applicants/${p}/anonymize`).expect(200);
      expect(await query(sql`select body, wage, state from job_offers where applicant_id = ${p}`)).toEqual([
        { body: "", wage: "0.00", state: "cancel" },
      ]);
    });

    it("FPK: ajukan ganda satu persetujuan; kuota MPP tahan bersamaan; FPK batal tidak menjadi lowongan", async () => {
      const departmentId = (await a.post("/departments", { name: "Dept" }).expect(201)).body.id;
      const jobId = (await a.post("/job-positions", { name: "Posisi" }).expect(201)).body.id;
      const make = async () =>
        (await a.post("/hiring-requests", { departmentId, jobId, quantity: 1, reason: "Perlu" }).expect(201))
          .body.id as string;
      const twice = await make();
      const res = await Promise.all([1, 2].map(() => a.post(`/hiring-requests/${twice}/submit`)));
      expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(await query(sql`select count(*)::int as n from approval_requests`)).toEqual([{ n: 1 }]);

      const cancelled = await make();
      const request = (await a.post(`/hiring-requests/${cancelled}/submit`).expect(200)).body.approvalRequest
        .id;
      await query(sql`update approval_requests set state = 'approved' where id = ${request}`);
      await a.get(`/hiring-requests/${cancelled}`).expect(200);
      await a.post(`/hiring-requests/${cancelled}/cancel`).expect(200);
      await a.post(`/job-openings/from-fpk/${request}`).expect(400);

      const plan = (await a.post("/manpower-plans", { year: 2027, departmentId }).expect(201)).body.id;
      await a
        .put(`/manpower-plans/${plan}`, {
          lines: [
            { jobId, kind: "new", quantity: 1, startMonth: 3, monthlyWage: "9000000", reason: "Tambahan" },
          ],
        })
        .expect(200);
      await query(sql`update manpower_plans set state = 'approved' where id = ${plan}`);
      const line = (await a.get(`/manpower-plans/${plan}`).expect(200)).body.lines.find(
        (l: { kind: string }) => l.kind === "new",
      ).id;
      const fpk = await Promise.all(
        [1, 2].map(() => a.post(`/manpower-plan-lines/${line}/hiring-request`, {})),
      );
      expect(fpk.map((r) => r.status).sort()).toEqual([201, 400]);
    });
  });
});
