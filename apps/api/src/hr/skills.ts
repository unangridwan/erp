import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import { and, asc, eq, inArray, notInArray, schema, sql, type Db } from "@erp/db";
import {
  businessToday,
  employeeSkillsSchema,
  hasPermission,
  jobSkillsSchema,
  skillGap,
  skillMatch,
  skillSchema,
  type SkillStatus,
} from "@erp/shared";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { EmployeeService } from "./employee.service.js";

const SK = schema.skills;
const JR = schema.jobSkillRequirements;
const ES = schema.employeeSkills;
const TS = schema.trainingSkills;
const TR = schema.trainings;
const TP = schema.trainingParticipants;
const E = schema.employees;
type Employee = typeof E.$inferSelect;

/** Pastikan semua kompetensi ada (dan aktif untuk penugasan baru). */
async function assertSkills(tx: Db, ids: string[], path: string) {
  if (!ids.length) return;
  const rows = await tx
    .select({ id: SK.id })
    .from(SK)
    .where(and(inArray(SK.id, ids), eq(SK.active, true)));
  if (rows.length !== new Set(ids).size) throw fieldError(path, "Kompetensi tidak ditemukan atau nonaktif");
}

/** Simpan kompetensi yang diajarkan pelatihan (mengganti daftar lama). */
export async function saveTrainingSkills(
  tx: Db,
  trainingId: string,
  skills: { skillId: string; level: number }[],
) {
  await assertSkills(
    tx,
    skills.map((s) => s.skillId),
    "skills",
  );
  await tx.delete(TS).where(eq(TS.trainingId, trainingId));
  if (skills.length) await tx.insert(TS).values(skills.map((s) => ({ trainingId, ...s })));
}

/** Kompetensi yang diajarkan pelatihan, dengan nama. */
export function trainingSkillsOf(tx: Db, trainingId: string) {
  return tx
    .select({ skillId: TS.skillId, level: TS.level, name: SK.name })
    .from(TS)
    .innerJoin(SK, eq(SK.id, TS.skillId))
    .where(eq(TS.trainingId, trainingId))
    .orderBy(asc(SK.name));
}

/** Peserta lulus pelatihan: tingkat kompetensinya naik ke tingkat pelatihan (tidak pernah diturunkan). */
export async function raiseSkillsFromTraining(tx: Db, trainingId: string, employeeId: string, date: string) {
  const taught = await tx.select().from(TS).where(eq(TS.trainingId, trainingId));
  for (const t of taught) {
    await tx
      .insert(ES)
      .values({
        employeeId,
        skillId: t.skillId,
        level: t.level,
        assessedDate: date,
        source: "training",
        updatedBy: currentContext().userId,
      })
      .onConflictDoUpdate({
        target: [ES.tenantId, ES.employeeId, ES.skillId],
        set: {
          level: sql`greatest(${ES.level}, excluded.level)`,
          assessedDate: sql`case when excluded.level > ${ES.level} then excluded.assessed_date else ${ES.assessedDate} end`,
          source: sql`case when excluded.level > ${ES.level} then 'training' else ${ES.source} end`,
          updatedAt: sql`now()`,
        },
      });
  }
  return taught.length;
}

interface SkillCell {
  required: number | null;
  level: number | null;
  status: SkillStatus | null;
}

/**
 * Matriks kompetensi: kebutuhan jabatan vs tingkat karyawan, kesenjangan, dan saran pelatihan. Kebutuhan berasal
 * dari jabatan karyawan; kompetensi lain yang dimiliki tetap ditampilkan sebagai tambahan.
 */
