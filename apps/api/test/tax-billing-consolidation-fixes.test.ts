import type { INestApplication } from "@nestjs/common";
import { eq, schema, type Db } from "@erp/db";
import { businessToday } from "@erp/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BillingService } from "../src/billing/billing.service.js";
import { OWNER_DB } from "../src/common/database.js";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
const DAY = 86_400_000;
const CALLBACK = "token-perbaikan-audit";

/** Regresi temuan audit pajak, konsolidasi & billing. */
describe.skipIf(!hasDb)("perbaikan audit pajak, konsolidasi & billing", { timeout: 60_000 }, () => {
  let app: INestApplication;
  beforeAll(async () => {
    process.env.XENDIT_CALLBACK_TOKEN = CALLBACK;
    app = await createApp();
    await app.listen(0);
  });
  afterAll(() => {
    delete process.env.XENDIT_CALLBACK_TOKEN;
    return app?.close();
  });

  describe("pajak", () => {
    let a: Api;
    let customer: string;
    let vendor: string;
    const tax: Record<string, string> = {};
    let seq = 0;
    const number = () => `0400260000${String(++seq).padStart(4, "0")}`;
    const day = (month: number, d = 10) => `2026-${String(month).padStart(2, "0")}-${d}`;
    const posted = async (body: object) => {
      const id = (await a.post("/moves", body).expect(201)).body.id as string;
      return (await a.post(`/moves/${id}/post`).expect(200)).body as { id: string; name: string };
    };
    const sale = (month: number, taxId: string, partnerId = customer) =>
      posted({
        moveType: "out_invoice",
        partnerId,
        date: day(month),
        lines: [{ name: "Jasa", quantity: 1, priceUnit: 10_000_000, taxIds: [taxId] }],
      });
    const generate = async (month: number) =>
      (await a.post("/tax-invoices/generate", { year: 2026, month }).expect(200)).body as {
        created: number;
        ids: string[];
      };
    const approve = (id: string, n: string) =>
      a.post(`/tax-invoices/${id}/approve`, { number: n }).expect(200);
    const report = async (month: number, year = 2026) =>
      (await a.get(`/tax/vat-report?year=${year}&month=${month}`).expect(200)).body;

    beforeAll(async () => {
      a = await signup(app, "fixt");
      const companyId = (await a.get("/auth/me")).body.activeCompanyId;
      await a
        .patch(`/companies/${companyId}`, { npwp: "01.234.567.8-901.000", street: "Jl. A", pkp: true })
        .expect(200);
      for (const t of (await a.get("/taxes?limit=200")).body.items) tax[t.name] = t.id;
      tax.out = tax["PPN Keluaran 12% (DPP 11/12)"]!;
      tax.in = tax["PPN Masukan 12% (DPP 11/12)"]!;
      tax.pph = tax["PPh 23 2% (dipotong)"]!;
      const partner = async (body: object) => (await a.post("/partners", body).expect(201)).body.id;
      customer = await partner({
        name: "Pembeli",
        isCustomer: true,
        npwp: "0098765432109000",
        street: "Jl. B",
      });
      vendor = await partner({
        name: "Pemasok",
        isSupplier: true,
        npwp: "0011223344556000",
        street: "Jl. C",
      });
    });

    it("PPN penjualan kasir masuk buku besar & posisi PPN; pembalikannya mengurangi", async () => {
      const journals = (await a.get("/journals")).body.items as { id: string; code: string }[];
      const uomId = (await a.get("/uoms?q=Pcs")).body.items[0].id;
      const warehouseId = (await a.get("/warehouses")).body.items[0].id;
      const productId = (
        await a
          .post("/products", { sku: "J", name: "Jasa", productType: "service", salePrice: "1110000", uomId })
          .expect(201)
      ).body.id;
      const configId = (await a.post("/pos-configs", { name: "Toko", warehouseId }).expect(201)).body.id;
      const [cash] = (
        await a
          .put(`/pos-configs/${configId}/payment-methods`, {
            methods: [
              { name: "Tunai", kind: "cash", journalId: journals.find((j) => j.code === "CSH1")!.id },
            ],
          })
          .expect(200)
      ).body;
      const sessionId = (await a.post("/pos/sessions", { configId, openingCash: 0 }).expect(201)).body.id;
      await a
        .post("/pos/orders", {
          sessionId,
          clientUid: "audit-pajak-0001",
          lines: [{ productId, quantity: 1 }],
          payments: [{ methodId: cash.id, amount: 1_110_000 }],
        })
        .expect(201);
      const closed = (
        await a.post(`/pos/sessions/${sessionId}/close`, { countedCash: 1_110_000 }).expect(201)
      ).body;
      const [year, month] = businessToday().split("-").map(Number) as [number, number];
      const before = await report(month, year);
      expect(before.ledger.outputVat).toBe("110000.00");
      expect(before.outputVat).toMatchObject({ retail: "110000.00", total: "110000.00" });
      expect(before.position.payable).toBe("110000.00");
      const moveId = closed.moveId ?? closed.session?.moveId;
      await a.post(`/moves/${moveId}/reverse`, { date: businessToday() }).expect(201);
      expect((await report(month, year)).position.payable).toBe("0.00");
    });

    it("retur penjualan & faktur yang dibalik mengurangi posisi; tanpa faktur pajak tidak menjadi minus", async () => {
      await sale(3, tax.out!);
      await approve((await generate(3)).ids[0]!, number());
      await posted({
        moveType: "out_refund",
        partnerId: customer,
        date: day(3, 20),
        lines: [{ name: "Retur", quantity: 1, priceUnit: 4_000_000, taxIds: [tax.out] }],
      });
      expect((await report(3)).position.payable).toBe("660000.00");

      const m = await sale(4, tax.out!);
      await approve((await generate(4)).ids[0]!, number());
      await a.post(`/moves/${m.id}/reverse`, { date: day(4, 25) }).expect(201);
      expect((await report(4)).position.payable).toBe("0.00");

      const unissued = await sale(1, tax.out!);
      await a.post(`/moves/${unissued.id}/reverse`, { date: day(1, 25) }).expect(201);
      expect((await generate(1)).created).toBe(0);
      expect((await report(1)).position.payable).toBe("0.00");
    });

    it("faktur pengganti: impor nomor tidak gagal, yang diganti tidak aktif lagi, pembatalan membuka penerbitan baru", async () => {
      await sale(5, tax.out!);
      const [old] = (await generate(5)).ids as [string];
      const first = number();
      const second = number();
      await approve(old, first);
      const ref = (await a.get(`/tax-invoices/${old}`)).body.ref;
      const replacement = (await a.post(`/tax-invoices/${old}/replace`).expect(200)).body;
      const csv = `Nomor Faktur Pajak,Referensi,Status Faktur\n${first},${ref},APPROVED\n${second},${ref},APPROVED\n`;
      expect((await a.post("/tax-invoices/import-numbers", { csv }).expect(200)).body).toEqual({
        approved: 1,
        unmatched: [],
      });
      await a.post(`/tax-invoices/${old}/approve`, { number: first }).expect(400);
      await a.post(`/tax-invoices/${old}/cancel`).expect(400);
      expect((await report(5)).position.payable).toBe("1100000.00");
      await a.post(`/tax-invoices/${replacement.id}/cancel`).expect(200);
      expect((await generate(5)).created).toBe(1);
    });

    it("PPN 0% dalam negeri dibuatkan faktur, ekspor tidak; kode 07 tidak menambah posisi", async () => {
      const accountId = (await a.get("/accounts?limit=300")).body.items.find(
        (x: { code: string }) => x.code === "2-1200",
      ).id;
      const zero = (
        await a
          .post("/taxes", { name: "PPN 0%", amount: "0", accountId, typeTaxUse: "sale", taxKind: "vat" })
          .expect(201)
      ).body.id;
      const foreign = (
        await a
          .post("/partners", { name: "Buyer Ltd", isCustomer: true, countryCode: "SGP", street: "1 Road" })
          .expect(201)
      ).body.id;
      await sale(7, zero);
      await sale(7, zero, foreign);
      const g = await generate(7);
      expect(g.created).toBe(1);
      await a
        .patch(`/tax-invoices/${g.ids[0]}`, { trxCode: "07", addInfo: "TD.00501", facilityStamp: "TD.01101" })
        .expect(200);
      await approve(g.ids[0]!, number());
      expect((await report(7)).position.payable).toBe("0.00");
    });

    it("nota retur masukan tidak ganda; faktur masukan batal tidak bisa dikreditkan", async () => {
      for (let i = 0; i < 6; i++)
        await posted({
          moveType: "in_refund",
          partnerId: vendor,
          ref: `R${i}`,
          date: day(8, 15),
          lines: [{ name: "Barang", quantity: 1, priceUnit: 1_000_000, taxIds: [tax.in] }],
        });
      await Promise.all(
        [1, 2, 3, 4].map(() => a.post("/tax-returns/generate", { year: 2026, month: 8 }).expect(200)),
      );
      expect((await a.get("/tax-returns?year=2026&month=8")).body).toHaveLength(6);

      const csv = (status: string) =>
        `NPWP Penjual,Nama Penjual,Nomor Faktur Pajak,Tanggal Faktur Pajak,DPP,PPN,Status Faktur\n0011223344556000,Pemasok,04002600009001,2026-08-05,10000000,1100000,${status}\n`;
      const importCsv = async (status: string) =>
        (await a.post("/input-tax-invoices/import", { csv: csv(status) }).expect(200)).body;
      await importCsv("CANCELED");
      const [doc] = (await a.get("/input-tax-invoices")).body;
      const credit = { ids: [doc.id], credit: true, year: 2026, month: 8 };
      await a.post("/input-tax-invoices/credit", credit).expect(400);
      await importCsv("APPROVED");
      await a.post("/input-tax-invoices/credit", credit).expect(200);
      expect((await importCsv("CANCELED")).errors[0].message).toMatch(/sudah dikreditkan/);
    });

    it("bukti potong: nota debit mengurangi dasar; yang terbit hanya batal dengan konfirmasi Coretax", async () => {
      const bill = (month: number) =>
        posted({
          moveType: "in_invoice",
          partnerId: vendor,
          ref: `J${month}`,
          date: day(month, 11),
          lines: [{ name: "Jasa", quantity: 1, priceUnit: 10_000_000, taxIds: [tax.pph] }],
        });
      const body = { kind: "bppu", year: 2026, month: 9 };
      const b = await bill(9);
      const r = (
        await a
          .post("/moves", {
            moveType: "in_refund",
            partnerId: vendor,
            ref: "ND",
            date: day(9, 12),
            lines: [{ name: "Jasa", quantity: 1, priceUnit: 4_000_000, taxIds: [tax.pph] }],
          })
          .expect(201)
      ).body.id;
      await a.post(`/moves/${r}/post`).expect(200);
      // Tidak terhubung ke tagihan: dilaporkan, bukan diam-diam diabaikan.
      const g = (await a.post("/withholding-slips/generate", body).expect(200)).body;
      expect(g.created).toBe(1);
      expect(g.skipped[0].reason).toMatch(/tidak terhubung ke tagihan/);
      const [slip] = (await a.get("/withholding-slips?year=2026&month=9")).body;
      await a.post(`/withholding-slips/${slip.id}/approve`, { number: "2600000001" }).expect(200);
      await a.post(`/withholding-slips/${slip.id}/cancel`).expect(400);
      await a.post(`/withholding-slips/${slip.id}/cancel`, { cancelledInCoretax: true }).expect(200);
      // Terhubung lewat dokumen asal: dasar pengenaan berkurang.
      await app.get<Db>(OWNER_DB).transaction(async (tx) => {
        await tx.execute("alter table account_moves disable trigger user");
        await tx
          .update(schema.accountMoves)
          .set({ reversedEntryId: b.id })
          .where(eq(schema.accountMoves.id, r));
        await tx.execute("alter table account_moves enable trigger user");
      });
      await a.post("/withholding-slips/generate", body).expect(200);
      const active = (await a.get("/withholding-slips?year=2026&month=9&state=draft")).body;
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ taxBase: "6000000.00", taxAmount: "120000.00" });
    });
  });

  describe("konsolidasi", () => {
    type L = [code: string, debit: number, credit: number, extra?: object];
    let hq: Api;
    let id: Record<string, string>;
    let api: Record<string, Api>;
    let ic: Record<string, string>;
    const setup = async (children: Record<string, string>) => {
      hq = await signup(app, "fixk");
      id = { HQ: (await hq.get("/auth/me")).body.activeCompanyId };
      for (const [code, currencyCode] of Object.entries(children))
        id[code] = (
          await hq
            .post("/companies", {
              code,
              name: `PT ${code}`,
              entityType: "subsidiary",
              currencyCode,
              parentId: id.HQ,
            })
            .expect(201)
        ).body.id;
      api = Object.fromEntries(Object.entries(id).map(([c, x]) => [c, client(app, hq.token, x)]));
      ic = {};
      for (const p of (await hq.get("/partners?limit=200&active=all")).body.items)
        for (const c of Object.keys(id)) if (p.icCompanyId === id[c]) ic[c] = p.id;
    };
    const entry = async (company: string, date: string, lines: L[]) => {
      const accounts = (await api[company]!.get("/accounts?limit=200")).body.items as {
        code: string;
        id: string;
      }[];
      const move = (
        await api[company]!.post("/moves", {
          date,
          lines: lines.map(([code, debit, credit, extra]) => ({
            accountId: accounts.find((x) => x.code === code)!.id,
            debit,
            credit,
            ...extra,
          })),
        }).expect(201)
      ).body;
      await api[company]!.post(`/moves/${move.id}/post`).expect(200);
    };
    const own = (child: string, pct: number, method: string, validFrom: string, extra: object = {}) =>
      hq
        .post("/ownerships", {
          parentCompanyId: id.HQ,
          childCompanyId: id[child],
          pct,
          method,
          validFrom,
          ...extra,
        })
        .expect(201);
    const run = async (dateFrom: string, dateTo: string) => {
      const r = (await hq.post("/consolidation/runs", { rootCompanyId: id.HQ, dateFrom, dateTo }).expect(201))
        .body;
      const rows = (await hq.get(`/consolidation/runs/${r.id}/worksheet`)).body.rows as {
        code: string;
        consolidated: string;
      }[];
      const report = (await hq.get(`/consolidation/runs/${r.id}/report`)).body;
      expect(report.balanceSheet.difference).toBe("0.00");
      return {
        id: r.id as string,
        warnings: r.warnings as string[],
        profit: report.profitLoss.netProfit as string,
        at: (code: string) => rows.find((x) => x.code === code)?.consolidated ?? "0.00",
      };
    };
    const year = (y: number) => run(`${y}-01-01`, `${y}-12-31`);
    const start = async (company: string, amount = 1000) =>
      entry(company, "2025-01-01", [
        ["1-1200", amount, 0],
        ["3-1000", 0, amount],
      ]);
    const earn = (company: string, date: string, amount: number) =>
      entry(company, date, [
        ["1-1200", amount, 0],
        ["4-1100", 0, amount],
      ]);

    it("dividen anak & asosiasi tidak dihitung lagi di tahun berikutnya", async () => {
      await setup({ S: "IDR", A: "IDR" });
      await own("S", 100, "full", "2025-01-01", { consideration: "1000", acquiredNetAssets: "1000" });
      await own("A", 30, "equity", "2025-01-01", { consideration: "300", acquiredNetAssets: "1000" });
      await start("HQ", 5000);
      await entry("HQ", "2025-01-01", [
        ["1-3100", 1000, 0],
        ["1-3200", 300, 0],
        ["1-1200", 0, 1300],
      ]);
      for (const c of ["S", "A"]) {
        await start(c);
        await earn(c, "2025-06-01", 1000);
      }
      for (const [c, toHq, others] of [
        ["S", 400, 0],
        ["A", 120, 280],
      ] as const) {
        await entry(c, "2025-09-01", [
          ["3-3000", toHq, 0, { partnerId: ic.HQ }],
          ...(others ? ([["3-3000", others, 0]] as L[]) : []),
          ["1-1200", 0, toHq + others],
        ]);
        await entry("HQ", "2025-09-01", [
          ["1-1200", toHq, 0],
          ["4-9000", 0, toHq, { partnerId: ic[c] }],
        ]);
      }
      await hq.post("/consolidation/bootstrap").expect(200);
      const first = await year(2025);
      expect([first.profit, first.at("1-3200")]).toEqual(["1300.00", "480.00"]);
      const next = await year(2026);
      expect(next.warnings).toEqual([]);
      expect([next.profit, next.at("1-3200"), next.at("2-9900"), next.at("3-2000")]).toEqual([
        "0.00",
        "480.00",
        "0.00",
        "-1300.00",
      ]);
      // Akun laba rugi tidak boleh dipetakan ke akun grup neraca.
      const mapping = (await hq.get(`/consolidation/mapping?companyId=${id.S}`).expect(200)).body as {
        code: string;
        accountId: string;
        groupAccountId: string;
      }[];
      const by = (code: string) => mapping.find((x) => x.code === code)!;
      await hq
        .put("/consolidation/mapping", {
          companyId: id.S,
          items: [{ accountId: by("4-1100").accountId, groupAccountId: by("1-1200").groupAccountId }],
        })
        .expect(400);
    });

    it("anak dilepas tepat di akhir periode: hanya labanya yang digabung, dividen sebelumnya diperhitungkan", async () => {
      await setup({ D: "IDR" });
      await own("D", 100, "full", "2025-01-01", {
        validTo: "2026-12-31",
        consideration: "1000",
        acquiredNetAssets: "1000",
      });
      await start("HQ", 5000);
      await entry("HQ", "2025-01-01", [
        ["1-3100", 1000, 0],
        ["1-1200", 0, 1000],
      ]);
      await start("D");
      await earn("D", "2025-06-01", 700);
      await earn("D", "2026-02-01", 100);
      for (const [date, amount] of [
        ["2025-09-01", 200],
        ["2026-03-01", 50],
      ] as const) {
        await entry("D", date, [
          ["3-3000", amount, 0, { partnerId: ic.HQ }],
          ["1-1200", 0, amount],
        ]);
        await entry("HQ", date, [
          ["1-1200", amount, 0],
          ["4-9000", 0, amount, { partnerId: ic.D }],
        ]);
      }
      // Dijual seharga aset netonya (1.550): grup tidak memperoleh laba pelepasan.
      await entry("HQ", "2026-12-31", [
        ["1-1200", 1550, 0],
        ["1-3100", 0, 1000],
        ["4-9400", 0, 550],
      ]);
      await hq.post("/consolidation/bootstrap").expect(200);
      expect((await year(2025)).profit).toBe("700.00");
      const r = await year(2026);
      expect(r.warnings).toEqual([]);
      expect([r.profit, r.at("1-1200"), r.at("1-3100"), r.at("4-9400"), r.at("3-2000")]).toEqual([
        "100.00",
        "5800.00",
        "0.00",
        "0.00",
        "-700.00",
      ]);
    });

    it("asosiasi naik lalu turun: laba tiap masa memakai kepemilikan saat itu", async () => {
      await setup({ A: "IDR" });
      const eq = (pct: number, from: string, to: string | null, extra: object = {}) =>
        own("A", pct, "equity", from, { validTo: to, ...extra });
      await eq(20, "2025-01-01", "2025-06-30", { consideration: "200", acquiredNetAssets: "1000" });
      await eq(40, "2025-07-01", "2026-06-30", { consideration: "400" });
      await eq(10, "2026-07-01", null, { consideration: "500" });
      await start("A");
      await earn("A", "2025-03-01", 1000);
      await earn("A", "2025-10-01", 500);
      await earn("A", "2026-03-01", 100);
      await earn("A", "2026-10-01", 100);
      await hq.post("/consolidation/bootstrap").expect(200);
      const first = await year(2025);
      expect([first.at("4-9300"), first.at("1-3200")]).toEqual(["-400.00", "400.00"]); // 200 + 200
      const next = await year(2026);
      // 40 + 10; tiga perempat dari akumulasi 440 ikut terjual.
      expect([next.at("4-9300"), next.at("4-9400"), next.at("1-3200")]).toEqual([
        "-50.00",
        "330.00",
        "120.00",
      ]);
    });

    it("hitung ulang memakai Kurs Harian terbaru; kurs manual bertahan sampai dilepas", async () => {
      await setup({ F: "USD" });
      const rate = (rateDate: string, r: number) =>
        hq.post("/currency-rates", { currencyCode: "USD", rateDate, rate: r }).expect(201);
      await own("F", 100, "full", "2026-01-01", { consideration: "1600000", acquiredNetAssets: "1600000" });
      await rate("2026-01-01", 16000);
      await entry("F", "2026-01-01", [
        ["1-1200", 100, 0],
        ["3-1000", 0, 100],
      ]);
      await hq.post("/consolidation/bootstrap").expect(200);
      const r = await run("2026-01-01", "2026-11-30");
      await rate("2026-11-30", 17000);
      const closing = async (closingRate?: number | null) => {
        const rates = closingRate === undefined ? [] : [{ companyId: id.F, closingRate }];
        const body = (await hq.post(`/consolidation/runs/${r.id}/compute`, { rates }).expect(200)).body;
        return Number(body.entities.find((e: { companyId: string }) => e.companyId === id.F).closingRate);
      };
      expect(await closing()).toBe(17000);
      expect(await closing(17500)).toBe(17500);
      expect(await closing()).toBe(17500);
      expect(await closing(null)).toBe(17000);
    });
  });

  describe("billing", () => {
    let a: Api;
    let tenantId: string;
    let db: Db;
    let billing: BillingService;
    const S = schema.subscriptions;
    const BI = schema.billingInvoices;
    const at = (n: number) => new Date(Date.now() + n * DAY);
    const set = async (values: Partial<typeof S.$inferInsert>) => {
      await db.delete(BI).where(eq(BI.tenantId, tenantId));
      await db
        .update(S)
        .set({
          status: "active",
          billingCycle: "monthly",
          cancelAtPeriodEnd: false,
          complimentary: false,
          complimentaryUntil: null,
          ...values,
        })
        .where(eq(S.tenantId, tenantId));
      billing.invalidate(tenantId);
    };
    const plan = async (code: string) =>
      (await db.select().from(schema.plans).where(eq(schema.plans.code, code)))[0]!;
    const sub = async () => (await db.select().from(S).where(eq(S.tenantId, tenantId)))[0]!;
    const daysLeft = async () => Math.round((+(await sub()).currentPeriodEnd! - Date.now()) / DAY);
    const subscribe = async (planCode: string, billingCycle = "monthly") =>
      (await a.post("/billing/subscribe", { planCode, billingCycle }).expect(200)).body.invoice as {
        id: string;
        total: string;
      };
    const invoices = () => db.select().from(BI).where(eq(BI.tenantId, tenantId));

    beforeAll(async () => {
      a = await signup(app, "fixb");
      tenantId = (await a.get("/auth/me")).body.tenantId;
      db = app.get(OWNER_DB);
      billing = app.get(BillingService);
    });

    it("sisa masa langganan tidak hangus saat perpanjang atau ganti paket", async () => {
      const business = await plan("business");
      const starter = await plan("starter");
      await set({ planId: business.id, currentPeriodStart: at(-10), currentPeriodEnd: at(20) });
      await billing.markPaid((await subscribe("business")).id);
      expect(await daysLeft()).toBeGreaterThanOrEqual(48);
      await set({ planId: starter.id, currentPeriodStart: at(-10), currentPeriodEnd: at(20) });
      await billing.markPaid((await subscribe("business")).id);
      const bonus = (20 * Number(starter.priceMonthly)) / Number(business.priceMonthly);
      expect(await daysLeft()).toBeGreaterThanOrEqual(27 + Math.floor(bonus));
      expect(await daysLeft()).toBeLessThanOrEqual(32 + Math.ceil(bonus));
    });

    it("tautan tagihan lama yang dibayar tetap mengaktifkan; jumlah kurang ditolak", async () => {
      await set({ status: "trialing", currentPeriodStart: null, currentPeriodEnd: null, trialEndsAt: at(5) });
      const old = await subscribe("starter");
      await subscribe("business");
      const hook = (paid_amount: number) =>
        request(app.getHttpServer())
          .post("/billing/webhooks/xendit")
          .set("x-callback-token", CALLBACK)
          .send({ external_id: old.id, status: "PAID", id: "x", paid_amount });
      await hook(1).expect(409);
      expect((await sub()).status).toBe("trialing");
      await hook(Number(old.total)).expect(200);
      expect(await sub()).toMatchObject({ status: "active", planId: (await plan("starter")).id });
    });

    it("akun ditangguhkan & gratis tidak berubah status karena pembayaran", async () => {
      await set({ currentPeriodStart: at(-10), currentPeriodEnd: at(20) });
      const open = await subscribe("business");
      await db.update(S).set({ status: "suspended" }).where(eq(S.tenantId, tenantId));
      await a.post("/billing/subscribe", { planCode: "business" }).expect(403);
      await a.post(`/billing/invoices/${open.id}/pay`).expect(403);
      await billing.markPaid(open.id);
      expect((await sub()).status).toBe("suspended");

      await set({ complimentary: true, currentPeriodEnd: null });
      await a.post("/billing/subscribe", { planCode: "business" }).expect(400);
      await set({ complimentary: true, complimentaryUntil: at(40), currentPeriodEnd: null });
      await billing.markPaid((await subscribe("business")).id);
      expect(await daysLeft()).toBeGreaterThanOrEqual(68);
    });

    it("perpanjangan: tidak untuk yang lama berakhir, tidak terhalang pesanan basi, batal saat berhenti", async () => {
      const business = await plan("business");
      const active = (end: number) =>
        set({ planId: business.id, currentPeriodStart: at(end - 30), currentPeriodEnd: at(end) });
      await active(-370);
      await billing.runRenewals();
      expect(await invoices()).toHaveLength(0);

      await active(3);
      const stale = await subscribe("starter");
      await db
        .update(BI)
        .set({ dueAt: at(-1) })
        .where(eq(BI.id, stale.id));
      await Promise.all([1, 2, 3].map(() => billing.runRenewals()));
      expect((await invoices()).map((i) => [i.purpose, i.status]).sort()).toEqual([
        ["new", "void"],
        ["renewal", "open"],
      ]);
      await a.post("/billing/cancel").expect(200);
      expect((await invoices()).some((i) => i.status === "open")).toBe(false);

      // Dibayar dalam masa tenggang: periode menyambung dari jatuh tempo.
      await active(-3);
      const end = (await sub()).currentPeriodEnd!;
      await billing.runRenewals();
      await billing.markPaid((await invoices())[0]!.id);
      expect((await sub()).currentPeriodStart!.getTime()).toBe(end.getTime());
    });

    it("paket non-publik tidak bisa dipesan; admin wajib mengisi akhir periode", async () => {
      const code = `rahasia-${Math.random().toString(36).slice(2, 8)}`;
      await billing.createPlan({
        code,
        name: "Rahasia",
        priceMonthly: "1000",
        priceYearly: "10000",
        modules: ["accounting"],
        public: false,
        sort: 99,
        active: true,
      });
      await a.post("/billing/subscribe", { planCode: code }).expect(404);
      await set({ status: "trialing", currentPeriodEnd: null, trialEndsAt: at(5) });
      await expect(billing.adminUpdate(tenantId, { status: "active" })).rejects.toThrow(/akhir periode/);
      await set({ status: "suspended", currentPeriodEnd: null, trialEndsAt: at(5) });
      const restored = await billing.adminUpdate(tenantId, { status: "active" });
      expect(restored.subscription.status).toBe("trialing");
    });
  });
});
