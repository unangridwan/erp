import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

describe.skipIf(!hasDb)("Proyek: biaya, penagihan & profitabilitas", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let me: { userId: string; activeCompanyId: string };
  let partner = "";
  let vendor = "";
  let service = "";
  let tm = "";
  let ms = "";
  let fixed = "";
  let bank = "";
  const emp: Record<string, string> = {};
  const acc: Record<string, string> = {};

  /** Admin (terhubung ke karyawan) mencatat jam proyek. */
  const logHours = (project: string, date: string, hours: number) =>
    a.post("/me/timesheets", { projectId: project, date, hours }).expect(201);

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "projbill");
    me = (await a.get("/auth/me")).body;
    for (const r of (await a.get("/accounts?limit=300").expect(200)).body.items as {
      id: string;
      code: string;
      accountType: string;
    }[]) {
      acc[r.code] = r.id;
      if (r.accountType === "expense" && !acc.expense && !["6-1000", "6-1100", "6-1110"].includes(r.code))
        acc.expense = r.id;
    }
    bank = (await a.get("/journals").expect(200)).body.items.find(
      (j: { code: string }) => j.code === "BNK1",
    ).id;
    emp.admin = (
      await a
        .post("/employees", {
          name: "Admin Konsultan",
          userId: me.userId,
          contract: { contractType: "pkwtt", dateStart: "2026-01-01", wage: 17300000 },
        })
        .expect(201)
    ).body.id;
    partner = (await a.post("/partners", { name: "PT Klien", isCustomer: true }).expect(201)).body.id;
    vendor = (await a.post("/partners", { name: "CV Subkon", isSupplier: true }).expect(201)).body.id;
    const uom = (await a.get("/uoms?q=Pcs").expect(200)).body.items[0].id;
    service = (
      await a
        .post("/products", {
          sku: "JASA",
          productType: "service",
          name: "Jasa konsultasi",
          uomId: uom,
          salePrice: "1",
          purchasePrice: "1",
        })
        .expect(201)
    ).body.id;
  });
  afterAll(() => app?.close());

  it("T&M: draf faktur dari timesheet disetujui (jam × tarif), tidak ditagih dua kali, dibalik → bisa ditagih lagi", async () => {
    tm = (
      await a
        .post("/projects", {
          name: "Konsultasi per jam",
          partnerId: partner,
          billingType: "time_material",
          billRate: "250000",
          productId: service,
          budgetCost: "5000000",
        })
        .expect(201)
    ).body.id;
    await a.put(`/projects/${tm}/members`, { members: [{ employeeId: emp.admin }] }).expect(200);
    await logHours(tm, "2026-12-01", 8);
    await logHours(tm, "2026-12-02", 4);
    await a.post("/me/timesheets/submit", { from: "2026-12-01", to: "2026-12-07" }).expect(200);
    // Admin = pemilik timesheet → tidak bisa menyetujui sendiri; persetujuan lewat pengguna lain.
    const ids = ((await a.get(`/timesheets?projectId=${tm}`).expect(200)).body as { id: string }[]).map(
      (x) => x.id,
    );
    await a.post("/timesheets/approve", { ids }).expect(403);
    // Uji penagihan memerlukan timesheet disetujui: buat penyetuju kedua.
    const role = (
      await a
        .post("/roles", { code: "pmx", name: "PM", permissions: ["project.manage", "accounting.write"] })
        .expect(201)
    ).body.id;
    await a
      .post("/users", {
        name: "Penyetuju",
        email: "pm@example.com",
        password: "rahasia123",
        roleIds: [role],
        companyIds: [me.activeCompanyId],
      })
      .expect(201);
    const { default: request } = await import("supertest");
    const pm = client(
      app,
      (
        await request(app.getHttpServer())
          .post("/auth/login")
          .send({ tenantSlug: a.slug, email: "pm@example.com", password: "rahasia123" })
          .expect(200)
      ).body.token,
    );
    await pm.post("/timesheets/approve", { ids }).expect(200);

    const preview = (await a.get(`/projects/${tm}/billable`).expect(200)).body;
    // 12 jam × 250.000 = 3.000.000 (tarif proyek; biaya per jam 17.300.000 ÷ 173 = 100.000).
    expect(preview).toMatchObject({ total: 3000000 });
    expect(preview.lines).toEqual([
      expect.objectContaining({ kind: "time", quantity: 12, priceUnit: 250000 }),
    ]);
    const inv = (await pm.post(`/projects/${tm}/invoice`, {}).expect(201)).body;
    expect(inv.moveId).toBeTruthy();
    await pm.post(`/projects/${tm}/invoice`, {}).expect(400);
    expect((await a.get(`/projects/${tm}/billable`).expect(200)).body.total).toBe(0);
    const move = (await a.get(`/moves/${inv.moveId}`).expect(200)).body;
    expect(move).toMatchObject({
      moveType: "out_invoice",
      partnerId: partner,
      invoiceOrigin: expect.stringMatching(/^PRJ/),
    });
    await a.post(`/moves/${inv.moveId}/post`).expect(200);

    const p1 = (await a.get(`/projects/${tm}/profitability`).expect(200)).body;
    expect(p1).toMatchObject({
      revenue: 3000000,
      laborCost: 1200000,
      directCost: 0,
      margin: 1800000,
      marginPct: 60,
      billedHours: 12,
      wip: 0,
    });
    // Dibalik → timesheet bisa ditagih lagi, pendapatan nol.
    await a.post(`/moves/${inv.moveId}/reverse`, { date: "2026-12-10" }).expect(201);
    expect((await a.get(`/projects/${tm}/billable`).expect(200)).body.total).toBe(3000000);
    const p2 = (await a.get(`/projects/${tm}/profitability`).expect(200)).body;
    expect(p2).toMatchObject({ revenue: 0, billedHours: 0, wip: 3000000 });
    expect((await a.get(`/projects/${tm}/summary`).expect(200)).body.hours.billed).toBe(0);
  });

  it("milestone ditagih sekali; nilai tetap per termin", async () => {
    ms = (
      await a
        .post("/projects", {
          name: "Implementasi bertahap",
          partnerId: partner,
          billingType: "milestone",
          productId: service,
        })
        .expect(201)
    ).body.id;
    const m1 = (
      await a.post(`/projects/${ms}/milestones`, { name: "Desain", amount: "10000000" }).expect(201)
    ).body;
    await a
      .post(`/projects/${ms}/milestones`, { name: "Go-live", amount: "15000000", sequence: 20 })
      .expect(201);
    expect((await a.get(`/projects/${ms}/billable`).expect(200)).body.total).toBe(0);
    await a.post(`/project-milestones/${m1.id}/reach`, {}).expect(200);
    const inv = (await a.post(`/projects/${ms}/invoice`, {}).expect(201)).body;
    expect(inv.lines).toEqual([expect.objectContaining({ kind: "milestone", amount: 10000000 })]);
    const list = (await a.get(`/projects/${ms}/milestones`).expect(200)).body;
    expect(list[0]).toMatchObject({ billed: true });
    await a.post(`/project-milestones/${m1.id}/reach`, { undo: true }).expect(400);
    await a.delete(`/project-milestones/${m1.id}`).expect(400);

    fixed = (
      await a
        .post("/projects", {
          name: "Paket tetap",
          partnerId: partner,
          billingType: "fixed",
          fixedPrice: "20000000",
          productId: service,
        })
        .expect(201)
    ).body.id;
    expect((await a.get(`/projects/${fixed}/billable?percent=30`).expect(200)).body.total).toBe(6000000);
    await a.post(`/projects/${fixed}/invoice`, { percent: 30 }).expect(201);
    expect((await a.get(`/projects/${fixed}/billable`).expect(200)).body).toMatchObject({
      total: 14000000,
      invoiced: 6000000,
    });
    await a.post(`/projects/${fixed}/invoice`, {}).expect(201);
    await a.post(`/projects/${fixed}/invoice`, {}).expect(400);
  });

  it("biaya langsung: PO & klaim biaya ber-proyek masuk profitabilitas; proyek perusahaan lain/batal ditolak", async () => {
    const po = (
      await a
        .post("/purchase-orders", {
          partnerId: vendor,
          dateOrder: "2026-12-03",
          projectId: tm,
          lines: [{ productId: service, quantity: 1, priceUnit: 500000 }],
        })
        .expect(201)
    ).body;
    await a.post(`/purchase-orders/${po.id}/confirm`).expect(200);
    const bill = (await a.post(`/purchase-orders/${po.id}/bill`, {}).expect(201)).body;
    const billId = bill.id ?? bill.moveId ?? bill;
    await a.post(`/moves/${billId}/post`).expect(200);

    const category = (
      await a.post("/expense-categories", { name: "Perjalanan proyek", accountId: acc.expense }).expect(201)
    ).body.id;
    const claim = (
      await a
        .post("/expense-claims", {
          employeeId: emp.admin,
          date: "2026-12-04",
          payMethod: "cash",
          lines: [{ categoryId: category, date: "2026-12-04", amount: "300000", projectId: tm }],
        })
        .expect(201)
    ).body;
    await a.post(`/expense-claims/${claim.id}/submit`).expect(200);
    await a.post(`/expense-claims/${claim.id}/approve`).expect(200);
    await a.post(`/expense-claims/${claim.id}/pay`, { journalId: bank, date: "2026-12-05" }).expect(200);

    const p = (await a.get(`/projects/${tm}/profitability`).expect(200)).body;
    expect(p.directCost).toBe(800000);
    expect(p.totalCost).toBe(2000000);
    const all = (await a.get("/project-profitability?state=all").expect(200)).body;
    expect(all.rows.find((r: { id: string }) => r.id === tm)).toMatchObject({ directCost: 800000 });

    // Proyek dibatalkan tidak bisa dipakai pada transaksi baru.
    const cancelled = (await a.post("/projects", { name: "Batal", state: "cancel" }).expect(201)).body.id;
    await a
      .post("/purchase-orders", {
        partnerId: vendor,
        dateOrder: "2026-12-03",
        projectId: cancelled,
        lines: [{ productId: service, quantity: 1, priceUnit: 1 }],
      })
      .expect(400);
  });
});
