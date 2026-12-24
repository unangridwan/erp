import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, schema, sql, type Db } from "@erp/db";
import {
  ACCESS_LEVEL,
  businessToday,
  eachDate,
  hasPermission,
  loadLevel,
  mondayOf,
  scheduleDayHours,
  spreadTaskHours,
} from "@erp/shared";
import { currentContext } from "../common/request-context.js";
import { WorkCalendarService } from "../hr/work-calendar.service.js";
import { canSeeProject, projectRole } from "./project-access.js";
import { ProjectService } from "./project.service.js";
import { ProjectSpaceService } from "./spaces.js";

const E = schema.employees;
const LR = schema.leaveRequests;

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Beban kerja per orang × minggu dari tugas terbuka di proyek yang boleh dilihat pemanggil: sisa estimasi (estimasi −
 * jam tercatat) dibagi rata antar penanggung jawab dan disebar di hari kerja, dibanding kapasitas dari jadwal kerja
 * dikurangi hari libur & cuti yang disetujui.
 */
@Injectable()
export class WorkloadService {
  constructor(
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ProjectSpaceService) private readonly spaces: ProjectSpaceService,
    @Inject(WorkCalendarService) private readonly calendar: WorkCalendarService,
  ) {}

  async workload(tx: Db, opts: { from?: string; weeks: number; spaceId?: string }) {
    const ctx = currentContext();
    if (opts.spaceId) await this.projects.findSpace(tx, opts.spaceId);
    const today = businessToday();
    const thisWeek = mondayOf(today);
    const first = opts.from && mondayOf(opts.from) > thisWeek ? mondayOf(opts.from) : thisWeek;
    const weeks = Array.from({ length: opts.weeks }, (_, i) => addDays(first, i * 7));
    const last = addDays(first, opts.weeks * 7 - 1);

    const inScope = sql`p.company_id = ${ctx.companyId} and not p.is_template and p.state in ('active', 'on_hold')
      and ${canSeeProject(sql`p.id`)} and ${opts.spaceId ? sql`p.space_id = ${opts.spaceId}::uuid` : sql`true`}`;
    const tasks = [
      ...(await tx.execute<{
        id: string;
        name: string;
        project_id: string;
        code: string;
        project: string;
        role: number;
        start: string | null;
        due: string | null;
        estimate: string | null;
        logged: string;
        assignees: string[];
      }>(sql`
        select k.id, k.name, p.id as project_id, p.code, p.name as project, ${projectRole(sql`p.id`)} as role,
          k.date_start::text as start, k.date_deadline::text as due, k.estimate_hours as estimate,
          (select coalesce(sum(t.hours), 0) from timesheets t where t.task_id = k.id and t.state <> 'rejected') as logged,
          array(select a.employee_id::text from project_task_assignees a where a.task_id = k.id
            order by a.sequence, a.employee_id) as assignees
        from project_tasks k join projects p on p.id = k.project_id
        left join project_stages s on s.id = k.stage_id
        where ${inScope} and not coalesce(s.is_done, false)
        order by k.date_deadline nulls last, k.name
        limit 5000`)),
    ];
    const members = await tx.execute<{ id: string }>(sql`
      select distinct m.employee_id as id from project_members m join projects p on p.id = m.project_id
      where ${inScope}`);
    const ids = [...new Set([...tasks.flatMap((t) => t.assignees), ...[...members].map((m) => m.id)])];
    const employees = ids.length
      ? await tx
          .select({ id: E.id, name: E.name, scheduleId: E.scheduleId, active: E.active })
          .from(E)
          .where(and(inArray(E.id, ids), eq(E.companyId, ctx.companyId)))
      : [];

    const rangeStart = first < today ? first : today;
    // Hari kerja terdekat sesudah hari ini bisa jatuh setelah rentang (libur panjang): muat kalender sedikit lebih jauh.
    const horizon = [last, addDays(today, 31), ...tasks.flatMap((t) => (t.due ? [t.due] : []))]
      .sort()
      .at(-1)!;
    const to = horizon > addDays(today, 732) ? addDays(today, 732) : horizon;
    const calendar = await this.calendar.load(tx, ctx.companyId, employees, rangeStart, to);
    const scheduleOf = await this.calendar.resolver(tx, ctx.companyId, ids, rangeStart, to);
    const leaves = ids.length
      ? await tx
          .select({ employeeId: LR.employeeId, from: LR.dateFrom, to: LR.dateTo, half: LR.halfDay })
          .from(LR)
          .where(
            and(
              inArray(LR.employeeId, ids),
              eq(LR.state, "approved"),
              sql`${LR.dateTo} >= ${rangeStart} and ${LR.dateFrom} <= ${to}`,
            ),
          )
      : [];

    const byEmployee = new Map(
      employees.map((e) => {
        const off = leaves.filter((l) => l.employeeId === e.id);
        const isWorkday = (d: string) =>
          calendar.isWorkday(e, d) && !off.some((l) => !l.half && l.from <= d && d <= l.to);
        // Cuti setengah hari: tetap hari kerja, kapasitasnya separuh.
        const share = (d: string) => (off.some((l) => l.half && l.from <= d && d <= l.to) ? 0.5 : 1);
        return [
          e.id,
          {
            employeeId: e.id,
            name: e.name,
            isWorkday,
            weeks: weeks.map((w) => ({
              // Minggu berjalan: kapasitas yang tersisa mulai hari ini.
              capacity: eachDate(w < today ? today : w, addDays(w, 6))
                .filter(isWorkday)
                .reduce((s, d) => {
                  const sch = scheduleOf(e, d);
                  return s + share(d) * scheduleDayHours(sch?.startTime, sch?.endTime);
                }, 0),
              hours: 0,
              tasks: 0,
            })),
            unscheduled: { tasks: 0, hours: 0 },
            total: 0,
          },
        ];
      }),
    );

    const canWrite = hasPermission(ctx.permissions, "project.write");
    const out = tasks.map((t) => {
      const remaining = t.estimate == null ? 0 : Math.max(0, Number(t.estimate) - Number(t.logged));
      const share = remaining / Math.max(1, t.assignees.length);
      const spread: Record<string, number[] | null> = {};
      for (const id of t.assignees) {
        const p = byEmployee.get(id);
        if (!p) continue;
        p.total++;
        const map = spreadTaskHours({
          start: t.start,
          due: t.due,
          hours: share,
          today,
          weeks,
          isWorkday: p.isWorkday,
        });
        if (!map) {
          p.unscheduled.tasks++;
          p.unscheduled.hours += share;
          spread[id] = null;
          continue;
        }
        for (const [i, h] of map) {
          p.weeks[i]!.hours += h;
          p.weeks[i]!.tasks++;
        }
        spread[id] = [...map.keys()].sort((a, b) => a - b);
      }
      return {
        id: t.id,
        name: t.name,
        projectId: t.project_id,
        projectCode: t.code,
        projectName: t.project,
        dateStart: t.start,
        dateDeadline: t.due,
        estimate: t.estimate == null ? null : Number(t.estimate),
        remaining: round1(remaining),
        overdue: !!t.due && t.due < today,
        assigneeIds: t.assignees,
        /** Per penanggung jawab: indeks minggu tempat tugas ini dibebankan (null = belum dijadwalkan). */
        weeksOf: spread,
        canEdit: t.role >= ACCESS_LEVEL.owner || (canWrite && t.role >= ACCESS_LEVEL.editor),
      };
    });

    const visibleSpaces = await this.spaces.tree(tx);
    const summaries = new Map((await this.spaces.summaries(tx, opts.spaceId)).map((s) => [s.spaceId, s]));
    return {
      today,
      weeks: weeks.map((w) => ({ from: w, to: addDays(w, 6) })),
      people: [...byEmployee.values()]
        .map(({ isWorkday: _w, ...p }) => ({
          ...p,
          unscheduled: { tasks: p.unscheduled.tasks, hours: round1(p.unscheduled.hours) },
          weeks: p.weeks.map((w) => ({
            hours: round1(w.hours),
            capacity: round1(w.capacity),
            tasks: w.tasks,
            level: loadLevel(w.hours, w.capacity),
          })),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "id")),
      tasks: out,
      spaces: visibleSpaces.spaces
        .filter((s) => !opts.spaceId || s.id === opts.spaceId)
        .map((s) => ({
          id: s.id,
          name: s.name,
          icon: s.icon,
          color: s.color,
          projects: summaries.get(s.id)?.projects ?? 0,
          open: summaries.get(s.id)?.open ?? 0,
          overdue: summaries.get(s.id)?.overdue ?? 0,
          doneWeek: summaries.get(s.id)?.doneWeek ?? 0,
        })),
    };
  }
}
