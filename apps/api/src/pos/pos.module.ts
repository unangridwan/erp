import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { and, desc, eq, gte, inArray, lte, schema, sql } from "@erp/db";
import {
  hasPermission,
  posCashMoveSchema,
  posCloseSessionSchema,
  posConfigSchema,
  posOpenSessionSchema,
  posOrderSchema,
  posPaymentMethodSchema,
  posRefundSchema,
} from "@erp/shared";
import { z } from "zod";
import { AccountingModule } from "../accounting/accounting.module.js";
import { ActivityService, registerActivityModel } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { createCrudController } from "../common/crud.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { InventoryModule } from "../inventory/inventory.module.js";
import { SalesModule } from "../sales/sales.module.js";
import { SequenceService } from "../sequences/sequence.service.js";
import { PosService, validatePosConfig } from "./pos.service.js";

const S = schema.posSessions;
const O = schema.posOrders;

registerActivityModel("pos_config", "pos.manage");

/** Kasir: CRUD pengaturan (gudang, jurnal, harga termasuk pajak, pelanggan umum, struk). */
const ConfigsController = createCrudController({
  path: "pos-configs",
  model: "pos_config",
  table: schema.posConfigs,
  schema: posConfigSchema,
  read: "pos.read",
  write: "pos.manage",
  searchColumns: [schema.posConfigs.name],
  orderBy: schema.posConfigs.name,
  companyColumn: schema.posConfigs.companyId,
  perCompany: true,
  beforeSave: async (tx, values) => {
    await validatePosConfig(tx, values);
  },
  beforeDelete: async (tx, row) => {
    const [used] = await tx
      .select({ id: S.id })
      .from(S)
      .where(eq(S.configId, (row as { id: string }).id))
      .limit(1);
    if (used) throw new BadRequestException("Kasir sudah punya sesi; nonaktifkan saja");
  },
});

const methodsSchema = z.object({
  methods: z
    .array(posPaymentMethodSchema.omit({ configId: true }).extend({ id: z.string().uuid().nullish() }))
    .max(20),
});

@Controller("pos-configs")
class PaymentMethodsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(PosService) private readonly pos: PosService,
  ) {}

  @Get(":id/payment-methods")
  @RequirePermission("pos.read")
  list(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      await this.pos.config(tx, id);
      return this.pos.methods(tx, id, false);
    });
  }

  @Put(":id/payment-methods")
  @RequirePermission("pos.manage")
  save(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(methodsSchema, body);
    return this.tenantDb.run((tx) => this.pos.saveMethods(tx, id, input.methods));
  }
}

const listSchema = z.object({
  configId: z.string().uuid().optional(),
  state: z.enum(["open", "closed"]).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});

