import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessToday, dateInZone } from "@erp/shared";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;
interface Line {
  accountId: string;
  name: string;
  debit: string;
  credit: string;
}
const today = businessToday();
/** Dataset Kasir menyaring menurut tanggal lokal perusahaan (WIB), yang bisa sudah berganti hari dibanding UTC. */
const localToday = dateInZone(new Date(), "Asia/Jakarta");
let seq = 0;
const uid = () => `test-${Date.now().toString(36)}-${++seq}`;

describe.skipIf(!hasDb)("Kasir (POS)", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let a: Api & { slug: string };
  let kasir: Api;
  let lain: Api;
  let me: { activeCompanyId: string };
  const acc: Record<string, string> = {};
  let config = "";
  let cash = "";
  let qris = "";
  let session = "";
  let pupuk = "";
  let jasa = "";
  let customer = "";
  let firstOrder = "";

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
  const order = (body: object) =>
    kasir.post("/pos/orders", { sessionId: session, clientUid: uid(), ...body });

  beforeAll(async () => {
    app = await createApp();
    a = await signup(app, "pos");
    me = (await a.get("/auth/me")).body;
    for (const r of (await a.get("/accounts?limit=300").expect(200)).body.items) acc[r.code] = r.id;
    const journals = (await a.get("/journals").expect(200)).body.items as { id: string; code: string }[];
    const wh = (await a.get("/warehouses").expect(200)).body.items[0];
    const uom = (await a.get("/uoms?q=Pcs").expect(200)).body.items[0].id;
    pupuk = (
      await a
        .post("/products", {
          sku: "PPK",
          name: "Pupuk 1 kg",
          barcode: "8991234",
          salePrice: "11100",
          uomId: uom,
        })
        .expect(201)
    ).body.id;
    jasa = (
      await a
        .post("/products", {
          sku: "ANT",
          name: "Jasa antar",
          productType: "service",
          salePrice: "5000",
          uomId: uom,
        })
        .expect(201)
    ).body.id;
    customer = (await a.post("/partners", { name: "CV Tani Maju", isCustomer: true }).expect(201)).body.id;
    const receipt = (
      await a
        .post("/pickings", {
          pickingType: "incoming",
          scheduledDate: today,
          moves: [{ productId: pupuk, quantity: "10", priceUnit: "6000" }],
        })
        .expect(201)
    ).body;
    await a.post(`/pickings/${receipt.id}/validate`, {}).expect(200);

    config = (
      await a
        .post("/pos-configs", { name: "Toko Depan", warehouseId: wh.id, receiptFooter: "Terima kasih" })
        .expect(201)
    ).body.id;
    const methods = (
      await a
        .put(`/pos-configs/${config}/payment-methods`, {
          methods: [
            { name: "Tunai", kind: "cash", journalId: journals.find((j) => j.code === "CSH1")!.id },
            {
              name: "QRIS",
              kind: "qris",
              journalId: journals.find((j) => j.code === "BNK1")!.id,
              sequence: 20,
            },
          ],
        })
        .expect(200)
    ).body as { id: string; name: string }[];
    cash = methods.find((m) => m.name === "Tunai")!.id;
    qris = methods.find((m) => m.name === "QRIS")!.id;

    const role = (
      await a.post("/roles", { code: "ksr", name: "Kasir", permissions: ["pos.write"] }).expect(201)
    ).body.id;
    for (const email of ["kasir@example.com", "lain@example.com"])
      await a
        .post("/users", {
          name: email,
          email,
          password: "rahasia123",
          roleIds: [role],
          companyIds: [me.activeCompanyId],
        })
        .expect(201);
    kasir = await login("kasir@example.com");
    lain = await login("lain@example.com");
  });
  afterAll(() => app?.close());

  it("buka sesi: satu sesi terbuka per kasir; katalog berisi harga, pajak, stok, barcode", async () => {
    const s = (await kasir.post("/pos/sessions", { configId: config, openingCash: 200000 }).expect(201)).body;
    session = s.id;
    expect(s.name).toMatch(/^POS\/\d{4}\/0001$/);
    await lain.post("/pos/sessions", { configId: config }).expect(400);
    const cat = (await kasir.get(`/pos/configs/${config}/catalog`).expect(200)).body;
    expect(cat.config.pricesIncludeTax).toBe(true);
    expect(cat.methods.map((m: { name: string }) => m.name)).toEqual(["Tunai", "QRIS"]);
    expect(cat.products.find((p: { id: string }) => p.id === pupuk)).toMatchObject({
      price: 11100,
      stock: 10,
      barcode: "8991234",
    });
    expect(cat.taxes).toHaveLength(1);
    expect((await kasir.get("/pos/barcode?code=8991234").expect(200)).body.productId).toBe(pupuk);
    await kasir.get("/pos/barcode?code=tidakada").expect(404);
  });

  it("transaksi tunai: harga termasuk PPN, kembalian, stok keluar seketika, kirim ulang tidak ganda", async () => {
    const clientUid = uid();
    const body = {
      sessionId: session,
      clientUid,
      lines: [
        { productId: pupuk, quantity: 2, priceUnit: 1 }, // harga kasir diabaikan (bukan pengelola)
        { productId: jasa, quantity: 1 },
      ],
      payments: [{ methodId: cash, amount: 50000 }],
    };
    const o = (await kasir.post("/pos/orders", body).expect(201)).body;
    firstOrder = o.id;
    expect(o).toMatchObject({
      amountTotal: "27200.00",
      amountUntaxed: "24505.00",
      amountTax: "2695.00",
      amountChange: "22800.00",
      state: "paid",
    });
    expect(o.name).toMatch(/^STRUK\/\d{4}\/0001$/);
    expect(o.lines.map((l: { priceUnit: string }) => l.priceUnit)).toEqual(["11100.00", "5000.00"]);
    const again = (await kasir.post("/pos/orders", body).expect(201)).body;
    expect(again.id).toBe(o.id);
    const picking = (await a.get(`/pickings/${o.pickingId}`).expect(200)).body;
    expect(picking).toMatchObject({ state: "done", pickingType: "outgoing", origin: o.name });
    const cat = (await kasir.get(`/pos/configs/${config}/catalog`).expect(200)).body;
    expect(cat.products.find((p: { id: string }) => p.id === pupuk).stock).toBe(8);
  });

  it("multi-metode bayar; non-tunai berlebih & bayar kurang ditolak", async () => {
    const o = (
      await order({
        lines: [{ productId: pupuk, quantity: 1 }],
        payments: [
          { methodId: qris, amount: 5000 },
          { methodId: cash, amount: 10000 },
        ],
      }).expect(201)
    ).body;
    expect(o).toMatchObject({ amountTotal: "11100.00", amountChange: "3900.00" });
    await order({
      lines: [{ productId: pupuk, quantity: 1 }],
      payments: [{ methodId: qris, amount: 20000 }],
    }).expect(400);
    await order({
      lines: [{ productId: pupuk, quantity: 1 }],
      payments: [{ methodId: cash, amount: 1000 }],
    }).expect(400);
    await order({
      lines: [{ productId: pupuk, quantity: 100 }],
      payments: [{ methodId: cash, amount: 2_000_000 }],
    }).expect(400);
  });

  it("transaksi dengan faktur: faktur terposting & lunas atas nama pelanggan", async () => {
    const o = (
      await order({
        partnerId: customer,
        invoice: true,
        lines: [{ productId: pupuk, quantity: 1 }],
        payments: [{ methodId: qris, amount: 11100 }],
      }).expect(201)
    ).body;
    expect(o).toMatchObject({ state: "invoiced", amountTotal: "11100.00", amountTax: "1100.00" });
    const inv = (await a.get(`/moves/${o.invoiceMoveId}`).expect(200)).body;
    expect(inv).toMatchObject({
      moveType: "out_invoice",
      state: "posted",
      partnerId: customer,
      paymentState: "paid",
    });
    await order({
      invoice: true,
      lines: [{ productId: pupuk, quantity: 1 }],
      payments: [{ methodId: cash, amount: 11100 }],
    }).expect(400);
  });

  it("kas keluar, tutup sesi: jurnal ringkasan seimbang & selisih kas", async () => {
    await kasir
      .post(`/pos/sessions/${session}/cash-moves`, { kind: "out", amount: 50000, reason: "Setor ke bank" })
      .expect(201);
    await kasir
      .post(`/pos/sessions/${session}/cash-moves`, { kind: "out", amount: 9_999_999, reason: "x" })
      .expect(400);
    const s = (await kasir.get(`/pos/sessions/${session}`).expect(200)).body;
    // 200.000 + 50.000 − 22.800 + 10.000 − 3.900 − 50.000
    expect(s).toMatchObject({ orders: 3, invoiced: 1, expectedCash: 183300, amountTotal: 49400 });
    expect(s.byMethod).toEqual([
      expect.objectContaining({ name: "Tunai", amount: 33300 }),
      expect.objectContaining({ name: "QRIS", amount: 16100 }),
    ]);
    await lain.get(`/pos/sessions/${session}`).expect(403);
    await lain.post(`/pos/sessions/${session}/close`, { countedCash: 0 }).expect(403);

    const closed = (await kasir.post(`/pos/sessions/${session}/close`, { countedCash: 183000 }).expect(201))
      .body;
    expect(closed).toMatchObject({ state: "closed", countedCash: "183000.00", difference: "-300.00" });
    const move = (await a.get(`/moves/${closed.moveId}`).expect(200)).body;
    expect(move.state).toBe("posted");
    const byAccount: Record<string, number> = {};
    const codeOf = (id: string) => Object.entries(acc).find(([, v]) => v === id)?.[0] ?? id;
    for (const l of move.lines as Line[])
      byAccount[codeOf(l.accountId)] =
        (byAccount[codeOf(l.accountId)] ?? 0) + Number(l.debit) - Number(l.credit);
    // Kas: +33.300 penjualan − 50.000 setor − 300 selisih; Bank: QRIS 5.000 + setoran 50.000.
    expect(byAccount).toEqual({
      "1-1100": -17000,
      "1-1200": 55000,
      "4-1000": -34505,
      "2-1200": -3795,
      "4-9000": 300,
    });

    await order({
      lines: [{ productId: pupuk, quantity: 1 }],
      payments: [{ methodId: cash, amount: 11100 }],
    }).expect(400);
    await kasir.post(`/pos/sessions/${session}/close`, { countedCash: 0 }).expect(400);
  });

  it("hak akses: kasir lain tidak melihat transaksi; tanpa hak kasir 403; tautan dokumen", async () => {
    await lain.get(`/pos/orders/${firstOrder}`).expect(403);
    expect((await lain.get("/pos/orders").expect(200)).body).toHaveLength(0);
    expect((await a.get("/pos/orders").expect(200)).body).toHaveLength(3);
    const role = (
      await a.post("/roles", { code: "jual", name: "Jual", permissions: ["sales.read"] }).expect(201)
    ).body.id;
    await a
      .post("/users", {
        name: "Penjual",
        email: "x@example.com",
        password: "rahasia123",
        roleIds: [role],
        companyIds: [me.activeCompanyId],
      })
      .expect(201);
    const x = await login("x@example.com");
    await x.get("/pos/orders").expect(403);
    await x.post("/pos/sessions", { configId: config }).expect(403);
    const links = (await a.get(`/links/pos_order/${firstOrder}`).expect(200)).body;
    expect(JSON.stringify(links)).toContain("stock_picking");
  });

  it("retur dari struk: barang kembali ke gudang, uang dikembalikan, jurnal sesi membalik pendapatan & PPN", async () => {
    const s2 = (await kasir.post("/pos/sessions", { configId: config, openingCash: 100000 }).expect(201)).body
      .id;
    const orig = (await kasir.get(`/pos/orders/${firstOrder}`).expect(200)).body;
    const line = orig.lines.find((l: { productId: string }) => l.productId === pupuk);
    expect(orig.refundable[line.id]).toBe(2);
    const before = (await kasir.get(`/pos/configs/${config}/catalog`).expect(200)).body.products.find(
      (p: { id: string }) => p.id === pupuk,
    ).stock;
    const body = {
      sessionId: s2,
      clientUid: uid(),
      reason: "Kemasan rusak",
      lines: [{ lineId: line.id, quantity: 1 }],
      payments: [{ methodId: cash, amount: 11100 }],
    };
    const r = (await kasir.post(`/pos/orders/${firstOrder}/refund`, body).expect(201)).body;
    expect(r).toMatchObject({ amountTotal: "-11100.00", amountTax: "-1100.00", refundOf: orig.name });
    expect((await kasir.post(`/pos/orders/${firstOrder}/refund`, body).expect(201)).body.id).toBe(r.id);
    expect((await a.get(`/pickings/${r.pickingId}`).expect(200)).body).toMatchObject({
      state: "done",
      pickingType: "incoming",
    });
    const after = (await kasir.get(`/pos/configs/${config}/catalog`).expect(200)).body.products.find(
      (p: { id: string }) => p.id === pupuk,
    ).stock;
    expect(after).toBe(before + 1);
    expect((await kasir.get(`/pos/orders/${firstOrder}`).expect(200)).body.refundable[line.id]).toBe(1);
    // Melebihi sisa, nilai pengembalian salah, retur atas retur ditolak.
    await kasir
      .post(`/pos/orders/${firstOrder}/refund`, {
        ...body,
        clientUid: uid(),
        lines: [{ lineId: line.id, quantity: 2 }],
        payments: [{ methodId: cash, amount: 22200 }],
      })
      .expect(400);
    await kasir
      .post(`/pos/orders/${firstOrder}/refund`, {
        ...body,
        clientUid: uid(),
        payments: [{ methodId: cash, amount: 5000 }],
      })
      .expect(400);
    await kasir.post(`/pos/orders/${r.id}/refund`, { ...body, clientUid: uid() }).expect(400);

    const closed = (await kasir.post(`/pos/sessions/${s2}/close`, { countedCash: 88900 }).expect(201)).body;
    expect(closed).toMatchObject({ expectedCash: 88900, difference: "0.00" });
    const move = (await a.get(`/moves/${closed.moveId}`).expect(200)).body;
    const codeOf = (id: string) => Object.entries(acc).find(([, v]) => v === id)?.[0] ?? id;
    const net: Record<string, number> = {};
    for (const l of move.lines as Line[])
      net[codeOf(l.accountId)] = (net[codeOf(l.accountId)] ?? 0) + Number(l.debit) - Number(l.credit);
    expect(net).toEqual({ "1-1100": -11100, "4-1000": 10000, "2-1200": 1100 });
  });

  it("BI, dashboard Kasir, KPI kasir (swalayan) & peringatan selisih kas", async () => {
    const layout = { x: 0, y: 0, w: 6, h: 4 };
    const [orders, lines, pays] = (
      await a
        .post("/bi/query", {
          from: localToday,
          to: localToday,
          visuals: [
            {
              id: "o",
              type: "table",
              dataset: "pos_orders",
              layout,
              axis: [{ column: "kind" }],
              values: [
                { id: "t", column: "total", fn: "sum" },
                { id: "n", column: "*", fn: "count" },
              ],
            },
            {
              id: "l",
              type: "table",
              dataset: "pos_order_lines",
              layout,
              axis: [{ column: "product" }],
              values: [{ id: "q", column: "quantity", fn: "sum" }],
            },
            {
              id: "p",
              type: "table",
              dataset: "pos_payments",
              layout,
              axis: [{ column: "method" }],
              values: [{ id: "a", column: "amount", fn: "sum" }],
            },
          ],
        })
        .expect(200)
    ).body.visuals as { rows: Record<string, unknown>[] }[];
    expect(orders!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "Penjualan", t: 49400, n: 3 }),
        expect.objectContaining({ kind: "Retur", t: -11100, n: 1 }),
      ]),
    );
    expect(lines!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ product: "Pupuk 1 kg", q: 3 }),
        expect.objectContaining({ product: "Jasa antar", q: 1 }),
      ]),
    );
    // Bersih kembalian: tunai 33.300 − 11.100 retur; QRIS 16.100 (termasuk struk berfaktur).
    expect(pays!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "Tunai", a: 22200 }),
        expect.objectContaining({ method: "QRIS", a: 16100 }),
      ]),
    );
    const list = (await a.get("/dashboards").expect(200)).body.builtin as { key: string }[];
    expect(list.map((d) => d.key)).toContain("pos");
    await a.post("/bi/query", { builtin: "pos", from: localToday, to: localToday }).expect(200);
    // Kasir tanpa hak kelola: dashboard tidak tampil, KPI miliknya sendiri tetap ada.
    expect(
      ((await kasir.get("/dashboards").expect(200)).body.builtin as { key: string }[]).map((d) => d.key),
    ).not.toContain("pos");
    const kpis = Object.fromEntries(
      (
        (await kasir.get(`/me/kpis?from=${localToday}&to=${localToday}`).expect(200)).body.items as {
          code: string;
          value: number;
        }[]
      ).map((k) => [k.code, k.value]),
    );
    expect(kpis).toMatchObject({ "pos.revenue": 38300, "pos.orders": 3 });
    expect(kpis["pos.basket"]).toBeCloseTo(16466.67, 1);

    await a
      .put("/alerts/rules/pos_cash_difference", {
        active: true,
        params: { minAmount: 100 },
        recipients: ["owner", "role"],
      })
      .expect(200);
    const run = (
      (await a.post("/alerts/run", { keys: ["pos_cash_difference", "pos_session_open"] }).expect(200))
        .body as {
        key: string;
        matches: number;
        notified: number;
      }[]
    ).find((r) => r.key === "pos_cash_difference");
    expect(run).toMatchObject({ matches: 1, notified: 2 });
    const notes = (await kasir.get("/me/alerts").expect(200)).body as { body: string }[];
    expect(notes[0]!.body).toContain("kas kurang");
  });
});
