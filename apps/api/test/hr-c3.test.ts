import type { INestApplication } from "@nestjs/common";
import { eq, schema } from "@erp/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TenantDb } from "../src/common/database.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
interface SlipLine {
  code: string;
  name: string;
  amount: string;
}

describe.skipIf(!hasDb)(
  "Shift massal & rotasi, pinjaman berbunga, aset karyawan",
  { timeout: 60_000 },
  () => {
    let app: INestApplication;
    let a: Api & { slug: string };
    let tenantId = "";
    let staff: Api;
    let dept = "";
    let pagi = "";
    let malam = "";
    const emp: Record<string, string> = {};
    const acc: Record<string, string> = {};

    beforeAll(async () => {
      app = await createApp();
      a = await signup(app, "hrc3");
      const me = (await a.get("/auth/me")).body;
      tenantId = me.tenantId;
      for (const r of (await a.get("/accounts?limit=300").expect(200)).body.items as {
        id: string;
        code: string;
      }[])
        acc[r.code] = r.id;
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
      dept = (await a.post("/departments", { name: "Kebun" }).expect(201)).body.id;
      for (const [k, name, uid] of [
        ["ani", "Ani Kebun", null],
        ["budi", "Budi Kebun", null],
        ["tono", "Tono Staf", userId],
      ] as const) {
        emp[k] = (
          await a
            .post("/employees", {
              name,
              joinDate: "2025-01-01",
              departmentId: k === "tono" ? null : dept,
              ...(uid ? { userId: uid } : {}),
            })
            .expect(201)
        ).body.id;
      }
      const c = (
        await a
          .post("/contracts", { employeeId: emp.tono, wage: "5000000", dateStart: "2025-01-01" })
          .expect(201)
      ).body;
      await a.post(`/contracts/${c.id}/start`).expect(200);
      pagi = (
        await a.post("/work-schedules", { name: "Pagi", startTime: "07:00", endTime: "15:00" }).expect(201)
      ).body.id;
      malam = (
        await a.post("/work-schedules", { name: "Malam", startTime: "23:00", endTime: "07:00" }).expect(201)
      ).body.id;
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

    const assignments = (employeeId: string) =>
      app.get(TenantDb).runAs(tenantId, (tx) =>
        tx
          .select({
            scheduleId: schema.shiftAssignments.scheduleId,
            dateFrom: schema.shiftAssignments.dateFrom,
            dateTo: schema.shiftAssignments.dateTo,
          })
          .from(schema.shiftAssignments)
          .where(eq(schema.shiftAssignments.employeeId, employeeId))
          .orderBy(schema.shiftAssignments.dateFrom),
      );

    it("penugasan shift massal: pola rotasi per departemen, digeser per karyawan, ganti penugasan lama", async () => {
      const body = {
        departmentId: dept,
        pattern: [
          { scheduleId: pagi, days: 2 },
          { scheduleId: malam, days: 2 },
        ],
        dateFrom: "2026-12-01",
        dateTo: "2026-12-06",
        stagger: true,
      };
      await a.post("/shift-assignments/bulk/preview", { ...body, departmentId: null }).expect(400);
      const preview = (await a.post("/shift-assignments/bulk/preview", body).expect(200)).body;
      expect(preview).toMatchObject({ employees: 2, segments: 7 });
      expect(preview.samples[0]).toMatchObject({
        employeeName: "Ani Kebun",
        segments: [
          { scheduleName: "Pagi", dateFrom: "2026-12-01", dateTo: "2026-12-02" },
          { scheduleName: "Malam", dateFrom: "2026-12-03", dateTo: "2026-12-04" },
          { scheduleName: "Pagi", dateFrom: "2026-12-05", dateTo: "2026-12-06" },
        ],
      });
      await staff.post("/shift-assignments/bulk", body).expect(403);
      expect((await a.post("/shift-assignments/bulk", body).expect(201)).body).toMatchObject({
        employees: 2,
        created: 7,
        removed: 0,
      });
      // Budi digeser satu hari: pagi 1 hari, malam 2, pagi 2, malam 1.
      expect(
        (await assignments(emp.budi!)).map((s) => [s.scheduleId === pagi ? "P" : "M", s.dateFrom]),
      ).toEqual([
        ["P", "2026-12-01"],
        ["M", "2026-12-02"],
        ["P", "2026-12-04"],
        ["M", "2026-12-06"],
      ]);
      // Satu jadwal untuk rentang yang sama, mengganti penugasan lama.
      const replaced = (
        await a
          .post("/shift-assignments/bulk", {
            employeeIds: [emp.ani],
            scheduleId: malam,
            dateFrom: "2026-12-01",
            dateTo: "2026-12-06",
            replace: true,
          })
          .expect(201)
      ).body;
      expect(replaced).toMatchObject({ employees: 1, created: 1, removed: 3 });
      expect(await assignments(emp.ani!)).toEqual([
        { scheduleId: malam, dateFrom: "2026-12-01", dateTo: "2026-12-06" },
      ]);
    });

    it("pinjaman berbunga flat: slip memotong pokok + bunga, bunga ke pendapatan bunga, lunas sesuai tenor", async () => {
      await a
        .post("/employee-loans", {
          employeeId: emp.tono,
          name: "Motor",
          principal: "1200000",
          startPeriod: "2026-01",
          interestMethod: "flat",
        })
        .expect(400);
      const loan = (
        await a
          .post("/employee-loans", {
            employeeId: emp.tono,
            name: "Motor",
            principal: "1200000",
            startPeriod: "2026-01",
            interestMethod: "flat",
            interestRate: 12,
            tenorMonths: 3,
          })
          .expect(201)
      ).body;
      expect(loan).toMatchObject({ installment: "412000.00", interestMethod: "flat", tenorMonths: 3 });
      expect(loan.schedule).toHaveLength(3);
      expect(loan.schedule[0]).toMatchObject({ principal: "400000", interest: "12000", payment: "412000" });
      const bank = (await a.get("/journals").expect(200)).body.items.find(
        (j: { code: string }) => j.code === "BNK1",
      ).id;
      await a
        .post(`/employee-loans/${loan.id}/disburse`, { journalId: bank, date: "2025-12-20" })
        .expect(200);

      for (const [i, period] of ["2026-01", "2026-02", "2026-03"].entries()) {
        const run = (await a.post("/payroll-runs", { period, paymentDate: `${period}-28` }).expect(201)).body;
        await a.post(`/payroll-runs/${run.id}/post`).expect(200);
        const posted = (await a.get(`/payroll-runs/${run.id}`).expect(200)).body;
        const slip = posted.payslips.find((p: { employeeId: string }) => p.employeeId === emp.tono);
        const lines = (await a.get(`/payslips/${slip.id}`).expect(200)).body.lines as SlipLine[];
        expect(lines.find((l) => l.code === "LOAN")).toMatchObject({
          name: "Cicilan pokok Motor",
          amount: "-400000.00",
        });
        expect(lines.find((l) => l.code === "LOANINT")).toMatchObject({
          name: "Bunga pinjaman Motor",
          amount: "-12000.00",
        });
        if (i === 0) {
          const entry = (await a.get(`/moves/${posted.accountMoveId}`).expect(200)).body.lines as {
            accountId: string;
            credit: string;
          }[];
          expect(entry.find((l) => l.accountId === acc["4-9200"])?.credit).toBe("12000.00");
          expect(entry.find((l) => l.accountId === acc["1-1800"])?.credit).toBe("400000.00");
        }
      }
      const done = (await a.get(`/employee-loans/${loan.id}`).expect(200)).body;
      expect(done).toMatchObject({ state: "done", paid: "1200000.00", remaining: "0.00" });
      expect(
        done.installments.map((x: { amount: string; interest: string }) => [x.amount, x.interest]),
      ).toEqual([
        ["400000.00", "12000.00"],
        ["400000.00", "12000.00"],
        ["400000.00", "12000.00"],
      ]);
    });

    it("aset karyawan: serah terima, wajib kembali sebelum tugas checklist selesai, tampil di F&F & portal", async () => {
      const asset = (
        await a
          .post("/employee-assets", {
            employeeId: emp.tono,
            name: "Laptop",
            code: "LPT-01",
            issuedDate: "2025-02-01",
            conditionOut: "Baik",
          })
          .expect(201)
      ).body;
      await staff
        .post("/employee-assets", { employeeId: emp.tono, name: "X", issuedDate: "2025-02-01" })
        .expect(403);
      expect((await staff.get("/me/assets").expect(200)).body.map((x: { name: string }) => x.name)).toEqual([
        "Laptop",
      ]);

      const off = (
        await a
          .post(`/employees/${emp.tono}/offboard`, { resignDate: "2026-12-31", resignReason: "resign" })
          .expect(200)
      ).body;
      const fnf = (await a.get(`/employees/${emp.tono}/final-settlement`).expect(200)).body;
      expect(fnf.heldAssets).toEqual([expect.objectContaining({ name: "Laptop", code: "LPT-01" })]);
      const checklist = (await a.get(`/hr-checklists/${off.checklistId}`).expect(200)).body;
      const task = checklist.tasks.find((t: { action: string | null }) => t.action === "return_assets");
      const blocked = await a.post(`/hr-checklists/tasks/${task.id}`, { done: true }).expect(400);
      expect(blocked.body.message).toContain("Laptop");

      await a.post(`/employee-assets/${asset.id}/return`, { date: "2025-01-01" }).expect(400);
      const back = (
        await a
          .post(`/employee-assets/${asset.id}/return`, { date: "2026-12-30", condition: "Lecet" })
          .expect(200)
      ).body;
      expect(back).toMatchObject({ state: "returned", returnedDate: "2026-12-30", conditionIn: "Lecet" });
      await a.post(`/employee-assets/${asset.id}/return`, { date: "2026-12-30" }).expect(400);
      await a.post(`/hr-checklists/tasks/${task.id}`, { done: true }).expect(200);
      expect((await a.get(`/employees/${emp.tono}/final-settlement`).expect(200)).body.heldAssets).toEqual(
        [],
      );
      expect((await a.get(`/employee-assets?employeeId=${emp.tono}`).expect(200)).body).toHaveLength(1);
    });
  },
);
