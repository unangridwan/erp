import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, eq, inArray, isNull, or, schema, sql, type Db } from "@erp/db";
import {
  businessToday,
  expectedCash,
  hasPermission,
  posChange,
  posPriceExcluded,
  posTotals,
  type PosOrderInput,
  type PosRefundInput,
  type posCashMoveSchema,
  type posCloseSessionSchema,
  type posOpenSessionSchema,
} from "@erp/shared";
import { Decimal } from "decimal.js";
import type { z } from "zod";
import { assertCompanyJournal, assertPartner, fieldError, loadBooks } from "../accounting/context.js";
import { MoveService } from "../accounting/move.service.js";
import { PaymentService } from "../accounting/payment.service.js";
import { currentContext } from "../common/request-context.js";
import { lookupBarcode } from "../inventory/stock-count.module.js";
import { StockService } from "../inventory/stock.service.js";
import { PricelistService } from "../sales/pricelist.service.js";
import { SequenceService } from "../sequences/sequence.service.js";

const C = schema.posConfigs;
const M = schema.posPaymentMethods;
const S = schema.posSessions;
const O = schema.posOrders;
const L = schema.posOrderLines;
const PAY = schema.posPayments;
const CM = schema.posCashMoves;
const P = schema.products;
const d = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);

export type PosConfig = typeof C.$inferSelect;
export type PosSession = typeof S.$inferSelect;

/** Validasi isian kasir terhadap perusahaan aktif. */
export async function validatePosConfig(tx: Db, v: Record<string, unknown>) {
  const companyId = currentContext().companyId;
  const [wh] = await tx
    .select({ id: schema.warehouses.id })
    .from(schema.warehouses)
    .where(and(eq(schema.warehouses.id, String(v.warehouseId)), eq(schema.warehouses.companyId, companyId)));
  if (!wh) throw fieldError("warehouseId", "Gudang tidak ditemukan di perusahaan ini");
  if (v.journalId) await assertCompanyJournal(tx, companyId, String(v.journalId), ["general", "sale"]);
  if (v.partnerId) await assertPartner(tx, companyId, String(v.partnerId));
  if (v.differenceAccountId) {
    const [acc] = await tx
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(
        and(eq(schema.accounts.id, String(v.differenceAccountId)), eq(schema.accounts.companyId, companyId)),
      );
    if (!acc) throw fieldError("differenceAccountId", "Akun tidak ditemukan");
  }
  if (v.pricelistId) {
    const [pl] = await tx
      .select({ id: schema.pricelists.id, companyId: schema.pricelists.companyId })
      .from(schema.pricelists)
      .where(eq(schema.pricelists.id, String(v.pricelistId)));
    if (!pl || (pl.companyId && pl.companyId !== companyId))
      throw fieldError("pricelistId", "Daftar harga tidak ditemukan");
  }
}

/**
 * Kasir: sesi (buka → transaksi → tutup), transaksi dengan stok keluar seketika, dan jurnal penjualan yang diringkas
 * per sesi saat ditutup. Transaksi yang meminta faktur dibukukan sebagai faktur + pembayaran biasa dan tidak ikut
 * ringkasan.
 */
@Injectable()
export class PosService {
  constructor(
    @Inject(StockService) private readonly stock: StockService,
    @Inject(MoveService) private readonly moves: MoveService,
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(PricelistService) private readonly pricelists: PricelistService,
    @Inject(SequenceService) private readonly sequences: SequenceService,
  ) {}

  // ---- Konfigurasi ----

