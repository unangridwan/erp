import type { INestApplication } from "@nestjs/common";
import { sql, type Db } from "@erp/db";
import { businessToday } from "@erp/shared";
import request, { type Response } from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OWNER_DB } from "../src/common/database.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- isi respons API diperiksa lewat expect */

const today = businessToday();

/** Regresi temuan audit bug: jurnal, payroll, kasir, permintaan bersamaan, uang muka, valas, dan tanggal. */
describe.runIf(hasDb)("perbaikan audit bug", { timeout: 90_000 }, () => {
  let app: INestApplication;
  let owner: Db;
  let a: Awaited<ReturnType<typeof signup>>;
  let staff: ReturnType<typeof client>;
  let employeeId = "";
  let customer = "";
  let vendor = "";
  let uom = "";
  const acc: Record<string, string> = {};
  const jr: Record<string, string> = {};

  const ok = async (req: PromiseLike<Response>): Promise<any> => {
    const r = await req;
    if (r.status >= 400) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const together = (n: number, fn: () => PromiseLike<Response>) => Promise.all(Array.from({ length: n }, fn));
  const succeeded = (rs: Response[]) => rs.filter((r) => r.status < 400).length;
  const balances = async (codes: string[]) => {
    const tb = await ok(a.get("/reports/trial-balance?dateFrom=2026-01-01&dateTo=2026-12-31"));
    return Object.fromEntries(
      codes.map((c) => [c, Number(tb.lines.find((x: any) => x.code === c)?.closing ?? 0)]),
    );
  };
  const product = async (sku: string, extra: object = {}) =>
    (await ok(a.post("/products", { sku, name: sku, salePrice: "11100", uomId: uom, ...extra })))
      .id as string;
  const receive = async (
    api: ReturnType<typeof client>,
    productId: string,
    quantity: string,
    lot?: string,
  ) => {
    const p = await ok(
      api.post("/pickings", {
        pickingType: "incoming",
        scheduledDate: today,
        moves: [{ productId, quantity, priceUnit: "6000" }],
      }),
    );
    await ok(
      api.post(
        `/pickings/${p.id}/validate`,
        lot
          ? { moves: [{ id: p.moves[0].id, quantityDone: quantity, lots: [{ lotName: lot, quantity }] }] }
          : {},
      ),
    );
  };
  const saleOrder = async (productId: string, quantity: string, priceUnit: string, extra: object = {}) => {
    const so = await ok(
      a.post("/sale-orders", {
        partnerId: customer,
        dateOrder: today,
        lines: [{ productId, quantity, priceUnit, taxIds: [] }],
        ...extra,
      }),
    );
    await ok(a.post(`/sale-orders/${so.id}/confirm`));
    return so.id as string;
  };
  const invoice = (id: string, body: object) =>
    a.post(`/sale-orders/${id}/invoice`, { date: today, ...body });
  const postInvoice = async (id: string, body: object) => {
    const { moveId } = await ok(invoice(id, body));
    await ok(a.post(`/moves/${moveId}/post`));
    return ok(a.get(`/moves/${moveId}`));
  };
  const asset = async (name: string) => {
    const d = await ok(
      a.post("/assets", {
        name,
        acquisitionDate: "2026-01-01",
        firstDepreciationDate: "2026-01-31",
        cost: "1200",
        usefulLifeMonths: 12,
        assetAccountId: acc["1-2100"],
        depreciationAccountId: acc["1-2900"] ?? acc["1-2200"],
        expenseAccountId: acc["6-5000"] ?? acc["6-1000"],
      }),
    );
    await ok(a.post(`/assets/${d.id}/confirm`));
    return d.id as string;
  };

  beforeAll(async () => {
    app = await createApp();
    // Satu server mendengarkan: permintaan bersamaan benar-benar berjalan paralel.
    await app.listen(0);
    owner = app.get(OWNER_DB);
    a = await signup(app, "bugfix");
    for (const r of (await ok(a.get("/accounts?limit=300"))).items) acc[r.code] = r.id;
    for (const r of (await ok(a.get("/journals"))).items) jr[r.code] = r.id;
    customer = (
      await ok(a.post("/partners", { name: "Pelanggan", isCustomer: true, email: "c@example.com" }))
    ).id;
    vendor = (await ok(a.post("/partners", { name: "Pemasok", isVendor: true, isSupplier: true }))).id;
    uom = (await ok(a.get("/uoms?q=Pcs"))).items[0].id;
    const me = await ok(a.get("/auth/me"));
    const role = await ok(a.post("/roles", { code: "st", name: "Staf", permissions: ["project.read"] }));
    const user = await ok(
      a.post("/users", {
        name: "Sari",
        email: "sari@example.com",
        password: "rahasia123",
        roleIds: [role.id],
        companyIds: [me.activeCompanyId],
      }),
    );
    employeeId = (
      await ok(
        a.post("/employees", {
          name: "Sari",
          userId: user.id,
          joinDate: "2025-01-01",
          contract: { contractType: "pkwtt", dateStart: "2025-01-01", wage: 8_650_000 },
        }),
      )
    ).id;
    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ tenantSlug: a.slug, email: "sari@example.com", password: "rahasia123" });
    staff = client(app, login.body.token);
  }, 90_000);
  afterAll(() => app?.close());

  describe("payroll", () => {
    it("jurnal dibalik → draft, bisa diposting ulang; pembayaran dibalik → belum dibayar", async () => {
      const run = await ok(a.post("/payroll-runs", { period: "2026-05", paymentDate: "2026-05-25" }));
      const posted = await ok(a.post(`/payroll-runs/${run.id}/post`));
      await ok(a.post(`/moves/${posted.accountMoveId}/reverse`, { date: "2026-05-31" }));
      expect(await ok(a.get(`/payroll-runs/${run.id}`))).toMatchObject({
        state: "draft",
        accountMoveId: null,
      });
      await a.post(`/payroll-runs/${run.id}/pay`, { journalId: jr.BNK1, date: "2026-06-01" }).expect(400);

      const again = await ok(a.post(`/payroll-runs/${run.id}/post`));
      const paid = await ok(
        a.post(`/payroll-runs/${run.id}/pay`, { journalId: jr.BNK1, date: "2026-06-01" }),
      );
      // Gaji sudah dibayar: jurnal gajinya belum boleh dibalik.
      await a.post(`/moves/${again.accountMoveId}/reverse`, {}).expect(400);
      await ok(a.post(`/moves/${paid.paymentMoveId}/reverse`, {}));
      expect(await ok(a.get(`/payroll-runs/${run.id}`))).toMatchObject({
        state: "done",
        paymentMoveId: null,
      });

      await ok(a.post(`/moves/${again.accountMoveId}/reverse`, {}));
      await ok(a.post(`/payroll-runs/${run.id}/cancel`));
      const fresh = await ok(a.post("/payroll-runs", { period: "2026-05", paymentDate: "2026-05-25" }));
      expect(fresh.state).toBe("draft");
    });

    it("pinjaman lunas kembali berjalan saat jurnal payroll dibalik", async () => {
      const loan = await ok(
        a.post("/employee-loans", {
          employeeId,
          name: "Pinjaman",
          principal: "500000",
          installment: "500000",
          startPeriod: "2026-06",
        }),
      );
      await ok(a.post(`/employee-loans/${loan.id}/disburse`, { journalId: jr.BNK1, date: "2026-05-28" }));
      const run = await ok(a.post("/payroll-runs", { period: "2026-06", paymentDate: "2026-06-25" }));
      const posted = await ok(a.post(`/payroll-runs/${run.id}/post`));
      expect(await ok(a.get(`/employee-loans/${loan.id}`))).toMatchObject({ state: "done" });
      await ok(a.post(`/moves/${posted.accountMoveId}/reverse`, {}));
      expect(await ok(a.get(`/employee-loans/${loan.id}`))).toMatchObject({
        state: "running",
        remaining: "500000.00",
      });
    });
  });

  it.each([
    ["USD", 14_500],
    ["EUR", 15_500],
  ])("pembayaran %s dibalik: selisih kurs ikut hilang, sisa faktur utuh", async (currencyCode, payRate) => {
    const codes = ["1-1300", "4-9100", "7-1100"];
    await ok(a.post("/currency-rates", { currencyCode, rateDate: "2026-01-01", rate: 15_000 }));
    await ok(a.post("/currency-rates", { currencyCode, rateDate: "2026-02-01", rate: payRate }));
    const draft = await ok(
      a.post("/moves", {
        moveType: "out_invoice",
        partnerId: customer,
        date: "2026-01-10",
        currencyCode,
        lines: [{ name: "Ekspor", priceUnit: 100, taxIds: [] }],
      }),
    );
    await ok(a.post(`/moves/${draft.id}/post`));
    const before = await balances(codes);
    const pay = (amount: number) =>
      ok(
        a.post("/payments", {
          paymentType: "inbound",
          partnerId: customer,
          journalId: jr.BNK1,
          amount,
          currencyCode,
          date: "2026-02-10",
          moveIds: [draft.id],
        }),
      );
    const receivable = async () => {
      const m = await ok(a.get(`/moves/${draft.id}`));
      const line = m.lines.find((l: any) => l.displayType === "payment_term");
      return [m.paymentState, Number(line.amountResidual), Number(line.amountResidualCurrency)];
    };
    const full = await pay(100);
    expect(await receivable()).toEqual(["paid", 0, 0]);
    await ok(a.post(`/moves/${full.moveId}/reverse`, { date: "2026-02-11" }));
    expect(await receivable()).toEqual(["not_paid", 1_500_000, 100]);
    expect(await balances(codes)).toEqual(before);

    // Dua pembayaran sebagian: membalik yang terakhir menyisakan persis valas yang belum dibayar.
    await pay(40);
    const last = await pay(60);
    expect((await receivable())[0]).toBe("paid");
    await ok(a.post(`/moves/${last.moveId}/reverse`, { date: "2026-02-11" }));
    const [state, , left] = await receivable();
    expect([state, left]).toEqual(["partial", 60]);
    await pay(60);
    expect(await receivable()).toEqual(["paid", 0, 0]);
  });

  describe("aset tetap", () => {
    it("dilepas sekali saja walau diminta bersamaan", async () => {
      const id = await asset("Ganda");
      const rs = await together(3, () =>
        a.post(`/assets/${id}/dispose`, { date: "2026-02-10", kind: "scrap" }),
      );
      expect(succeeded(rs)).toBe(1);
    });

    it("tanggal mundur membalik penyusutan sesudahnya; jurnal yang dibalik tidak dihitung", async () => {
      const id = await asset("Mundur");
      await ok(a.post("/assets/depreciate", { date: "2026-06-30" }));
      const r = await ok(a.post(`/assets/${id}/dispose`, { date: "2026-03-15", kind: "scrap" }));
      expect(r.bookValue).toBe("1000.00");

      const other = await asset("Dibalik");
      await ok(a.post("/assets/depreciate", { date: "2026-03-31" }));
      const line = (await ok(a.get(`/assets/${other}/schedule`))).schedule[2];
      await ok(a.post(`/moves/${line.moveId}/reverse`, {}));
      expect((await ok(a.get(`/assets/${other}/schedule`))).schedule[2].moveId).toBeNull();
      // Baris yang terbuka lagi bisa diposting ulang.
      expect(await ok(a.post("/assets/depreciate", { date: "2026-03-31" }))).toMatchObject({ posted: 1 });
      const disposed = await ok(a.post(`/assets/${other}/dispose`, { date: "2026-04-10", kind: "scrap" }));
      expect(disposed.bookValue).toBe("900.00");
    });
  });

  it("jurnal berulang tidak digandakan oleh permintaan bersamaan", async () => {
    const t = await ok(
      a.post("/recurring-entries", {
        name: "Sewa",
        journalId: jr.MISC,
        frequency: "monthly",
        startDate: "2026-01-31",
        lines: [
          { accountId: acc["6-1000"], debit: "100" },
          { accountId: acc["2-1500"], credit: "100" },
        ],
      }),
    );
    await together(3, () => a.post(`/recurring-entries/${t.id}/generate`, { until: "2026-02-28" }));
    const dates = (await ok(a.get(`/recurring-entries/${t.id}`))).entries.map((e: any) => e.date);
    expect(dates.sort()).toEqual(["2026-01-31", "2026-02-28"]);
  });

  it("sesi kasir bisa ditutup & diretur walau setelan harga diubah di tengah sesi", async () => {
    const p = await product("KASIR", { productType: "service" });
    const wh = (await ok(a.get("/warehouses"))).items[0];
    const body = { name: "Kasir", warehouseId: wh.id, pricesIncludeTax: true };
    const config = await ok(a.post("/pos-configs", body));
    const [cash] = await ok(
      a.put(`/pos-configs/${config.id}/payment-methods`, {
        methods: [{ name: "Tunai", kind: "cash", journalId: jr.CSH1 }],
      }),
    );
    const s = await ok(a.post("/pos/sessions", { configId: config.id, openingCash: 0 }));
    const sell = (uid: string) =>
      ok(
        a.post("/pos/orders", {
          sessionId: s.id,
          clientUid: uid,
          lines: [{ productId: p, quantity: 1 }],
          payments: [{ methodId: cash.id, amount: 11_100 }],
        }),
      );
    const order = await sell("bugfix-pos-0001");
    await sell("bugfix-pos-0002");
    await ok(a.patch(`/pos-configs/${config.id}`, { ...body, pricesIncludeTax: false }));
    const refund = await ok(
      a.post(`/pos/orders/${order.id}/refund`, {
        sessionId: s.id,
        clientUid: "bugfix-pos-0003",
        lines: [{ lineId: order.lines[0].id, quantity: 1 }],
        payments: [{ methodId: cash.id }],
      }),
    );
    expect(Number(refund.amountTotal)).toBe(-11_100);
    const closed = await ok(a.post(`/pos/sessions/${s.id}/close`, { countedCash: 11_100 }));
    expect(Number(closed.difference)).toBe(0);
  });

  describe("permintaan bersamaan", () => {
    it("lead dikonversi sekali", async () => {
      const lead = await ok(a.post("/leads", { name: "Lead", partnerName: "CV Ganda", leadType: "lead" }));
      const rs = await together(3, () => a.post(`/leads/${lead.id}/convert`, { partner: "create" }));
      expect(succeeded(rs)).toBe(1);
      expect((await ok(a.get("/partners?q=CV Ganda"))).total).toBe(1);
    });

    it("surat tagih terkirim sekali per tingkat", async () => {
      const inv = await ok(
        a.post("/moves", {
          moveType: "out_invoice",
          partnerId: customer,
          date: "2026-01-05",
          dueDate: "2026-01-10",
          lines: [{ name: "Jasa", priceUnit: 5000, taxIds: [] }],
        }),
      );
      await ok(a.post(`/moves/${inv.id}/post`));
      await together(3, () => a.post("/dunning/send", { date: "2026-11-11" }));
      const letters = await ok(a.get("/dunning-letters"));
      expect((letters.items ?? letters).filter((x: any) => x.partnerId === customer)).toHaveLength(1);
    });

    it("payment run diajukan sekali", async () => {
      const bill = await ok(
        a.post("/moves", {
          moveType: "in_invoice",
          partnerId: vendor,
          date: "2026-03-05",
          dueDate: "2026-03-10",
          ref: "B1",
          lines: [{ name: "Jasa", priceUnit: 5000, taxIds: [], accountId: acc["6-1000"] }],
        }),
      );
      await ok(a.post(`/moves/${bill.id}/post`));
      const run = await ok(
        a.post("/payment-runs", { paymentDate: "2026-03-20", dueUntil: "2026-03-31", journalId: jr.BNK1 }),
      );
      expect(succeeded(await together(3, () => a.post(`/payment-runs/${run.id}/submit`)))).toBe(1);
    });

    it("usulan MRP dikonfirmasi sekali", async () => {
      const productId = await product("MRP-X");
      const warehouseId = (await ok(a.get("/warehouses"))).items[0].id;
      await ok(
        a.post("/product-suppliers", {
          productId,
          partnerId: vendor,
          price: "1000",
          minQty: "1",
          delayDays: 0,
        }),
      );
      await ok(
        a.post("/reorder-rules", { warehouseId, productId, minQty: "10", maxQty: "10", qtyMultiple: "1" }),
      );
      const run = await ok(a.post("/mrp/runs", { warehouseId }));
      const proposalIds = run.proposals.filter((x: any) => x.productId === productId).map((x: any) => x.id);
      expect(proposalIds).toHaveLength(1);
      const rs = await together(3, () => a.post(`/mrp/runs/${run.id}/confirm`, { proposalIds }));
      expect(rs.flatMap((r) => r.body.purchaseOrders ?? [])).toHaveLength(1);
    });

    it("timer & tugas berulang tidak menggandakan catatan", async () => {
      const project = await ok(a.post("/projects", { name: "Proyek" }));
      await ok(a.put(`/projects/${project.id}/members`, { members: [{ employeeId }] }));
      const task = await ok(
        a.post("/project-tasks", { projectId: project.id, name: "Kerja", assigneeIds: [employeeId] }),
      );
      await ok(staff.post(`/me/timer/start/${task.id}`));
      expect(succeeded(await together(3, () => staff.post("/me/timer/stop", { hours: 1 })))).toBe(1);

      const routine = await ok(
        a.post("/project-tasks", { projectId: project.id, name: "Rutin", dateDeadline: today }),
      );
      await ok(a.patch(`/project-tasks/${routine.id}`, { recurrence: { freq: "daily", interval: 1 } }));
      const { stages } = await ok(a.get(`/projects/${project.id}/tasks`));
      const done = stages.find((x: any) => x.isDone);
      await together(3, () => a.patch(`/project-tasks/${routine.id}`, { stageId: done.id }));
      const [row] = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from project_tasks where project_id = ${project.id} and name = 'Rutin'`,
      );
      expect(row!.n).toBe(2);
    });
  });

  describe("uang muka pesanan", () => {
    it("total uang muka dibatasi nilai yang belum ditagih; 100% tetap bisa difakturkan akhir", async () => {
      const p = await product("DP-A", { productType: "service" });
      const id = await saleOrder(p, "1", "1000000");
      await postInvoice(id, { method: "percentage", percentage: 60 });
      await invoice(id, { method: "percentage", percentage: 60 }).expect(400);
      await postInvoice(id, { method: "percentage", percentage: 40 });
      const final = await postInvoice(id, { method: "regular" });
      expect(final).toMatchObject({ amountTotal: "0.00", paymentState: "paid", state: "posted" });
      expect((await ok(a.get(`/sale-orders/${id}`))).invoiceStatus).toBe("invoiced");
      expect((await balances(["2-1600"]))["2-1600"]).toBe(0);
    });

    it("faktur sebagian memotong uang muka sebanding; sisanya habis di faktur terakhir", async () => {
      const p = await product("DP-B");
      await receive(a, p, "10");
      const id = await saleOrder(p, "10", "99999");
      await postInvoice(id, { method: "percentage", percentage: 50 });
      const ship = async (quantityDone: string, createBackorder: boolean) => {
        const open = (await ok(a.get(`/sale-orders/${id}`))).pickings.find((x: any) => x.state !== "done");
        const picking = await ok(a.get(`/pickings/${open.id}`));
        await ok(
          a.post(`/pickings/${open.id}/validate`, {
            moves: [{ id: picking.moves[0].id, quantityDone }],
            createBackorder,
          }),
        );
      };
      await ship("3", true);
      const first = await postInvoice(id, { method: "regular" });
      expect(Number(first.amountTotal)).toBeCloseTo(149_998, -1);
      await ship("7", false);
      const last = await postInvoice(id, { method: "regular" });
      expect(Number(first.amountTotal) + Number(last.amountTotal)).toBeCloseTo(499_995, -1);
      expect((await balances(["2-1600"]))["2-1600"]).toBe(0);
    });
  });

  it("laporan penjualan & pembelian menjumlahkan valas dalam mata uang perusahaan", async () => {
    const p = await product("VALAS", { productType: "service" });
    for (const [currencyCode, priceUnit] of [
      ["IDR", "1000000"],
      ["USD", "100"],
    ]) {
      const lines = [{ productId: p, quantity: "1", priceUnit, taxIds: [] }];
      // Mata uang pesanan penjualan mengikuti daftar harganya.
      const pricelist = await ok(
        a.post("/pricelists", { name: `Harga ${currencyCode}`, currencyCode, items: [] }),
      );
      const so = await ok(
        a.post("/sale-orders", {
          partnerId: customer,
          dateOrder: "2026-01-20",
          pricelistId: pricelist.id,
          lines,
        }),
      );
      await ok(a.post(`/sale-orders/${so.id}/confirm`));
      const po = await ok(
        a.post("/purchase-orders", { partnerId: vendor, dateOrder: "2026-01-20", currencyCode, lines }),
      );
      await ok(a.post(`/purchase-orders/${po.id}/confirm`));
    }
    const range = "from=2026-01-01&to=2026-01-31";
    for (const url of [
      `/sale-orders/report?${range}&groupBy=product`,
      `/sale-orders/report?${range}&groupBy=partner`,
      `/purchase-orders/report?${range}&groupBy=product`,
    ])
      expect((await ok(a.get(url))).map((r: any) => Number(r.amount))).toEqual([2_500_000]);
  });

  it("faktur ditangguhkan bisa dibalik walau satu pengakuannya sudah dibalik", async () => {
    const d = await ok(
      a.post("/moves", {
        moveType: "out_invoice",
        partnerId: customer,
        date: "2026-01-05",
        lines: [
          {
            name: "Langganan",
            priceUnit: 1200,
            accountId: acc["4-1100"],
            taxIds: [],
            deferralStart: "2026-01-01",
            deferralEnd: "2026-03-31",
          },
        ],
      }),
    );
    const before = await balances(["4-1100"]);
    await ok(a.post(`/moves/${d.id}/post`));
    const deferrals = await ok(a.get(`/moves/${d.id}/deferrals`));
    const [first] = Array.isArray(deferrals) ? deferrals : (deferrals.entries ?? deferrals.moves);
    await ok(a.post(`/moves/${first.id}/post`));
    await ok(a.post(`/moves/${first.id}/reverse`, { date: "2026-01-31" }));
    await ok(a.post(`/moves/${d.id}/reverse`, { date: "2026-02-01" }));
    expect(await balances(["4-1100"])).toEqual(before);
  });

  it("PO yang ditagih, dibalik, dan diretur penuh bisa dibatalkan", async () => {
    const p = await product("PO-X");
    const po = await ok(
      a.post("/purchase-orders", {
        partnerId: vendor,
        dateOrder: today,
        lines: [{ productId: p, quantity: "10", priceUnit: "1000", taxIds: [] }],
      }),
    );
    const picking = (await ok(a.post(`/purchase-orders/${po.id}/confirm`))).pickings[0].id;
    await ok(a.post(`/pickings/${picking}/validate`, {}));
    const bill = await ok(a.post(`/purchase-orders/${po.id}/bill`, { date: today }));
    await ok(a.post(`/moves/${bill.moveId}/post`));
    await ok(a.post(`/moves/${bill.moveId}/reverse`, { date: today }));
    const done = await ok(a.get(`/pickings/${picking}`));
    const ret = await ok(
      a.post(`/pickings/${picking}/return`, { lines: [{ moveId: done.moves[0].id, quantity: "10" }] }),
    );
    await ok(a.post(`/pickings/${ret.id}/validate`, {}));
    await ok(a.post(`/purchase-orders/${po.id}/cancel`));
    expect((await ok(a.get(`/purchase-orders/${po.id}`))).state).toBe("cancel");
  });

  it("karyawan tidak bisa membatalkan sendiri cuti disetujui yang sudah lewat; HR bisa", async () => {
    const types = await ok(a.get("/leave-types"));
    const type = (types.items ?? types).find((t: any) => t.name === "Cuti menikah");
    const request = await ok(
      a.post("/leaves", {
        employeeId,
        leaveTypeId: type.id,
        dateFrom: "2026-03-02",
        dateTo: "2026-03-03",
      }),
    );
    await ok(a.post(`/leaves/${request.id}/approve`, {}));
    await staff.post(`/leaves/${request.id}/cancel`).expect(400);
    expect(await ok(a.post(`/leaves/${request.id}/cancel`))).toMatchObject({ state: "cancel" });
  });

  it("saran pasangan bank menemukan faktur yang cocok di antara ratusan baris terbuka", async () => {
    const make = async (ref: string, priceUnit: number, date: string) => {
      const m = await ok(
        a.post("/moves", {
          moveType: "out_invoice",
          partnerId: customer,
          date,
          ref,
          lines: [{ name: "Jasa", priceUnit, taxIds: [] }],
        }),
      );
      await ok(a.post(`/moves/${m.id}/post`));
      return m.id as string;
    };
    const filler = await make("ISIAN", 777, "2026-04-01");
    const target = await make("COCOK-9911", 123_456, "2026-04-02");
    // 600 baris terbuka lain ditambahkan langsung (tanpa posting satu per satu).
    await owner.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        insert into account_move_lines (tenant_id, company_id, move_id, sequence, display_type, account_id,
          partner_id, name, debit, credit, currency_code, amount_currency, amount_residual,
          amount_residual_currency, reconciled)
        select l.tenant_id, l.company_id, l.move_id, 2000 + g, l.display_type, l.account_id, l.partner_id, l.name,
          l.debit, l.credit, l.currency_code, l.amount_currency, l.amount_residual, l.amount_residual_currency, false
        from account_move_lines l, generate_series(1, 600) g
        where l.move_id = ${filler} and l.display_type = 'payment_term'`);
    });
    const statement = await ok(
      a.post("/bank-statements/import", {
        journalId: jr.BNK1,
        name: "Mutasi",
        csv: "Tanggal,Keterangan,Debet,Kredit\n30/04/2026,TRF COCOK-9911,,123456",
        mapping: {
          date: "Tanggal",
          description: "Keterangan",
          debit: "Debet",
          credit: "Kredit",
          dateFormat: "DD/MM/YYYY",
          decimal: ",",
        },
      }),
    );
    const suggestions = await ok(a.get(`/bank-statement-lines/${statement.lines[0].id}/suggestions`));
    expect(suggestions[0].moveId).toBe(target);
  });

  it("tanggal database mengikuti tanggal bisnis (WIB), bukan UTC", async () => {
    const [row] = await owner.execute<{ tz: string; d: string; m: string }>(sql`
      select current_setting('TimeZone') as tz, current_date::text as d,
        ('2026-03-31T17:30:00Z'::timestamptz)::date::text as m`);
    expect(row).toEqual({ tz: "Asia/Jakarta", d: businessToday(), m: "2026-04-01" });
  });

  it("lot bernama sama di dua perusahaan tidak tertukar", async () => {
    const p = await product("LOT", { tracking: "lot" });
    const companyB = await ok(a.post("/companies", { code: "B", name: "PT B" }));
    const b = client(app, a.token, companyB.id);
    await receive(a, p, "5", "L-1");
    await receive(b, p, "7", "L-1");
    const eq = await ok(b.post("/equipment", { name: "Mesin", code: "EQB" }));
    const rq = await ok(
      b.post("/maintenance-requests", { equipmentId: eq.id, kind: "corrective", title: "R" }),
    );
    await ok(
      b.put(`/maintenance-requests/${rq.id}/parts`, {
        parts: [{ productId: p, quantity: "2", lotName: "L-1" }],
      }),
    );
    await ok(b.post(`/maintenance-requests/${rq.id}/done`, {}));
  });
});
