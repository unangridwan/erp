import {
  BadRequestException,
  Body,
  Controller,
  Delete,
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
import { and, asc, eq, gte, isNull, lte, ne, or, schema, sql, type Db } from "@erp/db";
import { businessToday, companyEventSchema, hasPermission, upcomingCelebrations } from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";

const EV = schema.companyEvents;
const E = schema.employees;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Rentang kueri kalender: bawaan bulan berjalan, maksimal ~3 bulan. */
function range(from?: string, to?: string) {
  const today = businessToday();
  const start = from && ISO.test(from) ? from : `${today.slice(0, 7)}-01`;
  const end = to && ISO.test(to) ? to : addDays(start, 41);
  if (end < start || end > addDays(start, 92))
    throw new BadRequestException("Rentang tanggal maksimal 3 bulan");
  return { start, end };
}

export type CalendarItemKind =
  "event" | "meeting" | "deadline" | "training" | "other" | "holiday" | "leave" | "birthday" | "anniversary";

export interface CalendarItem {
  date: string;
  dateTo: string;
  kind: CalendarItemKind;
  title: string;
  detail?: string | null;
  time?: string | null;
  link?: string | null;
  id?: string;
}

/** Karyawan milik user di perusahaan aktif (null bila tidak terhubung). */
async function myEmployee(tx: Db) {
  const ctx = currentContext();
  const [row] = await tx
    .select({ id: E.id, departmentId: E.departmentId })
    .from(E)
    .where(and(eq(E.userId, ctx.userId), eq(E.companyId, ctx.companyId)));
  return row ?? null;
}

/** Acara perusahaan dalam rentang; acara departemen hanya untuk anggotanya (HR melihat semua). */
async function eventsIn(tx: Db, start: string, end: string) {
  const ctx = currentContext();
  const hr = hasPermission(ctx.permissions, "hr.read");
  const me = hr ? null : await myEmployee(tx);
  return tx
    .select({ event: EV, departmentName: schema.departments.name })
    .from(EV)
    .leftJoin(schema.departments, eq(schema.departments.id, EV.departmentId))
    .where(
      and(
        eq(EV.companyId, ctx.companyId),
        lte(EV.dateFrom, end),
        gte(EV.dateTo, start),
        hr
          ? undefined
          : me?.departmentId
            ? or(isNull(EV.departmentId), eq(EV.departmentId, me.departmentId))
            : isNull(EV.departmentId),
      ),
    )
    .orderBy(asc(EV.dateFrom), asc(EV.timeFrom), asc(EV.title))
    .then((rows) => rows.map((r) => ({ ...r.event, departmentName: r.departmentName })));
}

/** Ulang tahun & masa kerja karyawan aktif perusahaan dalam rentang (tanpa usia). */
export async function celebrationsIn(tx: Db, companyId: string, start: string, end: string) {
  const people = await tx
    .select({ id: E.id, name: E.name, birthDate: E.birthDate, joinDate: E.joinDate })
    .from(E)
    .where(
      and(
        eq(E.companyId, companyId),
        ne(E.active, false),
        or(isNull(E.resignDate), gte(E.resignDate, start)),
      ),
    );
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 864e5) + 1;
  return upcomingCelebrations(people, start, days);
}

async function celebrationsVisible(tx: Db, companyId: string) {
  const [s] = await tx
    .select({ visible: schema.payrollSettings.celebrationsVisible })
    .from(schema.payrollSettings)
    .where(eq(schema.payrollSettings.companyId, companyId));
  return s?.visible ?? true;
}

/**
 * Kalender perusahaan: acara (rapat umum, outing, batas waktu) yang dikelola HR, dan agenda gabungan untuk karyawan —
 * acara, hari libur, cuti rekan, pelatihan yang diikuti, ulang tahun & masa kerja.
 */
@Controller()
export class CompanyCalendarController {
  constructor(@Inject(TenantDb) private readonly tenantDb: TenantDb) {}

  @Get("company-events")
  list(@Query("from") from?: string, @Query("to") to?: string) {
    const { start, end } = range(from, to);
    return this.tenantDb.run((tx) => eventsIn(tx, start, end));
  }

  @Post("company-events")
  @RequirePermission("hr.manage")
  create(@Body() body: unknown) {
    const input = parse(companyEventSchema, body);
    return this.tenantDb.run(async (tx) => {
      const values = await this.values(tx, input);
      const [row] = await tx
        .insert(EV)
        .values({ ...values, companyId: currentContext().companyId, createdBy: currentContext().userId })
        .returning();
      return row;
    });
  }

  @Put("company-events/:id")
  @RequirePermission("hr.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(companyEventSchema, body);
    return this.tenantDb.run(async (tx) => {
      await this.find(tx, id);
      const [row] = await tx
        .update(EV)
        .set({ ...(await this.values(tx, input)), updatedAt: sql`now()` })
        .where(eq(EV.id, id))
        .returning();
      return row;
    });
  }

