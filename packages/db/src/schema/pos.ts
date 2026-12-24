import { boolean, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

export const POS_PAYMENT_KINDS = ["cash", "bank", "qris", "card", "transfer"] as const;
export const POS_SESSION_STATES = ["open", "closed"] as const;
export const POS_ORDER_STATES = ["paid", "invoiced"] as const;

/** Kasir (titik penjualan): gudang stok, jurnal ringkasan, harga termasuk pajak, pelanggan umum, struk. */
export const posConfigs = pgTable("pos_configs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  warehouseId: uuid("warehouse_id").notNull(),
  journalId: uuid("journal_id"),
  pricesIncludeTax: boolean("prices_include_tax").notNull().default(true),
  pricelistId: uuid("pricelist_id"),
  partnerId: uuid("partner_id"),
  branchId: uuid("branch_id"),
  differenceAccountId: uuid("difference_account_id"),
  receiptHeader: text("receipt_header"),
  receiptFooter: text("receipt_footer"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

/** Metode bayar kasir → jurnal kas/bank tujuan. */
export const posPaymentMethods = pgTable("pos_payment_methods", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  configId: uuid("config_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: POS_PAYMENT_KINDS }).notNull().default("cash"),
  journalId: uuid("journal_id").notNull(),
  sequence: integer("sequence").notNull().default(10),
  active: boolean("active").notNull().default(true),
  ...audit,
});

/** Sesi kasir: dibuka dengan saldo awal, ditutup dengan kas dihitung → jurnal ringkasan. */
export const posSessions = pgTable("pos_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  configId: uuid("config_id").notNull(),
  name: text("name").notNull(),
  userId: uuid("user_id").notNull(),
  state: text("state", { enum: POS_SESSION_STATES }).notNull().default("open"),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: uuid("closed_by"),
  openingCash: numeric("opening_cash", { precision: 20, scale: 2 }).notNull().default("0"),
  expectedCash: numeric("expected_cash", { precision: 20, scale: 2 }),
  countedCash: numeric("counted_cash", { precision: 20, scale: 2 }),
  difference: numeric("difference", { precision: 20, scale: 2 }),
  moveId: uuid("move_id"),
  note: text("note"),
  ...audit,
});

/** Transaksi kasir (struk). `clientUid` membuat pengiriman ulang dari kasir idempoten. */
export const posOrders = pgTable("pos_orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  sessionId: uuid("session_id").notNull(),
  name: text("name").notNull(),
  clientUid: text("client_uid").notNull(),
  orderedAt: timestamp("ordered_at", { withTimezone: true }).notNull().defaultNow(),
  userId: uuid("user_id"),
  partnerId: uuid("partner_id"),
  amountUntaxed: numeric("amount_untaxed", { precision: 20, scale: 2 }).notNull().default("0"),
  amountTax: numeric("amount_tax", { precision: 20, scale: 2 }).notNull().default("0"),
  amountTotal: numeric("amount_total", { precision: 20, scale: 2 }).notNull().default("0"),
  amountPaid: numeric("amount_paid", { precision: 20, scale: 2 }).notNull().default("0"),
  amountChange: numeric("amount_change", { precision: 20, scale: 2 }).notNull().default("0"),
  state: text("state", { enum: POS_ORDER_STATES }).notNull().default("paid"),
  pickingId: uuid("picking_id"),
  invoiceMoveId: uuid("invoice_move_id"),
  refundOfId: uuid("refund_of_id"),
  /** Setelan harga saat transaksi & rincian PPN per tarif; dasar jurnal penutupan sesi dan retur. */
  pricesIncludeTax: boolean("prices_include_tax"),
  taxes: jsonb("taxes").$type<{ taxId: string; amount: string }[]>(),
  note: text("note"),
  ...audit,
});

export const posOrderLines = pgTable("pos_order_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  orderId: uuid("order_id").notNull(),
  productId: uuid("product_id").notNull(),
  lotId: uuid("lot_id"),
  name: text("name").notNull(),
  quantity: numeric("quantity", { precision: 16, scale: 4 }).notNull(),
  priceUnit: numeric("price_unit", { precision: 20, scale: 2 }).notNull(),
  discount: numeric("discount", { precision: 5, scale: 2 }).notNull().default("0"),
  taxIds: uuid("tax_ids").array().notNull().default([]),
  priceSubtotal: numeric("price_subtotal", { precision: 20, scale: 2 }).notNull().default("0"),
  priceTax: numeric("price_tax", { precision: 20, scale: 2 }).notNull().default("0"),
  priceTotal: numeric("price_total", { precision: 20, scale: 2 }).notNull().default("0"),
  refundLineId: uuid("refund_line_id"),
  sequence: integer("sequence").notNull().default(10),
});

export const posPayments = pgTable("pos_payments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  orderId: uuid("order_id").notNull(),
  methodId: uuid("method_id").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
});

/** Kas masuk/keluar di luar penjualan selama sesi (setor modal, ambil kas, bayar kecil). */
export const posCashMoves = pgTable("pos_cash_moves", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  sessionId: uuid("session_id").notNull(),
  kind: text("kind", { enum: ["in", "out"] }).notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  reason: text("reason").notNull(),
  accountId: uuid("account_id"),
  userId: uuid("user_id"),
  createdAt: audit.createdAt,
});