  async config(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(C)
      .where(and(eq(C.id, id), eq(C.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Kasir tidak ditemukan");
    return row;
  }

  methods(tx: Db, configId: string, activeOnly = true) {
    return tx
      .select()
      .from(M)
      .where(and(eq(M.configId, configId), activeOnly ? eq(M.active, true) : undefined))
      .orderBy(asc(M.sequence), asc(M.name));
  }

  /** Ganti seluruh metode bayar kasir (metode yang sudah dipakai transaksi dinonaktifkan, bukan dihapus). */
  async saveMethods(
    tx: Db,
    configId: string,
    rows: {
      id?: string | null;
      name: string;
      kind: string;
      journalId: string;
      sequence: number;
      active: boolean;
    }[],
  ) {
    const config = await this.config(tx, configId);
    for (const [i, r] of rows.entries())
      await assertCompanyJournal(
        tx,
        config.companyId,
        r.journalId,
        ["cash", "bank"],
        `methods.${i}.journalId`,
      );
    const existing = await this.methods(tx, configId, false);
    const keep = new Set(rows.map((r) => r.id).filter(Boolean));
    for (const old of existing.filter((x) => !keep.has(x.id))) {
      const [used] = await tx.select({ id: PAY.id }).from(PAY).where(eq(PAY.methodId, old.id)).limit(1);
      if (used)
        await tx
          .update(M)
          .set({ active: false, updatedAt: sql`now()` })
          .where(eq(M.id, old.id));
      else await tx.delete(M).where(eq(M.id, old.id));
    }
    for (const r of rows) {
      const values = {
        name: r.name,
        kind: r.kind as (typeof M.$inferInsert)["kind"],
        journalId: r.journalId,
        sequence: r.sequence,
        active: r.active,
      };
      if (r.id && existing.some((x) => x.id === r.id))
        await tx
          .update(M)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(M.id, r.id));
      else await tx.insert(M).values({ ...values, configId });
    }
    return this.methods(tx, configId, false);
  }

  /** Pelanggan umum kasir (dibuat sekali bila belum diatur). */
  private async walkIn(tx: Db, config: PosConfig) {
    if (config.partnerId) return config.partnerId;
    const name = "Pelanggan Umum";
    const [found] = await tx
      .select({ id: schema.partners.id })
      .from(schema.partners)
      .where(
        and(
          eq(schema.partners.name, name),
          or(isNull(schema.partners.companyId), eq(schema.partners.companyId, config.companyId)),
        ),
      )
      .limit(1);
    const id =
      found?.id ??
      (
        await tx
          .insert(schema.partners)
          .values({ name, isCustomer: true, companyId: config.companyId })
          .returning({ id: schema.partners.id })
      )[0]!.id;
    await tx
      .update(C)
      .set({ partnerId: id, updatedAt: sql`now()` })
      .where(eq(C.id, config.id));
    return id;
  }

  // ---- Katalog ----

  /** Produk yang bisa dijual di kasir: harga (daftar harga kasir), pajak, stok gudang kasir, barcode. */
  async catalog(tx: Db, configId: string) {
    const config = await this.config(tx, configId);
    const books = await loadBooks(tx, config.companyId);
    const pricelist = await this.pricelist(tx, config);
    const [wh] = await tx
      .select()
      .from(schema.warehouses)
      .where(eq(schema.warehouses.id, config.warehouseId));
    const products = await tx
      .select()
      .from(P)
      .where(
        and(
          eq(P.active, true),
          eq(P.isVariantTemplate, false),
          or(isNull(P.companyId), eq(P.companyId, config.companyId)),
        ),
      )
      .orderBy(asc(P.name))
      .limit(5000);
    const stock = new Map(
      (
        await tx
          .select({
            productId: schema.stockQuants.productId,
            qty: sql<string>`sum(${schema.stockQuants.quantity})`,
          })
          .from(schema.stockQuants)
          .where(eq(schema.stockQuants.locationId, wh!.lotStockId!))
          .groupBy(schema.stockQuants.productId)
      ).map((r) => [r.productId, Number(r.qty)]),
    );
    const categories = new Map(
      (
        await tx
          .select({ id: schema.productCategories.id, name: schema.productCategories.name })
          .from(schema.productCategories)
      ).map((c) => [c.id, c.name]),
    );
    const today = businessToday();
    const taxIds = books.settings.defaultSaleTaxId ? [books.settings.defaultSaleTaxId] : [];
    const items = [];
    for (const p of products)
      items.push({
        id: p.id,
        sku: p.sku,
        name: p.name,
        barcode: p.barcode,
        category: p.categoryId ? (categories.get(p.categoryId) ?? null) : null,
        productType: p.productType,
        tracking: p.tracking,
        price: Number(await this.pricelists.priceFor(tx, pricelist, p, "1", today, books.currencyCode)),
        taxIds,
        stock: p.productType === "storable" ? (stock.get(p.id) ?? 0) : null,
      });
    const [company] = await tx
      .select({
        name: schema.companies.name,
        npwp: schema.companies.npwp,
        street: schema.companies.street,
        city: schema.companies.city,
      })
      .from(schema.companies)
      .where(eq(schema.companies.id, config.companyId));
    return {
      company,
      config: {
        id: config.id,
        name: config.name,
        pricesIncludeTax: config.pricesIncludeTax,
        receiptHeader: config.receiptHeader,
        receiptFooter: config.receiptFooter,
      },
      currency: { code: books.currencyCode, decimals: books.decimals },
      taxes: await this.taxRules(tx, taxIds),
      methods: (await this.methods(tx, config.id)).map((m) => ({ id: m.id, name: m.name, kind: m.kind })),
      products: items,
    };
  }

  private async pricelist(tx: Db, config: PosConfig) {
    if (!config.pricelistId) return null;
    const [pl] = await tx
      .select()
      .from(schema.pricelists)
      .where(eq(schema.pricelists.id, config.pricelistId));
    return pl ?? null;
  }

  private async taxRules(tx: Db, ids: string[]) {
    if (!ids.length) return [];
    return tx
      .select({
        id: schema.taxes.id,
        name: schema.taxes.name,
        amount: schema.taxes.amount,
        baseRatio: schema.taxes.baseRatio,
        accountId: schema.taxes.accountId,
      })
      .from(schema.taxes)
      .where(inArray(schema.taxes.id, [...new Set(ids)]));
  }

  async barcode(tx: Db, code: string) {
    const r = await lookupBarcode(tx, currentContext().companyId, code.trim());
    if (!r) throw new NotFoundException(`Kode ${code} tidak ditemukan`);
    return { productId: r.product.id, name: r.product.name, lot: r.lot };
  }

  // ---- Sesi ----

  async session(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(S)
      .where(and(eq(S.id, id), eq(S.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Sesi kasir tidak ditemukan");
    return row;
  }

  /** Kasir hanya menjalankan sesinya sendiri; pengelola kasir boleh semua. */
  private assertOperator(session: PosSession) {
    const ctx = currentContext();
    if (session.userId !== ctx.userId && !hasPermission(ctx.permissions, "pos.manage"))
      throw new ForbiddenException("Sesi kasir ini milik kasir lain");
  }

  private async lockOpen(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(S)
      .where(and(eq(S.id, id), eq(S.companyId, currentContext().companyId)))
      .for("update");
    if (!row) throw new NotFoundException("Sesi kasir tidak ditemukan");
    if (row.state !== "open") throw new BadRequestException("Sesi kasir sudah ditutup");
    this.assertOperator(row);
    return row;
  }

  async open(tx: Db, input: z.infer<typeof posOpenSessionSchema>) {
    const config = await this.config(tx, input.configId);
    if (!config.active) throw fieldError("configId", "Kasir tidak aktif");
    const methods = await this.methods(tx, config.id);
    if (!methods.length) throw fieldError("configId", "Kasir belum punya metode pembayaran");
    const [already] = await tx
      .select({ id: S.id, name: S.name })
      .from(S)
      .where(and(eq(S.configId, config.id), eq(S.state, "open")));
    if (already) throw new BadRequestException(`Kasir ini masih punya sesi terbuka (${already.name})`);
    if (input.openingCash > 0 && !methods.some((m) => m.kind === "cash"))
      throw fieldError("openingCash", "Kasir tanpa metode tunai tidak memakai saldo awal kas");
    const name = await this.sequences.next(tx, "pos.session", config.companyId, new Date(), "POS");
    const [row] = await tx
      .insert(S)
      .values({
        companyId: config.companyId,
        configId: config.id,
        name,
        userId: currentContext().userId,
        openingCash: input.openingCash.toFixed(2),
        note: input.note ?? null,
      })
      .returning();
    return row!;
  }

  /** Ringkasan sesi: jumlah transaksi, total, per metode bayar, kas masuk/keluar, kas seharusnya. */
  async summary(tx: Db, id: string) {
    const session = await this.session(tx, id);
    const config = await this.config(tx, session.configId);
    const methods = await this.methods(tx, config.id, false);
    const orders = await tx
      .select({
        id: O.id,
        state: O.state,
        total: O.amountTotal,
        untaxed: O.amountUntaxed,
        tax: O.amountTax,
        change: O.amountChange,
      })
      .from(O)
      .where(eq(O.sessionId, id));
    const pays = orders.length
      ? await tx
          .select({ orderId: PAY.orderId, methodId: PAY.methodId, amount: PAY.amount })
          .from(PAY)
          .where(
            inArray(
              PAY.orderId,
              orders.map((o) => o.id),
            ),
          )
      : [];
    const cash = await tx.select().from(CM).where(eq(CM.sessionId, id)).orderBy(asc(CM.createdAt));
    const net = this.netPayments(orders, pays, methods);
    const byMethod = methods
      .map((m) => ({
        methodId: m.id,
        name: m.name,
        kind: m.kind,
        amount: net
          .filter((p) => p.methodId === m.id)
          .reduce((a, p) => a.plus(p.amount), d(0))
          .toNumber(),
      }))
      .filter((m) => m.amount !== 0 || methods.find((x) => x.id === m.methodId)!.active);
    const cashIn = cash.filter((c) => c.kind === "in").reduce((a, c) => a.plus(c.amount), d(0));
    const cashOut = cash.filter((c) => c.kind === "out").reduce((a, c) => a.plus(c.amount), d(0));
    const cashMethodIds = new Set(methods.filter((m) => m.kind === "cash").map((m) => m.id));
    const cashPaid = pays
      .filter((p) => cashMethodIds.has(p.methodId))
      .reduce((a, p) => a.plus(p.amount), d(0));
    const change = orders.reduce((a, o) => a.plus(o.change), d(0));
    return {
      ...session,
      config: { id: config.id, name: config.name },
      orders: orders.length,
      invoiced: orders.filter((o) => o.state === "invoiced").length,
      amountTotal: orders.reduce((a, o) => a.plus(o.total), d(0)).toNumber(),
      amountUntaxed: orders.reduce((a, o) => a.plus(o.untaxed), d(0)).toNumber(),
      amountTax: orders.reduce((a, o) => a.plus(o.tax), d(0)).toNumber(),
      byMethod,
      cashMoves: cash,
      cashIn: cashIn.toNumber(),
      cashOut: cashOut.toNumber(),
      expectedCash: Number(
        expectedCash({ opening: session.openingCash, cashPayments: cashPaid, change, cashIn, cashOut }),
      ),
    };
  }

  /** Pembayaran bersih per order: kembalian mengurangi pembayaran tunai order itu. */
  private netPayments(
    orders: { id: string; change: string }[],
    pays: { orderId: string; methodId: string; amount: string }[],
    methods: { id: string; kind: string }[],
  ) {
    const cashIds = new Set(methods.filter((m) => m.kind === "cash").map((m) => m.id));
    const out: { orderId: string; methodId: string; amount: Decimal }[] = [];
    for (const o of orders) {
      let change = d(o.change);
      for (const p of pays.filter((x) => x.orderId === o.id)) {
        let amount = d(p.amount);
        if (change.gt(0) && cashIds.has(p.methodId)) {
          const take = Decimal.min(change, amount);
          amount = amount.minus(take);
          change = change.minus(take);
        }
        out.push({ orderId: o.id, methodId: p.methodId, amount });
      }
    }
    return out;
  }

  async cashMove(tx: Db, sessionId: string, input: z.infer<typeof posCashMoveSchema>) {
    const session = await this.lockOpen(tx, sessionId);
    const methods = await this.methods(tx, session.configId);
    if (!methods.some((m) => m.kind === "cash"))
      throw new BadRequestException("Kasir ini tidak memakai kas tunai");
    if (input.kind === "out") {
      const s = await this.summary(tx, sessionId);
      if (input.amount > s.expectedCash) throw fieldError("amount", "Kas di laci tidak cukup");
    }
    const [row] = await tx
      .insert(CM)
      .values({
        sessionId,
        kind: input.kind,
        amount: input.amount.toFixed(2),
        reason: input.reason,
        userId: currentContext().userId,
      })
      .returning();
    return row!;
  }

  // ---- Transaksi ----

  /** Transaksi kasir; mengirim ulang `clientUid` yang sama mengembalikan transaksi yang sudah tersimpan. */
  async createOrder(tx: Db, input: PosOrderInput) {
    const [dup] = await tx.select({ id: O.id }).from(O).where(eq(O.clientUid, input.clientUid));
    if (dup) return this.order(tx, dup.id);
    const session = await this.lockOpen(tx, input.sessionId);
    const config = await this.config(tx, session.configId);
    const books = await loadBooks(tx, config.companyId);
    const ctx = currentContext();
    if (input.lines.some((l) => l.quantity < 0))
      throw fieldError("lines", "Retur barang belum didukung di kasir; gunakan retur pengiriman");
    const orderedAt = input.orderedAt ? new Date(input.orderedAt) : new Date();
    if (
      orderedAt.getTime() < session.openedAt.getTime() - 60_000 ||
      orderedAt.getTime() > Date.now() + 5 * 60_000
    )
      throw fieldError("orderedAt", "Waktu transaksi di luar sesi kasir");
    const date = businessToday(orderedAt);

    // Produk & harga (harga daftar kasir; ubah harga hanya untuk pengelola kasir).
    const productIds = [...new Set(input.lines.map((l) => l.productId))];
    const products = await tx.select().from(P).where(inArray(P.id, productIds));
    const pricelist = await this.pricelist(tx, config);
    const manage = hasPermission(ctx.permissions, "pos.manage");
    const taxIds = books.settings.defaultSaleTaxId ? [books.settings.defaultSaleTaxId] : [];
    const lines = [];
    for (const [i, l] of input.lines.entries()) {
      const p = products.find((x) => x.id === l.productId);
      if (!p || !p.active || (p.companyId && p.companyId !== config.companyId))
        throw fieldError(`lines.${i}.productId`, "Produk tidak ditemukan");
      if (p.isVariantTemplate) throw fieldError(`lines.${i}.productId`, "Pilih varian produk");
      if (p.tracking !== "none" && p.productType === "storable" && !l.lotId)
        throw fieldError(`lines.${i}.lotId`, `Pilih nomor lot/serial untuk ${p.name}`);
      if (p.tracking === "serial" && Math.abs(l.quantity) !== 1)
        throw fieldError(`lines.${i}.quantity`, "Produk bernomor serial dijual satu per satu");
      const list = await this.pricelists.priceFor(
        tx,
        pricelist,
        p,
        String(l.quantity),
        date,
        books.currencyCode,
      );
      const price = manage && l.priceUnit !== undefined ? d(l.priceUnit).toFixed(2) : list;
      lines.push({ product: p, input: l, price, taxIds });
    }
    const taxes = await this.taxRules(tx, taxIds);
    const totals = posTotals(
      lines.map((l) => ({
        quantity: l.input.quantity,
        priceUnit: l.price,
        discount: l.input.discount,
        taxIds: l.taxIds,
      })),
      taxes,
      { includeTax: config.pricesIncludeTax, invoice: input.invoice, decimals: books.decimals },
    );

    // Pembayaran.
    const methods = await this.methods(tx, config.id);
    for (const [i, p] of input.payments.entries())
      if (!methods.some((m) => m.id === p.methodId))
        throw fieldError(`payments.${i}.methodId`, "Metode pembayaran tidak tersedia di kasir ini");
    const pay = posChange(
      totals.amountTotal,
      input.payments.map((p) => ({
        amount: p.amount,
        cash: methods.find((m) => m.id === p.methodId)!.kind === "cash",
      })),
    );
    if (pay.error) throw fieldError("payments", pay.error);

    const partnerId = input.partnerId ?? (await this.walkIn(tx, config));
    if (input.partnerId) await assertPartner(tx, config.companyId, input.partnerId);
    const name = await this.sequences.next(
      tx,
      `pos.order.${config.id}`,
      config.companyId,
      orderedAt,
      "STRUK",
    );
    const [order] = await tx
      .insert(O)
      .values({
        companyId: config.companyId,
        sessionId: session.id,
        name,
        clientUid: input.clientUid,
        orderedAt,
        userId: ctx.userId,
        partnerId: input.partnerId ?? null,
        amountUntaxed: totals.amountUntaxed,
        amountTax: totals.amountTax,
        amountTotal: totals.amountTotal,
        amountPaid: pay.paid,
        amountChange: pay.change,
        state: input.invoice ? "invoiced" : "paid",
        pricesIncludeTax: config.pricesIncludeTax,
        taxes: totals.taxes,
        note: input.note ?? null,
      })
      .returning();
    await tx.insert(L).values(
      lines.map((l, i) => ({
        orderId: order!.id,
        productId: l.product.id,
        lotId: l.input.lotId ?? null,
        name: l.product.name,
        quantity: d(l.input.quantity).toFixed(4),
        priceUnit: d(l.price).toFixed(2),
        discount: d(l.input.discount).toFixed(2),
        taxIds: l.taxIds,
        priceSubtotal: totals.lines[i]!.subtotal,
        priceTax: totals.lines[i]!.tax,
        priceTotal: totals.lines[i]!.total,
        sequence: (i + 1) * 10,
      })),
    );
    await tx.insert(PAY).values(
      input.payments.map((p) => ({
        orderId: order!.id,
        methodId: p.methodId,
        amount: d(p.amount).toFixed(2),
      })),
    );

    // Stok keluar seketika (satu baris gerak per produk; lot dari baris kasir).
    const goods = lines.filter((l) => l.product.productType !== "service");
    let pickingId: string | null = null;
    if (goods.length) {
      const byProduct = new Map<string, { qty: Decimal; lots: Map<string, Decimal> }>();
      for (const l of goods) {
        const e = byProduct.get(l.product.id) ?? { qty: d(0), lots: new Map() };
        e.qty = e.qty.plus(l.input.quantity);
        if (l.input.lotId)
          e.lots.set(l.input.lotId, (e.lots.get(l.input.lotId) ?? d(0)).plus(l.input.quantity));
        byProduct.set(l.product.id, e);
      }
      const picking = await this.stock.createPicking(tx, {
        companyId: config.companyId,
        pickingType: "outgoing",
        warehouseId: config.warehouseId,
        partnerId,
        scheduledDate: date,
        origin: name,
        moves: [...byProduct.entries()].map(([productId, e]) => ({ productId, quantity: e.qty.toFixed(4) })),
      });
      if (picking) {
        pickingId = picking.id;
        const moves = await tx
          .select({
            id: schema.stockMoves.id,
            productId: schema.stockMoves.productId,
            quantity: schema.stockMoves.quantity,
          })
          .from(schema.stockMoves)
          .where(eq(schema.stockMoves.pickingId, picking.id));
        await this.stock.validate(tx, picking.id, {
          createBackorder: false,
          date,
          moves: moves.map((m) => {
            const e = byProduct.get(m.productId)!;
            return {
              id: m.id,
              quantityDone: m.quantity,
              lots: e.lots.size
                ? [...e.lots.entries()].map(([lotId, q]) => ({ lotId, quantity: q.toFixed(4) }))
                : undefined,
            };
          }),
        });
      }
    }

    // Faktur atas permintaan pembeli: faktur + pembayaran per metode (tidak ikut jurnal ringkasan sesi).
    let invoiceMoveId: string | null = null;
    if (input.invoice) {
      invoiceMoveId = await this.moves.createInvoice(
        tx,
        {
          moveType: "out_invoice",
          partnerId,
          date,
          ref: name,
          lines: lines.map((l) => {
            const unit = config.pricesIncludeTax ? posPriceExcluded(l.price, l.taxIds, taxes) : d(l.price);
            return {
              productId: l.product.id,
              name: l.product.name,
              quantity: d(l.input.quantity).toFixed(4),
              priceUnit: unit.toFixed(2),
              discount: d(l.input.discount).toFixed(2),
              taxIds: l.taxIds,
              branchId: config.branchId,
            };
          }),
        } as Parameters<MoveService["createInvoice"]>[1],
        config.companyId,
        { invoiceOrigin: name },
      );
      await this.moves.post(tx, invoiceMoveId);
      const net = this.netPayments(
        [{ id: order!.id, change: pay.change }],
        input.payments.map((p) => ({ orderId: order!.id, methodId: p.methodId, amount: String(p.amount) })),
        methods,
      );
      for (const p of net.filter((x) => x.amount.gt(0)))
        await this.payments.register(tx, {
          paymentType: "inbound",
          partnerId,
          journalId: methods.find((m) => m.id === p.methodId)!.journalId,
          amount: p.amount.toFixed(2),
          date,
          memo: name,
          moveIds: [invoiceMoveId],
        });
    }
    await tx
      .update(O)
      .set({ pickingId, invoiceMoveId, updatedAt: sql`now()` })
      .where(eq(O.id, order!.id));
    return this.order(tx, order!.id);
  }

  /**
   * Retur dari struk: transaksi bernilai negatif yang menunjuk baris asal (maks. sisa yang belum diretur), barang masuk
   * kembali ke gudang lewat retur pengiriman, pengembalian dana ikut jurnal ringkasan sesi berjalan.
   */
  async refund(tx: Db, originalId: string, input: PosRefundInput) {
    const [dup] = await tx.select({ id: O.id }).from(O).where(eq(O.clientUid, input.clientUid));
    if (dup) return this.order(tx, dup.id);
    const session = await this.lockOpen(tx, input.sessionId);
    const [orig] = await tx
      .select()
      .from(O)
      .where(and(eq(O.id, originalId), eq(O.companyId, session.companyId)))
      .for("update");
    if (!orig) throw new NotFoundException("Transaksi kasir tidak ditemukan");
    if (orig.refundOfId) throw new BadRequestException("Transaksi retur tidak bisa diretur lagi");
    if (orig.state === "invoiced")
      throw new BadRequestException("Transaksi berfaktur diretur lewat nota kredit fakturnya");
    const [origSession] = await tx.select().from(S).where(eq(S.id, orig.sessionId));
    const origConfig = await this.config(tx, origSession!.configId);
    const books = await loadBooks(tx, session.companyId);
    const origLines = await tx.select().from(L).where(eq(L.orderId, orig.id));
    const refunded = new Map(
      (
        await tx
          .select({ id: L.refundLineId, qty: sql<string>`coalesce(sum(-${L.quantity}), 0)` })
          .from(L)
          .where(
            inArray(
              L.refundLineId,
              origLines.map((l) => l.id),
            ),
          )
          .groupBy(L.refundLineId)
      ).map((r) => [r.id!, d(r.qty)]),
    );
    const picked: { line: (typeof origLines)[number]; quantity: Decimal }[] = [];
    for (const [i, r] of input.lines.entries()) {
      const line = origLines.find((l) => l.id === r.lineId);
      if (!line) throw fieldError(`lines.${i}.lineId`, "Baris tidak ada di struk ini");
      const left = d(line.quantity).minus(refunded.get(line.id) ?? 0);
      if (d(r.quantity).gt(left))
        throw fieldError(`lines.${i}.quantity`, `Melebihi jumlah yang bisa diretur (${left.toFixed()})`);
      picked.push({ line, quantity: d(r.quantity) });
    }
    const taxes = await this.taxRules(
      tx,
      picked.flatMap((p) => p.line.taxIds),
    );
    const totals = posTotals(
      picked.map((p) => ({
        quantity: p.quantity.neg(),
        priceUnit: p.line.priceUnit,
        discount: p.line.discount,
        taxIds: p.line.taxIds,
      })),
      taxes,
      { includeTax: orig.pricesIncludeTax ?? origConfig.pricesIncludeTax, decimals: books.decimals },
    );
    const methods = await this.methods(tx, session.configId);
    for (const [i, p] of input.payments.entries())
      if (!methods.some((m) => m.id === p.methodId))
        throw fieldError(`payments.${i}.methodId`, "Metode pembayaran tidak tersedia di kasir ini");
    // Satu metode tanpa nominal = seluruh nilai retur.
    const refundTotal = d(totals.amountTotal).neg().toNumber();
    if (input.payments.length === 1 && input.payments[0]!.amount === undefined)
      input.payments[0]!.amount = refundTotal;
    if (input.payments.some((p) => p.amount === undefined))
      throw fieldError("payments", "Isi nominal tiap metode pengembalian dana");
    const payments = input.payments as { methodId: string; amount: number }[];
    const pay = posChange(
      totals.amountTotal,
      payments.map((p) => ({
        amount: -p.amount,
        cash: methods.find((m) => m.id === p.methodId)!.kind === "cash",
      })),
    );
    if (pay.error) throw fieldError("payments", pay.error);
    if (payments.some((p) => methods.find((m) => m.id === p.methodId)!.kind === "cash")) {
      const cash = payments
        .filter((p) => methods.find((m) => m.id === p.methodId)!.kind === "cash")
        .reduce((a, p) => a + p.amount, 0);
      if (cash > (await this.summary(tx, session.id)).expectedCash)
        throw fieldError("payments", "Kas di laci tidak cukup");
    }

    const orderedAt = input.orderedAt ? new Date(input.orderedAt) : new Date();
    const date = businessToday(orderedAt);
    const config = await this.config(tx, session.configId);
    const name = await this.sequences.next(
      tx,
      `pos.order.${config.id}`,
      config.companyId,
      orderedAt,
      "STRUK",
    );
    const [order] = await tx
      .insert(O)
      .values({
        companyId: session.companyId,
        sessionId: session.id,
        name,
        clientUid: input.clientUid,
        orderedAt,
        userId: currentContext().userId,
        partnerId: orig.partnerId,
        amountUntaxed: totals.amountUntaxed,
        amountTax: totals.amountTax,
        amountTotal: totals.amountTotal,
        amountPaid: pay.paid,
        amountChange: "0",
        refundOfId: orig.id,
        pricesIncludeTax: orig.pricesIncludeTax ?? origConfig.pricesIncludeTax,
        taxes: totals.taxes,
        note: input.reason ?? null,
      })
      .returning();
    await tx.insert(L).values(
      picked.map((p, i) => ({
        orderId: order!.id,
        productId: p.line.productId,
        lotId: p.line.lotId,
        name: p.line.name,
        quantity: p.quantity.neg().toFixed(4),
        priceUnit: p.line.priceUnit,
        discount: p.line.discount,
        taxIds: p.line.taxIds,
        priceSubtotal: totals.lines[i]!.subtotal,
        priceTax: totals.lines[i]!.tax,
        priceTotal: totals.lines[i]!.total,
        refundLineId: p.line.id,
        sequence: (i + 1) * 10,
      })),
    );
    await tx.insert(PAY).values(
      payments.map((p) => ({
        orderId: order!.id,
        methodId: p.methodId,
        amount: (-p.amount).toFixed(2),
      })),
    );

    // Barang kembali ke gudang (retur pengiriman asal).
    let pickingId: string | null = null;
    if (orig.pickingId) {
      const moves = await tx
        .select({ id: schema.stockMoves.id, productId: schema.stockMoves.productId })
        .from(schema.stockMoves)
        .where(and(eq(schema.stockMoves.pickingId, orig.pickingId), eq(schema.stockMoves.state, "done")));
      const byProduct = new Map<string, { qty: Decimal; lots: Map<string, Decimal> }>();
      for (const p of picked) {
        if (!moves.some((m) => m.productId === p.line.productId)) continue;
        const e = byProduct.get(p.line.productId) ?? { qty: d(0), lots: new Map() };
        e.qty = e.qty.plus(p.quantity);
        if (p.line.lotId) e.lots.set(p.line.lotId, (e.lots.get(p.line.lotId) ?? d(0)).plus(p.quantity));
        byProduct.set(p.line.productId, e);
      }
      if (byProduct.size) {
        const ret = await this.stock.createReturn(tx, orig.pickingId, {
          lines: [...byProduct.entries()].map(([productId, e]) => ({
            moveId: moves.find((m) => m.productId === productId)!.id,
            quantity: e.qty.toFixed(4),
          })),
        });
        pickingId = ret.id;
        const retMoves = await tx
          .select({
            id: schema.stockMoves.id,
            productId: schema.stockMoves.productId,
            quantity: schema.stockMoves.quantity,
          })
          .from(schema.stockMoves)
          .where(eq(schema.stockMoves.pickingId, ret.id));
        await this.stock.validate(tx, ret.id, {
          createBackorder: false,
          date,
          moves: retMoves.map((m) => {
            const e = byProduct.get(m.productId)!;
            return {
              id: m.id,
              quantityDone: m.quantity,
              lots: e.lots.size
                ? [...e.lots.entries()].map(([lotId, q]) => ({ lotId, quantity: q.toFixed(4) }))
                : undefined,
            };
          }),
        });
      }
    }
    await tx
      .update(O)
      .set({ pickingId, updatedAt: sql`now()` })
      .where(eq(O.id, order!.id));
    return this.order(tx, order!.id);
  }

  async order(tx: Db, id: string) {
    const [row] = await tx
      .select({
        order: O,
        session: S.name,
        configId: S.configId,
        partner: schema.partners.name,
        refundOf: sql<string | null>`(select r.name from pos_orders r where r.id = ${O.refundOfId})`,
      })
      .from(O)
      .innerJoin(S, eq(S.id, O.sessionId))
      .leftJoin(schema.partners, eq(schema.partners.id, O.partnerId))
      .where(and(eq(O.id, id), eq(O.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Transaksi kasir tidak ditemukan");
    const lines = await tx
      .select({ line: L, lot: schema.stockLots.name })
      .from(L)
      .leftJoin(schema.stockLots, eq(schema.stockLots.id, L.lotId))
      .where(eq(L.orderId, id))
      .orderBy(asc(L.sequence));
    const pays = await tx
      .select({ id: PAY.id, methodId: PAY.methodId, amount: PAY.amount, name: M.name, kind: M.kind })
      .from(PAY)
      .innerJoin(M, eq(M.id, PAY.methodId))
      .where(eq(PAY.orderId, id));
    const [config] = await tx.select().from(C).where(eq(C.id, row.configId));
    const [company] = await tx
      .select({
        name: schema.companies.name,
        npwp: schema.companies.npwp,
        street: schema.companies.street,
        city: schema.companies.city,
      })
      .from(schema.companies)
      .where(eq(schema.companies.id, row.order.companyId));
    return {
      ...row.order,
      session: row.session,
      partner: row.partner,
      refundOf: row.refundOf,
      /** Sisa jumlah per baris yang masih bisa diretur. */
      refundable: await this.refundable(
        tx,
        lines.map((l) => l.line),
      ),
      lines: lines.map((l) => ({ ...l.line, lot: l.lot })),
      payments: pays,
      receipt: {
        company,
        configName: config?.name ?? "",
        header: config?.receiptHeader ?? null,
        footer: config?.receiptFooter ?? null,
        pricesIncludeTax: config?.pricesIncludeTax ?? true,
      },
    };
  }

  private async refundable(tx: Db, lines: (typeof L.$inferSelect)[]) {
    if (!lines.length || lines.some((l) => d(l.quantity).lt(0))) return {};
    const rows = await tx
      .select({ id: L.refundLineId, qty: sql<string>`coalesce(sum(-${L.quantity}), 0)` })
      .from(L)
      .where(
        inArray(
          L.refundLineId,
          lines.map((l) => l.id),
        ),
      )
      .groupBy(L.refundLineId);
    return Object.fromEntries(
      lines.map((l) => [
        l.id,
        d(l.quantity)
          .minus(rows.find((r) => r.id === l.id)?.qty ?? 0)
          .toNumber(),
      ]),
    );
  }

  // ---- Tutup sesi ----

  /**
   * Tutup sesi: jurnal ringkasan penjualan (Dr kas/bank per metode bersih kembalian, Cr pendapatan & PPN Keluaran),
   * kas masuk/keluar (lawan: akun bank pertama atau akun selisih), dan selisih kas dihitung vs seharusnya.
   */
  async close(tx: Db, id: string, input: z.infer<typeof posCloseSessionSchema>) {
    const session = await this.lockOpen(tx, id);
    const config = await this.config(tx, session.configId);
    const books = await loadBooks(tx, config.companyId);
    const methods = await this.methods(tx, config.id, false);
    const cashMethod =
      methods.find((m) => m.kind === "cash" && m.active) ?? methods.find((m) => m.kind === "cash");
    const summary = await this.summary(tx, id);
    const counted = cashMethod ? d(input.countedCash) : d(summary.expectedCash);
    const difference = counted.minus(summary.expectedCash);

    const journals = new Map(
      (
        await tx
          .select({
            id: schema.journals.id,
            accountId: schema.journals.defaultAccountId,
            type: schema.journals.journalType,
          })
          .from(schema.journals)
          .where(eq(schema.journals.companyId, config.companyId))
      ).map((j) => [j.id, j]),
    );
    const accountOf = (journalId: string) => {
      const acc = journals.get(journalId)?.accountId;
      if (!acc) throw new BadRequestException("Jurnal metode bayar belum punya akun kas/bank");
      return acc;
    };
    const income =
      journals.get(config.journalId ?? "")?.type === "sale"
        ? journals.get(config.journalId!)!.accountId
        : (journals.get(books.settings.saleJournalId ?? "")?.accountId ?? null);
    const accountByCode = async (code: string) =>
      (
        await tx
          .select({ id: schema.accounts.id })
          .from(schema.accounts)
          .where(and(eq(schema.accounts.companyId, config.companyId), eq(schema.accounts.code, code)))
      )[0]?.id ?? null;
    const differenceAccount = config.differenceAccountId ?? (await accountByCode("4-9000"));

    // Transaksi tanpa faktur dalam sesi.
    const orders = await tx
      .select({
        id: O.id,
        change: O.amountChange,
        untaxed: O.amountUntaxed,
        taxes: O.taxes,
        pricesIncludeTax: O.pricesIncludeTax,
      })
      .from(O)
      .where(and(eq(O.sessionId, id), eq(O.state, "paid")));
    const lines: {
      accountId: string;
      name: string;
      debit: Decimal;
      credit: Decimal;
      taxLineId?: string;
    }[] = [];
    const add = (accountId: string, name: string, amount: Decimal, taxLineId?: string) => {
      if (amount.isZero()) return;
      const found = lines.find(
        (l) => l.accountId === accountId && l.name === name && l.taxLineId === taxLineId,
      );
      const debit = amount.gt(0) ? amount : d(0);
      const credit = amount.lt(0) ? amount.abs() : d(0);
      if (found) {
        const net = found.debit.minus(found.credit).plus(amount);
        found.debit = net.gt(0) ? net : d(0);
        found.credit = net.lt(0) ? net.abs() : d(0);
      } else lines.push({ accountId, name, debit, credit, taxLineId });
    };
    if (orders.length) {
      if (!income)
        throw new BadRequestException("Akun pendapatan kasir belum diatur (jurnal penjualan tanpa akun)");
      const pays = await tx
        .select({ orderId: PAY.orderId, methodId: PAY.methodId, amount: PAY.amount })
        .from(PAY)
        .where(
          inArray(
            PAY.orderId,
            orders.map((o) => o.id),
          ),
        );
      for (const p of this.netPayments(orders, pays, methods)) {
        const m = methods.find((x) => x.id === p.methodId)!;
        add(accountOf(m.journalId), `Penjualan kasir ${session.name} · ${m.name}`, p.amount);
      }
      add(
        income,
        `Penjualan kasir ${session.name}`,
        orders.reduce((a, o) => a.minus(o.untaxed), d(0)),
      );
      // PPN per tarif diambil dari struk; struk lama tanpa rincian dihitung ulang dari baris tersimpan.
      const orderLines = await tx
        .select({
          orderId: L.orderId,
          quantity: L.quantity,
          priceUnit: L.priceUnit,
          discount: L.discount,
          taxIds: L.taxIds,
        })
        .from(L)
        .where(
          inArray(
            L.orderId,
            orders.map((o) => o.id),
          ),
        );
      const taxIds = [...new Set(orderLines.flatMap((l) => l.taxIds))];
      const taxes = await this.taxRules(tx, taxIds);
      for (const o of orders) {
        const orderTaxes =
          o.taxes ??
          posTotals(
            orderLines.filter((l) => l.orderId === o.id),
            taxes,
            { includeTax: o.pricesIncludeTax ?? config.pricesIncludeTax, decimals: books.decimals },
          ).taxes;
        for (const x of orderTaxes) {
          const tax = taxes.find((r) => r.id === x.taxId)!;
          if (!tax.accountId) throw new BadRequestException(`Pajak ${tax.name} belum punya akun`);
          add(tax.accountId, `${tax.name} kasir ${session.name}`, d(x.amount).neg(), tax.id);
        }
      }
    }
    if (cashMethod) {
      const cashAccount = accountOf(cashMethod.journalId);
      const bank =
        [...journals.values()].find((j) => j.type === "bank" && j.accountId)?.accountId ?? differenceAccount;
      for (const c of summary.cashMoves) {
        if (!bank) throw new BadRequestException("Akun lawan kas masuk/keluar belum ada");
        const amt = c.kind === "in" ? d(c.amount) : d(c.amount).neg();
        add(cashAccount, `Kas ${c.kind === "in" ? "masuk" : "keluar"}: ${c.reason}`, amt);
        add(c.accountId ?? bank, `Kas ${c.kind === "in" ? "masuk" : "keluar"}: ${c.reason}`, amt.neg());
      }
      if (!difference.isZero()) {
        if (!differenceAccount) throw new BadRequestException("Akun selisih kas belum diatur di kasir");
        add(cashAccount, `Selisih kas ${session.name}`, difference);
        add(differenceAccount, `Selisih kas ${session.name}`, difference.neg());
      }
    }

    let moveId: string | null = null;
    if (lines.length) {
      const fmt = (v: Decimal) => v.toFixed(2);
      moveId = await this.moves.createEntry(
        tx,
        {
          journalId:
            config.journalId && journals.get(config.journalId)?.type === "general"
              ? config.journalId
              : undefined,
          date: businessToday(),
          ref: session.name,
          narration: `Ringkasan kasir ${config.name} · ${session.name}`,
          lines: lines.map((l) => ({
            accountId: l.accountId,
            name: l.name,
            debit: fmt(l.debit),
            credit: fmt(l.credit),
            branchId: config.branchId,
            taxLineId: l.taxLineId,
          })),
        } as Parameters<MoveService["createEntry"]>[1],
        config.companyId,
      );
      await this.moves.post(tx, moveId);
    }
    await tx
      .update(S)
      .set({
        state: "closed",
        closedAt: new Date(),
        closedBy: currentContext().userId,
        expectedCash: summary.expectedCash.toFixed(2),
        countedCash: counted.toFixed(2),
        difference: difference.toFixed(2),
        moveId,
        note: input.note ?? session.note,
        updatedAt: sql`now()`,
      })
      .where(eq(S.id, id));
    return this.summary(tx, id);
  }
}