@Controller("pos")
class PosController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(PosService) private readonly pos: PosService,
  ) {}

  /** Kasir yang bisa dibuka + sesi terbukanya. */
  @Get("registers")
  @RequirePermission("pos.read")
  registers() {
    return this.tenantDb.run(async (tx) => {
      const ctx = currentContext();
      const configs = await tx
        .select()
        .from(schema.posConfigs)
        .where(and(eq(schema.posConfigs.companyId, ctx.companyId), eq(schema.posConfigs.active, true)))
        .orderBy(schema.posConfigs.name);
      const open = configs.length
        ? await tx
            .select({
              id: S.id,
              name: S.name,
              configId: S.configId,
              userId: S.userId,
              user: schema.users.name,
              openedAt: S.openedAt,
            })
            .from(S)
            .leftJoin(schema.users, eq(schema.users.id, S.userId))
            .where(
              and(
                eq(S.state, "open"),
                inArray(
                  S.configId,
                  configs.map((c) => c.id),
                ),
              ),
            )
        : [];
      return configs.map((c) => ({
        id: c.id,
        name: c.name,
        session: open.find((s) => s.configId === c.id) ?? null,
      }));
    });
  }

  @Get("configs/:id/catalog")
  @RequirePermission("pos.write")
  catalog(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.pos.catalog(tx, id));
  }

  @Get("barcode")
  @RequirePermission("pos.write")
  barcode(@Query("code") code: string) {
    if (!code?.trim() || code.length > 100) throw new BadRequestException("Kode kosong");
    return this.tenantDb.run((tx) => this.pos.barcode(tx, code));
  }

  @Get("sessions")
  @RequirePermission("pos.read")
  sessions(@Query() query: unknown) {
    const q = parse(listSchema, query);
    return this.tenantDb.run(async (tx) => {
      const ctx = currentContext();
      const own = !hasPermission(ctx.permissions, "pos.manage");
      const rows = await tx
        .select({
          id: S.id,
          name: S.name,
          state: S.state,
          openedAt: S.openedAt,
          closedAt: S.closedAt,
          openingCash: S.openingCash,
          countedCash: S.countedCash,
          difference: S.difference,
          moveId: S.moveId,
          config: schema.posConfigs.name,
          user: schema.users.name,
          orders: sql<number>`(select count(*)::int from pos_orders o where o.session_id = ${S.id})`,
          total: sql<string>`(select coalesce(sum(o.amount_total), 0) from pos_orders o where o.session_id = ${S.id})`,
        })
        .from(S)
        .innerJoin(schema.posConfigs, eq(schema.posConfigs.id, S.configId))
        .leftJoin(schema.users, eq(schema.users.id, S.userId))
        .where(
          and(
            eq(S.companyId, ctx.companyId),
            q.configId ? eq(S.configId, q.configId) : undefined,
            q.state ? eq(S.state, q.state) : undefined,
            q.from ? gte(sql`${S.openedAt}::date`, q.from) : undefined,
            q.to ? lte(sql`${S.openedAt}::date`, q.to) : undefined,
            own ? eq(S.userId, ctx.userId) : undefined,
          ),
        )
        .orderBy(desc(S.openedAt))
        .limit(500);
      return rows.map((r) => ({ ...r, total: Number(r.total) }));
    });
  }

  @Post("sessions")
  @RequirePermission("pos.write")
  open(@Body() body: unknown) {
    const input = parse(posOpenSessionSchema, body);
    return this.tenantDb.run((tx) => this.pos.open(tx, input));
  }

  @Get("sessions/:id")
  @RequirePermission("pos.read")
  session(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const s = await this.pos.summary(tx, id);
      const ctx = currentContext();
      if (s.userId !== ctx.userId && !hasPermission(ctx.permissions, "pos.manage"))
        throw new ForbiddenException("Sesi kasir ini milik kasir lain");
      return s;
    });
  }

  @Post("sessions/:id/cash-moves")
  @RequirePermission("pos.write")
  cashMove(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(posCashMoveSchema, body);
    return this.tenantDb.run((tx) => this.pos.cashMove(tx, id, input));
  }

  @Post("sessions/:id/close")
  @RequirePermission("pos.write")
  close(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(posCloseSessionSchema, body);
    return this.tenantDb.run((tx) => this.pos.close(tx, id, input));
  }

  @Get("orders")
  @RequirePermission("pos.read")
  orders(@Query() query: unknown) {
    const q = parse(listSchema.extend({ sessionId: z.string().uuid().optional() }), query);
    return this.tenantDb.run(async (tx) => {
      const ctx = currentContext();
      const own = !hasPermission(ctx.permissions, "pos.manage");
      const rows = await tx
        .select({
          id: O.id,
          name: O.name,
          orderedAt: O.orderedAt,
          state: O.state,
          amountTotal: O.amountTotal,
          amountTax: O.amountTax,
          sessionId: O.sessionId,
          session: S.name,
          partner: schema.partners.name,
          user: schema.users.name,
          invoiceMoveId: O.invoiceMoveId,
          pickingId: O.pickingId,
          refundOfId: O.refundOfId,
        })
        .from(O)
        .innerJoin(S, eq(S.id, O.sessionId))
        .leftJoin(schema.partners, eq(schema.partners.id, O.partnerId))
        .leftJoin(schema.users, eq(schema.users.id, O.userId))
        .where(
          and(
            eq(O.companyId, ctx.companyId),
            q.sessionId ? eq(O.sessionId, q.sessionId) : undefined,
            q.configId ? eq(S.configId, q.configId) : undefined,
            q.from ? gte(sql`${O.orderedAt}::date`, q.from) : undefined,
            q.to ? lte(sql`${O.orderedAt}::date`, q.to) : undefined,
            own ? eq(S.userId, ctx.userId) : undefined,
          ),
        )
        .orderBy(desc(O.orderedAt))
        .limit(2000);
      return rows.map((r) => ({ ...r, amountTotal: Number(r.amountTotal), amountTax: Number(r.amountTax) }));
    });
  }

  @Post("orders")
  @RequirePermission("pos.write")
  create(@Body() body: unknown) {
    const input = parse(posOrderSchema, body);
    return this.tenantDb.run((tx) => this.pos.createOrder(tx, input));
  }

  @Post("orders/:id/refund")
  @RequirePermission("pos.write")
  refund(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(posRefundSchema, body);
    return this.tenantDb.run((tx) => this.pos.refund(tx, id, input));
  }

  @Get("orders/:id")
  @RequirePermission("pos.read")
  order(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const o = await this.pos.order(tx, id);
      const ctx = currentContext();
      if (!hasPermission(ctx.permissions, "pos.manage")) {
        const [s] = await tx.select({ userId: S.userId }).from(S).where(eq(S.id, o.sessionId));
        if (s?.userId !== ctx.userId) throw new ForbiddenException("Transaksi ini milik sesi kasir lain");
      }
      return o;
    });
  }
}

@Module({
  imports: [AccountingModule, InventoryModule, SalesModule],
  controllers: [ConfigsController, PaymentMethodsController, PosController],
  providers: [PosService, SequenceService, ActivityService],
  exports: [PosService],
})
export class PosModule {}
