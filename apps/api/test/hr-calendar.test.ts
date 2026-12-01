import type { INestApplication } from "@nestjs/common";
import { businessToday } from "@erp/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HrReminderService } from "../src/hr/recruitment.module.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

const today = businessToday();
const year = Number(today.slice(0, 4));
const md = today.slice(5);
// 29 Feb tidak dipakai sebagai tanggal uji agar tahun lahir/bergabung selalu valid.
const safeMd = md === "02-29" ? "02-28" : md;
const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe.skipIf(!hasDb)(
  "Kalender perusahaan, ulang tahun & masa kerja, laporan SDM grup",
  { timeout: 60_000 },
  () => {
    let app: INestApplication;
    let a: Api & { slug: string };
    let tenantId = "";
    let hqId = "";
    let subId = "";
    let dept = "";
    let otherDept = "";
    let sari: Api;
    let boss: Api;
    const emp: Record<string, string> = {};

    const login = async (email: string, companyId?: string) =>
      client(
        app,
        (
          await request(app.getHttpServer())
            .post("/auth/login")
            .send({ tenantSlug: a.slug, email, password: "rahasia123" })
            .expect(200)
        ).body.token,
        companyId,
      );

    beforeAll(async () => {
      app = await createApp();
      a = await signup(app, "hrcal");
      const me = (await a.get("/auth/me")).body;
      tenantId = me.tenantId;
      hqId = me.activeCompanyId;
      const staffRole = (await a.post("/roles", { code: "staf", name: "Staf", permissions: [] }).expect(201))
        .body.id;
      const user = async (name: string, email: string) =>
        (
          await a
            .post("/users", { name, email, password: "rahasia123", roleIds: [staffRole], companyIds: [hqId] })
            .expect(201)
        ).body.id as string;
      const sariUser = await user("Sari", "sari@example.com");
      const bossUser = await user("Bos", "bos@example.com");
      dept = (await a.post("/departments", { name: "Produksi" }).expect(201)).body.id;
      otherDept = (await a.post("/departments", { name: "Keuangan" }).expect(201)).body.id;
      emp.boss = (
        await a
          .post("/employees", {
            name: "Bos Produksi",
            joinDate: "2015-03-01",
            departmentId: dept,
            userId: bossUser,
          })
          .expect(201)
      ).body.id;
      emp.sari = (
        await a
          .post("/employees", {
            name: "Sari Ulang Tahun",
            joinDate: `${year - 5}-${safeMd}`,
            birthDate: `1990-${safeMd}`,
            gender: "female",
            departmentId: dept,
            managerId: emp.boss,
            userId: sariUser,
          })
          .expect(201)
      ).body.id;
      sari = await login("sari@example.com");
      boss = await login("bos@example.com");
    });
    afterAll(() => app?.close());

    it("acara perusahaan: hanya hr.manage yang mengelola; acara departemen hanya untuk anggotanya", async () => {
      const body = {
        title: "Rapat umum",
        kind: "meeting",
        dateFrom: today,
        dateTo: today,
        allDay: false,
        timeFrom: "09:00",
        timeTo: "10:00",
        location: "Aula",
      };
      await sari.post("/company-events", body).expect(403);
      await a.post("/company-events", { ...body, dateTo: addDays(today, -1) }).expect(400);
      const ev = (await a.post("/company-events", body).expect(201)).body;
      await a
        .post("/company-events", {
          title: "Tutup buku",
          kind: "deadline",
          dateFrom: today,
          dateTo: today,
          departmentId: otherDept,
        })
        .expect(201);
      await a
        .post("/company-events", {
          title: "Briefing produksi",
          dateFrom: today,
          dateTo: today,
          departmentId: dept,
        })
        .expect(201);

      const mine = (await sari.get("/company-events").expect(200)).body.map(
        (e: { title: string }) => e.title,
      );
      expect(mine).toEqual(expect.arrayContaining(["Rapat umum", "Briefing produksi"]));
      expect(mine).not.toContain("Tutup buku");
      expect((await a.get("/company-events").expect(200)).body).toHaveLength(3);

      await a.put(`/company-events/${ev.id}`, { ...body, title: "Rapat umum Q4" }).expect(200);
      await sari.delete(`/company-events/${ev.id}`).expect(403);
    });

    it("agenda saya: acara, libur, ulang tahun & masa kerja tanpa usia; disembunyikan bila dimatikan", async () => {
      await a
        .post("/public-holidays", { date: addDays(today, 2), name: "Libur Uji", kind: "company" })
        .expect(201);
      const cal = (await boss.get(`/me/calendar?from=${today}&to=${addDays(today, 6)}`).expect(200)).body;
      const kinds = cal.items.map((i: { kind: string; title: string }) => `${i.kind}:${i.title}`);
      expect(kinds).toEqual(
        expect.arrayContaining([
          "meeting:Rapat umum Q4",
          "event:Briefing produksi",
          "holiday:Libur Uji",
          "birthday:Sari Ulang Tahun",
          "anniversary:Sari Ulang Tahun",
        ]),
      );
      const bday = cal.items.find((i: { kind: string }) => i.kind === "birthday");
      expect(bday).toMatchObject({ date: today });
      expect(JSON.stringify(bday)).not.toContain("1990");
      expect(cal.items.find((i: { kind: string }) => i.kind === "anniversary").detail).toBe("5 tahun");
      await sari.get(`/me/calendar?from=${today}&to=${addDays(today, 120)}`).expect(400);

      const settings = (await a.get("/payroll/settings").expect(200)).body;
      await a.put("/payroll/settings", { ...settings, celebrationsVisible: false }).expect(200);
      const hidden = (await boss.get(`/me/calendar?from=${today}&to=${addDays(today, 6)}`).expect(200)).body;
      expect(hidden.celebrations).toBe(false);
      expect(hidden.items.some((i: { kind: string }) => i.kind === "birthday")).toBe(false);
      await a.put("/payroll/settings", { ...settings, celebrationsVisible: true }).expect(200);
    });

    it("pengingat HR memuat ulang tahun & masa kerja; ucapan hari H ke karyawan & atasan sekali sehari", async () => {
      const r = (await a.get("/hr/reminders").expect(200)).body;
      expect(r.birthdays).toEqual([expect.objectContaining({ name: "Sari Ulang Tahun", date: today })]);
      expect(r.anniversaries).toEqual([
        expect.objectContaining({ name: "Sari Ulang Tahun", years: 5, milestone: true }),
      ]);

      const svc = app.get(HrReminderService);
      await svc.runDaily([tenantId]);
      const notes = (await sari.get("/me/notifications").expect(200)).body as { title: string }[];
      expect(notes.map((n) => n.title)).toEqual(
        expect.arrayContaining([
          "Selamat ulang tahun, Sari Ulang Tahun!",
          "Selamat 5 tahun bergabung, Sari Ulang Tahun!",
        ]),
      );
      const bossNotes = (await boss.get("/me/notifications").expect(200)).body as { title: string }[];
      expect(bossNotes.map((n) => n.title)).toEqual(
        expect.arrayContaining(["Hari ini ulang tahun Sari Ulang Tahun"]),
      );
      await svc.runDaily([tenantId]);
      expect(((await sari.get("/me/notifications").expect(200)).body as unknown[]).length).toBe(notes.length);
    });

    it("laporan SDM grup: per perusahaan + total, biaya hanya dengan payroll.read, akses per perusahaan", async () => {
      subId = (
        await a
          .post("/companies", {
            code: "SUB",
            name: "PT Anak SDM",
            entityType: "subsidiary",
            currencyCode: "IDR",
            parentId: hqId,
          })
          .expect(201)
      ).body.id;
      const sub = client(app, a.token, subId);
      for (const [name, joinDate, gender] of [
        ["Anak Satu", "2024-01-10", "male"],
        ["Anak Dua", "2025-06-01", "female"],
      ])
        await sub.post("/employees", { name, joinDate, gender }).expect(201);

      const g = (await a.get(`/hr/analytics/group?year=${year}&companyIds=${hqId},${subId}`).expect(200))
        .body;
      expect(g.companies).toHaveLength(2);
      const sumHead = g.companies.reduce((s: number, c: { headcount: number }) => s + c.headcount, 0);
      expect(g.total.headcount).toBe(sumHead);
      expect(g.companies.find((c: { companyId: string }) => c.companyId === subId)).toMatchObject({
        headcount: 2,
        male: 1,
        female: 1,
        laborCost: 0,
      });
      expect(g.total.female).toBe(2);
      expect(g.months).toHaveLength(12);

      const xlsx = await a.get(`/hr/analytics/group?year=${year}&format=xlsx`).expect(200);
      expect(xlsx.headers["content-type"]).toContain("spreadsheetml");

      // HR terbatas di induk saja: tanpa payroll.read biaya null; perusahaan anak ditolak.
      const hrRole = (
        await a.post("/roles", { code: "hrread", name: "HR baca", permissions: ["hr.read"] }).expect(201)
      ).body.id;
      await a
        .post("/users", {
          name: "Hana",
          email: "hana@example.com",
          password: "rahasia123",
          roleIds: [hrRole],
          companyIds: [hqId],
        })
        .expect(201);
      const hana = await login("hana@example.com");
      const own = (await hana.get(`/hr/analytics/group?year=${year}`).expect(200)).body;
      expect(own.companies.map((c: { companyId: string }) => c.companyId)).toEqual([hqId]);
      expect(own.companies[0].laborCost).toBeNull();
      expect(own.total.laborCost).toBeNull();
      await hana.get(`/hr/analytics/group?year=${year}&companyIds=${hqId},${subId}`).expect(400);
      await sari.get("/hr/analytics/group").expect(403);
    });
  },
);
