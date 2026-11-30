import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { and, desc, eq, schema, sql, type Db } from "@erp/db";
import { employeeAssetReturnSchema, employeeAssetSchema } from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { EmployeeService } from "./employee.service.js";

const EA = schema.employeeAssets;

/** Aset perusahaan yang dipegang karyawan, dengan nomor/nama aset tetap bila ditautkan. */
export function employeeAssetsQuery(tx: Db, where: ReturnType<typeof and>) {
  return tx
    .select({
      asset: EA,
      employeeName: schema.employees.name,
      fixedAssetCode: schema.assets.code,
      fixedAssetName: schema.assets.name,
    })
    .from(EA)
    .innerJoin(schema.employees, eq(schema.employees.id, EA.employeeId))
    .leftJoin(schema.assets, eq(schema.assets.id, EA.assetId))
    .where(where)
    .orderBy(desc(EA.issuedDate))
    .then((rows) =>
      rows.map((r) => ({
        ...r.asset,
        employeeName: r.employeeName,
        fixedAsset: r.asset.assetId ? { code: r.fixedAssetCode, name: r.fixedAssetName } : null,
      })),
    );
}

/**
 * Serah terima aset perusahaan (laptop, HP, kendaraan, kartu akses) ke karyawan dan pengembaliannya. Aset yang masih
 * dipegang menahan tugas checklist offboarding "Kembalikan aset" dan tampil di Full & Final Statement.
 */
@Controller()
export class EmployeeAssetsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  @Get("employee-assets")
  @RequirePermission("hr.read")
  list(@Query("employeeId") employeeId?: string, @Query("state") state?: string) {
    return this.tenantDb.run((tx) =>
      employeeAssetsQuery(
        tx,
        and(
          eq(EA.companyId, currentContext().companyId),
          employeeId ? eq(EA.employeeId, employeeId) : undefined,
          state ? eq(EA.state, state as "held") : undefined,
        ),
      ),
    );
  }

  @Post("employee-assets")
  @RequirePermission("hr.write")
  create(@Body() body: unknown) {
    const input = parse(employeeAssetSchema, body);
    return this.tenantDb.run(async (tx) => {
      const employee = await this.employees.find(tx, input.employeeId);
      await this.assertFixedAsset(tx, input.assetId, employee.companyId);
      const [row] = await tx
        .insert(EA)
        .values({
          companyId: employee.companyId,
          employeeId: employee.id,
          assetId: input.assetId ?? null,
          name: input.name,
          code: input.code ?? null,
          issuedDate: input.issuedDate,
          conditionOut: input.conditionOut ?? null,
          note: input.note ?? null,
          createdBy: currentContext().userId,
        })
        .returning();
      await this.log(
        tx,
        employee.id,
        `Serah terima aset ${input.name}${input.code ? ` (${input.code})` : ""}`,
      );
      return row;
    });
  }

  @Put("employee-assets/:id")
  @RequirePermission("hr.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(employeeAssetSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id);
      if (input.employeeId !== current.employeeId)
        throw fieldError("employeeId", "Karyawan aset tidak bisa diganti");
      await this.assertFixedAsset(tx, input.assetId, current.companyId);
      const [row] = await tx
        .update(EA)
        .set({
          assetId: input.assetId ?? null,
          name: input.name,
          code: input.code ?? null,
          issuedDate: input.issuedDate,
          conditionOut: input.conditionOut ?? null,
          note: input.note ?? null,
          updatedAt: sql`now()`,
        })
        .where(eq(EA.id, id))
        .returning();
      return row;
    });
  }

  /** Aset dikembalikan karyawan. */
  @Post("employee-assets/:id/return")
  @HttpCode(200)
  @RequirePermission("hr.write")
  giveBack(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(employeeAssetReturnSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id);
      if (current.state !== "held") throw new BadRequestException("Aset ini tidak sedang dipegang karyawan");
      if (input.date < current.issuedDate) throw fieldError("date", "Tanggal kembali sebelum tanggal serah");
      const [row] = await tx
        .update(EA)
        .set({
          state: "returned",
          returnedDate: input.date,
          conditionIn: input.condition ?? null,
          note: input.note ?? current.note,
          updatedAt: sql`now()`,
        })
        .where(eq(EA.id, id))
        .returning();
      await this.log(tx, current.employeeId, `Aset ${current.name} dikembalikan ${input.date}`);
      return row;
    });
  }

  /** Aset dinyatakan hilang (tidak lagi menahan offboarding; tindak lanjut lewat catatan/F&F). */
  @Post("employee-assets/:id/lost")
  @HttpCode(200)
  @RequirePermission("hr.write")
  lost(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(employeeAssetReturnSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id);
      if (current.state !== "held") throw new BadRequestException("Aset ini tidak sedang dipegang karyawan");
      const [row] = await tx
        .update(EA)
        .set({
          state: "lost",
          returnedDate: input.date,
          note: input.note ?? current.note,
          updatedAt: sql`now()`,
        })
        .where(eq(EA.id, id))
        .returning();
      await this.log(tx, current.employeeId, `Aset ${current.name} dinyatakan hilang ${input.date}`);
      return row;
    });
  }

  /** Portal: aset yang saya pegang. */
  @Get("me/assets")
  mine() {
    return this.tenantDb.run(async (tx) => {
      const me = await this.employees.mine(tx);
      return employeeAssetsQuery(tx, and(eq(EA.employeeId, me.id), eq(EA.state, "held")));
    });
  }

  private async find(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(EA)
      .where(and(eq(EA.id, id), eq(EA.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Aset karyawan tidak ditemukan");
    return row;
  }

  private async assertFixedAsset(tx: Db, assetId: string | null | undefined, companyId: string) {
    if (!assetId) return;
    const [a] = await tx
      .select({ id: schema.assets.id })
      .from(schema.assets)
      .where(and(eq(schema.assets.id, assetId), eq(schema.assets.companyId, companyId)));
    if (!a) throw fieldError("assetId", "Aset tetap tidak ditemukan");
  }

  private log(tx: Db, employeeId: string, message: string) {
    return this.activity.log(tx, { resModel: "employee", resId: employeeId, action: "comment", message });
  }
}