@Controller()
export class SkillsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  // ---- Katalog ----

  @Get("skills")
  @RequirePermission("hr.read")
  list() {
    return this.tenantDb.run((tx) =>
      tx
        .select({
          skill: SK,
          jobs: sql<number>`(select count(*)::int from ${JR} r where r.skill_id = ${SK.id})`,
          employees: sql<number>`(select count(*)::int from ${ES} s where s.skill_id = ${SK.id})`,
        })
        .from(SK)
        .orderBy(asc(SK.category), asc(SK.name))
        .then((rows) => rows.map((r) => ({ ...r.skill, jobs: r.jobs, employees: r.employees }))),
    );
  }

  @Post("skills")
  @RequirePermission("hr.manage")
  create(@Body() body: unknown) {
    const input = parse(skillSchema, body);
    return this.tenantDb.run(async (tx) => {
      await this.assertUniqueName(tx, input.name);
      const [row] = await tx.insert(SK).values(this.values(input)).returning();
      return row;
    });
  }

  @Put("skills/:id")
  @RequirePermission("hr.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(skillSchema, body);
    return this.tenantDb.run(async (tx) => {
      await this.findSkill(tx, id);
      await this.assertUniqueName(tx, input.name, id);
      const [row] = await tx
        .update(SK)
        .set({ ...this.values(input), updatedAt: sql`now()` })
        .where(eq(SK.id, id))
        .returning();
      return row;
    });
  }

  /** Hapus kompetensi yang belum dipakai; yang sudah dipakai cukup dinonaktifkan. */
  @Delete("skills/:id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      await this.findSkill(tx, id);
      const [used] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(
          sql`(select skill_id from ${JR} union all select skill_id from ${ES} union all select skill_id from ${TS}) u`,
        )
        .where(sql`u.skill_id = ${id}`);
      if ((used?.n ?? 0) > 0)
        throw new BadRequestException(
          "Kompetensi sudah dipakai jabatan, karyawan, atau pelatihan; nonaktifkan saja",
        );
      await tx.delete(SK).where(eq(SK.id, id));
    });
  }

  // ---- Kebutuhan jabatan ----

  @Get("job-positions/:id/skills")
  @RequirePermission("hr.read")
  jobSkills(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      await this.findJob(tx, id);
      return this.requirements(tx, [id]);
    });
  }

  @Put("job-positions/:id/skills")
  @RequirePermission("hr.manage")
  setJobSkills(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(jobSkillsSchema, body);
    return this.tenantDb.run(async (tx) => {
      const job = await this.findJob(tx, id);
      const current = await tx.select({ skillId: JR.skillId }).from(JR).where(eq(JR.jobId, id));
      const kept = new Set(current.map((c) => c.skillId));
      // Kompetensi baru harus aktif; yang sudah ada boleh dipertahankan walau kini nonaktif.
      await assertSkills(
        tx,
        input.skills.filter((s) => !kept.has(s.skillId)).map((s) => s.skillId),
        "skills",
      );
      await tx.delete(JR).where(eq(JR.jobId, id));
      if (input.skills.length)
        await tx
          .insert(JR)
          .values(input.skills.map((s) => ({ jobId: id, skillId: s.skillId, requiredLevel: s.level })));
      await this.activity.log(tx, {
        resModel: "job_position",
        resId: id,
        action: "comment",
        message: `Kebutuhan kompetensi jabatan ${job.name} diperbarui (${input.skills.length} kompetensi)`,
      });
      return this.requirements(tx, [id]);
    });
  }

  // ---- Kompetensi karyawan ----

  @Get("employees/:id/skills")
  employeeSkills(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const employee = await this.employees.find(tx, id);
      await this.assertCanView(tx, employee);
      return this.profile(tx, employee);
    });
  }

  @Put("employees/:id/skills")
  @RequirePermission("hr.write")
  setEmployeeSkills(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(employeeSkillsSchema, body);
    return this.tenantDb.run(async (tx) => {
      const employee = await this.employees.find(tx, id);
      const remove = input.skills.filter((s) => s.level == null).map((s) => s.skillId);
      const upsert = input.skills.filter((s) => s.level != null);
      const existing = new Set(
        (await tx.select({ skillId: ES.skillId }).from(ES).where(eq(ES.employeeId, id))).map(
          (r) => r.skillId,
        ),
      );
      await assertSkills(
        tx,
        upsert.filter((s) => !existing.has(s.skillId)).map((s) => s.skillId),
        "skills",
      );
      if (remove.length) await tx.delete(ES).where(and(eq(ES.employeeId, id), inArray(ES.skillId, remove)));
      const today = businessToday();
      for (const s of upsert)
        await tx
          .insert(ES)
          .values({
            employeeId: id,
            skillId: s.skillId,
            level: s.level!,
            assessedDate: today,
            source: "manual",
            note: s.note ?? null,
            updatedBy: currentContext().userId,
          })
          .onConflictDoUpdate({
            target: [ES.tenantId, ES.employeeId, ES.skillId],
            set: {
              level: s.level!,
              assessedDate: today,
              source: "manual",
              note: s.note ?? null,
              updatedBy: currentContext().userId,
              updatedAt: sql`now()`,
            },
          });
      if (input.skills.length)
        await this.activity.log(tx, {
          resModel: "employee",
          resId: id,
          action: "comment",
          message: `Penilaian kompetensi diperbarui (${input.skills.length} kompetensi)`,
        });
      return this.profile(tx, employee);
    });
  }

  /** Portal: kompetensi saya, kesenjangan, dan pelatihan yang disarankan. */
  @Get("me/skills")
  mine() {
    return this.tenantDb.run(async (tx) => this.profile(tx, await this.employees.mine(tx)));
  }

  // ---- Matriks ----

  @Get("skills/matrix")
  @RequirePermission("hr.read")
  matrix(@Query("departmentId") departmentId?: string, @Query("jobId") jobId?: string) {
    const uuid = /^[0-9a-f-]{36}$/i;
    if ((departmentId && !uuid.test(departmentId)) || (jobId && !uuid.test(jobId)))
      throw new BadRequestException("Filter tidak valid");
    return this.tenantDb.run(async (tx) => {
      const people = await tx
        .select({
          id: E.id,
          name: E.name,
          employeeNumber: E.employeeNumber,
          jobId: E.jobId,
          jobName: schema.jobPositions.name,
          departmentName: schema.departments.name,
        })
        .from(E)
        .leftJoin(schema.jobPositions, eq(schema.jobPositions.id, E.jobId))
        .leftJoin(schema.departments, eq(schema.departments.id, E.departmentId))
        .where(
          and(
            eq(E.companyId, currentContext().companyId),
            eq(E.active, true),
            departmentId ? eq(E.departmentId, departmentId) : undefined,
            jobId ? eq(E.jobId, jobId) : undefined,
          ),
        )
        .orderBy(asc(E.name))
        .limit(500);
      const jobIds = [...new Set(people.map((p) => p.jobId).filter((x): x is string => !!x))];
      const reqs = await this.requirements(tx, jobIds);
      const held = people.length
        ? await tx
            .select({ employeeId: ES.employeeId, skillId: ES.skillId, level: ES.level })
            .from(ES)
            .where(
              inArray(
                ES.employeeId,
                people.map((p) => p.id),
              ),
            )
        : [];
      const reqByJob = new Map<string, { skillId: string; level: number }[]>();
      for (const r of reqs) {
        const list = reqByJob.get(r.jobId) ?? [];
        list.push({ skillId: r.skillId, level: r.requiredLevel });
        reqByJob.set(r.jobId, list);
      }
      const levels = new Map<string, Map<string, number>>();
      for (const h of held) {
        const m = levels.get(h.employeeId) ?? new Map<string, number>();
        m.set(h.skillId, h.level);
        levels.set(h.employeeId, m);
      }
      const skillIds = new Set([...reqs.map((r) => r.skillId), ...held.map((h) => h.skillId)]);
      const skills = skillIds.size
        ? await tx
            .select({ id: SK.id, name: SK.name, category: SK.category })
            .from(SK)
            .where(inArray(SK.id, [...skillIds]))
            .orderBy(asc(SK.category), asc(SK.name))
        : [];
      const summary = new Map(skills.map((s) => [s.id, { required: 0, met: 0, short: 0 }]));
      const rows = people.map((p) => {
        const need = (p.jobId && reqByJob.get(p.jobId)) || [];
        const mine = levels.get(p.id) ?? new Map<string, number>();
        const cells: Record<string, SkillCell> = {};
        for (const s of skills) {
          const required = need.find((n) => n.skillId === s.id)?.level ?? null;
          const level = mine.get(s.id) ?? null;
          if (required == null && level == null) continue;
          const status = required == null ? null : skillGap(required, level).status;
          cells[s.id] = { required, level, status };
          if (required != null) {
            const sum = summary.get(s.id)!;
            sum.required++;
            if (status === "met") sum.met++;
            else sum.short++;
          }
        }
        return {
          id: p.id,
          name: p.name,
          employeeNumber: p.employeeNumber,
          jobName: p.jobName,
          departmentName: p.departmentName,
          match: skillMatch(need, mine),
          gaps: Object.values(cells).filter((c) => c.status && c.status !== "met").length,
          cells,
        };
      });
      return {
        skills: skills.map((s) => ({ ...s, ...summary.get(s.id)! })),
        employees: rows,
        truncated: people.length === 500,
      };
    });
  }

  /** Karyawan yang punya kesenjangan pada kompetensi yang diajarkan pelatihan dan belum terdaftar. */
  @Get("trainings/:id/suggestions")
  @RequirePermission("hr.read")
  suggestions(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const [training] = await tx
        .select()
        .from(TR)
        .where(and(eq(TR.id, id), eq(TR.companyId, currentContext().companyId)));
      if (!training) throw new NotFoundException("Pelatihan tidak ditemukan");
      const taught = await tx.select().from(TS).where(eq(TS.trainingId, id));
      if (!taught.length) return [];
      const enrolled = (await tx.select({ id: TP.employeeId }).from(TP).where(eq(TP.trainingId, id))).map(
        (r) => r.id,
      );
      // Kebutuhan jabatan untuk kompetensi pelatihan, lalu bandingkan dengan tingkat karyawan.
      const rows = await tx
        .select({
          employeeId: E.id,
          name: E.name,
          employeeNumber: E.employeeNumber,
          jobName: schema.jobPositions.name,
          skillId: JR.skillId,
          required: JR.requiredLevel,
          level: ES.level,
        })
        .from(E)
        .innerJoin(JR, eq(JR.jobId, E.jobId))
        .leftJoin(schema.jobPositions, eq(schema.jobPositions.id, E.jobId))
        .leftJoin(ES, and(eq(ES.employeeId, E.id), eq(ES.skillId, JR.skillId)))
        .where(
          and(
            eq(E.companyId, training.companyId),
            eq(E.active, true),
            inArray(
              JR.skillId,
              taught.map((t) => t.skillId),
            ),
            enrolled.length ? notInArray(E.id, enrolled) : undefined,
          ),
        )
        .orderBy(asc(E.name));
      const names = new Map(
        (
          await tx
            .select({ id: SK.id, name: SK.name })
            .from(SK)
            .where(
              inArray(
                SK.id,
                taught.map((t) => t.skillId),
              ),
            )
        ).map((s) => [s.id, s.name]),
      );
      const byEmployee = new Map<
        string,
        { employeeId: string; name: string; employeeNumber: string; jobName: string | null; gaps: string[] }
      >();
      for (const r of rows) {
        const level = r.level ?? 0;
        const teaches = taught.find((t) => t.skillId === r.skillId)!;
        // Disarankan bila masih kurang dari kebutuhan dan pelatihan menaikkan tingkatnya.
        if (level >= r.required || teaches.level <= level) continue;
        const e = byEmployee.get(r.employeeId) ?? {
          employeeId: r.employeeId,
          name: r.name,
          employeeNumber: r.employeeNumber,
          jobName: r.jobName,
          gaps: [],
        };
        e.gaps.push(`${names.get(r.skillId)} ${level}/${r.required}`);
        byEmployee.set(r.employeeId, e);
      }
      return [...byEmployee.values()];
    });
  }

  // ---- Bantuan ----

  /** Profil kompetensi satu karyawan. */
  private async profile(tx: Db, employee: Employee) {
    const need = employee.jobId ? await this.requirements(tx, [employee.jobId]) : [];
    const held = await tx
      .select({ held: ES, name: SK.name, category: SK.category })
      .from(ES)
      .innerJoin(SK, eq(SK.id, ES.skillId))
      .where(eq(ES.employeeId, employee.id))
      .orderBy(asc(SK.name));
    const levelOf = new Map(held.map((h) => [h.held.skillId, h.held]));
    const required = need.map((r) => {
      const h = levelOf.get(r.skillId);
      return {
        skillId: r.skillId,
        name: r.name,
        category: r.category,
        required: r.requiredLevel,
        level: h?.level ?? null,
        source: h?.source ?? null,
        assessedDate: h?.assessedDate ?? null,
        note: h?.note ?? null,
        ...skillGap(r.requiredLevel, h?.level),
      };
    });
    const requiredIds = new Set(need.map((r) => r.skillId));
    const extra = held
      .filter((h) => !requiredIds.has(h.held.skillId))
      .map((h) => ({
        skillId: h.held.skillId,
        name: h.name,
        category: h.category,
        level: h.held.level,
        source: h.held.source,
        assessedDate: h.held.assessedDate,
        note: h.held.note,
      }));
    const gaps = required.filter((r) => r.status !== "met");
    let trainings: {
      id: string;
      name: string;
      dateStart: string;
      dateEnd: string;
      skills: string[];
      enrolled: boolean;
    }[] = [];
    if (gaps.length) {
      const offers = await tx
        .select({
          id: TR.id,
          name: TR.name,
          dateStart: TR.dateStart,
          dateEnd: TR.dateEnd,
          skillId: TS.skillId,
          level: TS.level,
          enrolled: sql<boolean>`exists (select 1 from ${TP} p where p.training_id = ${TR.id} and p.employee_id = ${employee.id})`,
        })
        .from(TR)
        .innerJoin(TS, eq(TS.trainingId, TR.id))
        .where(
          and(
            eq(TR.companyId, employee.companyId),
            eq(TR.state, "planned"),
            sql`${TR.dateEnd} >= ${businessToday()}`,
            inArray(
              TS.skillId,
              gaps.map((g) => g.skillId),
            ),
          ),
        )
        .orderBy(asc(TR.dateStart));
      const byTraining = new Map<string, (typeof trainings)[number]>();
      for (const o of offers) {
        const gap = gaps.find((g) => g.skillId === o.skillId)!;
        if (o.level <= (gap.level ?? 0)) continue;
        const t = byTraining.get(o.id) ?? {
          id: o.id,
          name: o.name,
          dateStart: o.dateStart,
          dateEnd: o.dateEnd,
          skills: [],
          enrolled: o.enrolled,
        };
        t.skills.push(gap.name);
        byTraining.set(o.id, t);
      }
      trainings = [...byTraining.values()];
    }
    let jobName: string | null = null;
    if (employee.jobId)
      [{ name: jobName } = { name: null }] = await tx
        .select({ name: schema.jobPositions.name })
        .from(schema.jobPositions)
        .where(eq(schema.jobPositions.id, employee.jobId));
    return {
      employeeId: employee.id,
      employeeName: employee.name,
      jobId: employee.jobId,
      jobName,
      match: skillMatch(
        need.map((r) => ({ skillId: r.skillId, level: r.requiredLevel })),
        new Map(held.map((h) => [h.held.skillId, h.held.level])),
      ),
      required,
      extra,
      trainings,
    };
  }

  private requirements(tx: Db, jobIds: string[]) {
    if (!jobIds.length) return Promise.resolve([]);
    return tx
      .select({
        jobId: JR.jobId,
        skillId: JR.skillId,
        requiredLevel: JR.requiredLevel,
        name: SK.name,
        category: SK.category,
        active: SK.active,
      })
      .from(JR)
      .innerJoin(SK, eq(SK.id, JR.skillId))
      .where(inArray(JR.jobId, jobIds))
      .orderBy(asc(SK.name));
  }

  private async assertCanView(tx: Db, employee: Employee) {
    const ctx = currentContext();
    if (hasPermission(ctx.permissions, "hr.read") || employee.userId === ctx.userId) return;
    if (employee.managerId) {
      const [m] = await tx.select({ userId: E.userId }).from(E).where(eq(E.id, employee.managerId));
      if (m?.userId && m.userId === ctx.userId) return;
    }
    throw new ForbiddenException("Anda tidak berhak melihat kompetensi karyawan ini");
  }

  private async findSkill(tx: Db, id: string) {
    const [row] = await tx.select().from(SK).where(eq(SK.id, id));
    if (!row) throw new NotFoundException("Kompetensi tidak ditemukan");
    return row;
  }

  private async findJob(tx: Db, id: string) {
    const [row] = await tx.select().from(schema.jobPositions).where(eq(schema.jobPositions.id, id));
    if (!row) throw new NotFoundException("Jabatan tidak ditemukan");
    return row;
  }

  private async assertUniqueName(tx: Db, name: string, exceptId?: string) {
    const [dup] = await tx
      .select({ id: SK.id })
      .from(SK)
      .where(
        and(sql`lower(${SK.name}) = lower(${name})`, exceptId ? sql`${SK.id} <> ${exceptId}` : undefined),
      );
    if (dup) throw fieldError("name", "Nama kompetensi sudah dipakai");
  }

  private values(input: ReturnType<typeof skillSchema.parse>) {
    return {
      name: input.name,
      category: input.category ?? null,
      description: input.description ?? null,
      active: input.active,
    };
  }
}