  @Delete("company-events/:id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      await this.find(tx, id);
      await tx.delete(EV).where(eq(EV.id, id));
    });
  }

  /** Agenda gabungan untuk pengguna yang login (urut tanggal). */
  @Get("me/calendar")
  calendar(@Query("from") from?: string, @Query("to") to?: string) {
    const { start, end } = range(from, to);
    return this.tenantDb.run(async (tx) => {
      const ctx = currentContext();
      const hr = hasPermission(ctx.permissions, "hr.read");
      const items: CalendarItem[] = [];
      for (const e of await eventsIn(tx, start, end))
        items.push({
          id: e.id,
          date: e.dateFrom,
          dateTo: e.dateTo,
          kind: e.kind,
          title: e.title,
          detail: [e.location, e.departmentName].filter(Boolean).join(" · ") || null,
          time: e.allDay ? null : [e.timeFrom?.slice(0, 5), e.timeTo?.slice(0, 5)].filter(Boolean).join("–"),
        });
      const holidays = await tx
        .select({ date: schema.publicHolidays.date, name: schema.publicHolidays.name })
        .from(schema.publicHolidays)
        .where(
          and(
            or(isNull(schema.publicHolidays.companyId), eq(schema.publicHolidays.companyId, ctx.companyId)),
            gte(schema.publicHolidays.date, start),
            lte(schema.publicHolidays.date, end),
          ),
        );
      for (const h of holidays) items.push({ date: h.date, dateTo: h.date, kind: "holiday", title: h.name });
      const leaves = await tx
        .select({
          employeeName: E.name,
          dateFrom: schema.leaveRequests.dateFrom,
          dateTo: schema.leaveRequests.dateTo,
          leaveType: schema.leaveTypes.name,
        })
        .from(schema.leaveRequests)
        .innerJoin(E, eq(E.id, schema.leaveRequests.employeeId))
        .innerJoin(schema.leaveTypes, eq(schema.leaveTypes.id, schema.leaveRequests.leaveTypeId))
        .where(
          and(
            eq(schema.leaveRequests.companyId, ctx.companyId),
            eq(schema.leaveRequests.state, "approved"),
            lte(schema.leaveRequests.dateFrom, end),
            gte(schema.leaveRequests.dateTo, start),
            ne(E.active, false),
          ),
        );
      for (const l of leaves)
        items.push({
          date: l.dateFrom,
          dateTo: l.dateTo,
          kind: "leave",
          title: l.employeeName,
          detail: hr ? l.leaveType : null,
        });
      const me = await myEmployee(tx);
      if (me) {
        const trainings = await tx
          .select({
            id: schema.trainings.id,
            name: schema.trainings.name,
            dateStart: schema.trainings.dateStart,
            dateEnd: schema.trainings.dateEnd,
            provider: schema.trainings.provider,
          })
          .from(schema.trainingParticipants)
          .innerJoin(schema.trainings, eq(schema.trainings.id, schema.trainingParticipants.trainingId))
          .where(
            and(
              eq(schema.trainingParticipants.employeeId, me.id),
              ne(schema.trainings.state, "cancel"),
              lte(schema.trainings.dateStart, end),
              gte(schema.trainings.dateEnd, start),
            ),
          );
        for (const t of trainings)
          items.push({
            date: t.dateStart,
            dateTo: t.dateEnd,
            kind: "training",
            title: t.name,
            detail: t.provider,
            link: hr ? `/hr/trainings/${t.id}` : null,
          });
      }
      if (await celebrationsVisible(tx, ctx.companyId)) {
        const c = await celebrationsIn(tx, ctx.companyId, start, end);
        for (const b of c.birthdays)
          items.push({ date: b.date, dateTo: b.date, kind: "birthday", title: b.name });
        for (const a of c.anniversaries)
          items.push({
            date: a.date,
            dateTo: a.date,
            kind: "anniversary",
            title: a.name,
            detail: `${a.years} tahun`,
          });
      }
      const order: Record<CalendarItemKind, number> = {
        holiday: 0,
        event: 1,
        meeting: 1,
        deadline: 1,
        training: 2,
        other: 1,
        leave: 3,
        birthday: 4,
        anniversary: 5,
      };
      items.sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          order[a.kind] - order[b.kind] ||
          (a.time ?? "").localeCompare(b.time ?? "") ||
          a.title.localeCompare(b.title),
      );
      return { from: start, to: end, celebrations: await celebrationsVisible(tx, ctx.companyId), items };
    });
  }

  private async values(tx: Db, input: ReturnType<typeof companyEventSchema.parse>) {
    if (input.departmentId) {
      const [d] = await tx
        .select({ id: schema.departments.id })
        .from(schema.departments)
        .where(
          and(
            eq(schema.departments.id, input.departmentId),
            eq(schema.departments.companyId, currentContext().companyId),
          ),
        );
      if (!d) throw fieldError("departmentId", "Departemen tidak ditemukan");
    }
    return {
      title: input.title,
      kind: input.kind,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      allDay: input.allDay,
      timeFrom: input.allDay ? null : (input.timeFrom ?? null),
      timeTo: input.allDay ? null : (input.timeTo ?? null),
      location: input.location ?? null,
      description: input.description ?? null,
      departmentId: input.departmentId ?? null,
    };
  }

  private async find(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(EV)
      .where(and(eq(EV.id, id), eq(EV.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Acara tidak ditemukan");
    return row;
  }
}
