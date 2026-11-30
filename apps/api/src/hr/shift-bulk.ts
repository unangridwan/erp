import { Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { and, eq, gte, inArray, lte, schema, type Db } from "@erp/db";
import { bulkShiftSchema, rotationSegments, type BulkShiftInput } from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";

const E = schema.employees;
const SA = schema.shiftAssignments;

/**
 * Penugasan shift massal: satu jadwal atau pola rotasi berulang (mis. 3 hari pagi → 3 hari malam) untuk semua karyawan
 * aktif di departemen/jabatan atau daftar karyawan, dengan opsi menggeser pola per karyawan (rotasi bergiliran).
 */
@Controller("shift-assignments/bulk")
export class ShiftBulkController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  @Post("preview")
  @HttpCode(200)
  @RequirePermission("hr.read")
  preview(@Body() body: unknown) {
    const input = parse(bulkShiftSchema, body);
    return this.tenantDb.run(async (tx) => {
      const plan = await this.plan(tx, input);
      const names = await this.scheduleNames(tx, input);
      return {
        employees: plan.length,
        segments: plan.reduce((s, p) => s + p.segments.length, 0),
        samples: plan.slice(0, 3).map((p) => ({
          employeeName: p.name,
          segments: p.segments
            .slice(0, 6)
            .map((g) => ({ ...g, scheduleName: names.get(g.scheduleId) ?? "" })),
        })),
      };
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission("hr.write")
  apply(@Body() body: unknown) {
    const input = parse(bulkShiftSchema, body);
    return this.tenantDb.run(async (tx) => {
      const plan = await this.plan(tx, input);
      const companyId = currentContext().companyId;
      let removed = 0;
      if (input.replace && plan.length)
        removed = (
          await tx
            .delete(SA)
            .where(
              and(
                inArray(
                  SA.employeeId,
                  plan.map((p) => p.id),
                ),
                gte(SA.dateFrom, input.dateFrom),
                lte(SA.dateTo, input.dateTo),
              ),
            )
            .returning({ id: SA.id })
        ).length;
      const rows = plan.flatMap((p) => p.segments.map((g) => ({ companyId, employeeId: p.id, ...g })));
      for (let i = 0; i < rows.length; i += 1000) await tx.insert(SA).values(rows.slice(i, i + 1000));
      for (const p of plan)
        await this.activity.log(tx, {
          resModel: "employee",
          resId: p.id,
          action: "comment",
          message: `Penugasan shift massal ${input.dateFrom} s.d. ${input.dateTo} (${p.segments.length} segmen)`,
        });
      return { employees: plan.length, created: rows.length, removed };
    });
  }

  /** Karyawan target & potongan penugasannya. */
  private async plan(tx: Db, input: BulkShiftInput) {
    const companyId = currentContext().companyId;
    const ids = [input.scheduleId, ...(input.pattern ?? []).map((p) => p.scheduleId)].filter(
      (x): x is string => !!x,
    );
    const schedules = await tx
      .select({ id: schema.workSchedules.id })
      .from(schema.workSchedules)
      .where(and(inArray(schema.workSchedules.id, ids), eq(schema.workSchedules.companyId, companyId)));
    if (schedules.length !== new Set(ids).size)
      throw fieldError("scheduleId", "Jadwal kerja tidak ditemukan");
    const employees = await tx
      .select({ id: E.id, name: E.name })
      .from(E)
      .where(
        and(
          eq(E.companyId, companyId),
          eq(E.active, true),
          input.departmentId ? eq(E.departmentId, input.departmentId) : undefined,
          input.jobId ? eq(E.jobId, input.jobId) : undefined,
          input.employeeIds?.length ? inArray(E.id, input.employeeIds) : undefined,
        ),
      )
      .orderBy(E.name);
    const pattern = input.pattern?.length ? input.pattern : [{ scheduleId: input.scheduleId!, days: 1 }];
    return employees.map((e, i) => ({
      ...e,
      segments: rotationSegments({
        pattern,
        from: input.dateFrom,
        to: input.dateTo,
        offset: input.stagger ? i : 0,
      }),
    }));
  }

  private async scheduleNames(tx: Db, input: BulkShiftInput) {
    const ids = [input.scheduleId, ...(input.pattern ?? []).map((p) => p.scheduleId)].filter(
      (x): x is string => !!x,
    );
    const rows = await tx
      .select({ id: schema.workSchedules.id, name: schema.workSchedules.name })
      .from(schema.workSchedules)
      .where(inArray(schema.workSchedules.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
