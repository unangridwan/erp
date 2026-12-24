import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, isNull, or, schema, sql, type Db } from "@erp/db";
import {
  automationMatches,
  BUILTIN_PROJECT_TEMPLATES,
  businessToday,
  daysBetween,
  DOC_TEMPLATES,
  extractText,
  ACCESS_LEVEL,
  hasPermission,
  myTaskBucket,
  nextTaskOccurrence,
  projectAutomationSchema,
  projectSchema,
  TIMER_CONFIRM_HOURS,
  timerHours,
  type ProjectAutomation,
  type projectFromTemplateSchema,
  type timerStopSchema,
} from "@erp/shared";
import type { z } from "zod";
import { fieldError } from "../accounting/context.js";
import {
  ActivityService,
  registerActivityGuard,
  registerCommentHook,
  registerReaderFilter,
} from "../activity/activity.service.js";
import { CONFIG, type AppConfig } from "../config.js";
import { OWNER_DB, TenantDb } from "../common/database.js";
import { reportError } from "../common/error-reporting.js";
import { currentContext, runWithContext } from "../common/request-context.js";
import { NotificationService } from "../notifications/notification.service.js";
import { ProjectService, type Project } from "./project.service.js";
import { canSeeProject, projectReaders, projectRole } from "./project-access.js";
import { TaskService, type Task, type TaskChangeEvent } from "./task.service.js";

const P = schema.projects;
const ST = schema.projectStages;
const PM = schema.projectMembers;
const T = schema.projectTasks;
const TA = schema.projectTaskAssignees;
const CL = schema.projectTaskChecklists;
const DEP = schema.projectTaskDependencies;
const CF = schema.projectCustomFields;
const V = schema.projectViews;
const W = schema.projectTaskWatchers;
const AU = schema.projectAutomations;
const TM = schema.projectTimers;
const NT = schema.projectTaskNotices;
const TS = schema.timesheets;
const E = schema.employees;
const U = schema.users;
const DP = schema.docPages;
const DF = schema.docPageFiles;

type Rule = typeof AU.$inferSelect;
type FromTemplate = z.infer<typeof projectFromTemplateSchema>;
const taskLink = (id: string) => `/projects/tasks/${id}`;

/** Ganti semua id lama → baru di dalam JSON (config view, aturan otomasi, isi halaman). */
function remapJson<J>(value: J, map: Map<string, string>): J {
  if (!map.size) return value;
  let text = JSON.stringify(value);
  for (const [from, to] of map) text = text.split(from).join(to);
  return JSON.parse(text) as J;
}

/**
 * Produktivitas proyek (P3): pengikut & notifikasi tugas, tugas berulang, otomasi proyek, Tugas Saya, timer, template
 * proyek, dan pengingat tenggat harian.
 */
@Injectable()
export class ProjectProductivityService implements OnModuleInit {
  constructor(
    @Inject(TaskService) private readonly tasks: TaskService,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ActivityService) private readonly activity: ActivityService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  onModuleInit() {
    this.tasks.onChange((tx, e) => this.handle(tx, e));
    registerActivityGuard("project", (tx, id) => this.projects.find(tx, id));
    registerActivityGuard("project_task", (tx, id) => this.tasks.findTask(tx, id));
    registerReaderFilter("project", (tx, id, users) =>
      projectReaders(tx, id, currentContext().companyId, users),
    );
    registerReaderFilter("project_task", async (tx, id, users) => new Set(await this.readers(tx, id, users)));
    registerCommentHook("project_task", {
      followers: (tx, id) => this.watcherIds(tx, id),
      onComment: (tx, id, userId) => this.watch(tx, id, [userId]),
    });
  }

  /* ───────────── Pendengar perubahan tugas ───────────── */

  private async handle(tx: Db, e: TaskChangeEvent) {
    const ctx = currentContext();
    const task = e.task;
    const addedUsers = e.addedAssignees?.length ? await this.employeeUsers(tx, e.addedAssignees) : [];
    await this.watch(tx, task.id, [
      ...(e.kind === "created" && ctx.userId ? [ctx.userId] : []),
      ...addedUsers,
    ]);
    const actor = await this.actorName(tx);
    if (addedUsers.length)
      await this.notifications.notify(tx, addedUsers, {
        kind: "task_assigned",
        title: `${actor} menugaskan Anda: ${task.name}`.slice(0, 200),
        body: null,
        link: taskLink(task.id),
      });
    if (e.stage) {
      const watchers = (await this.watcherIds(tx, task.id)).filter((u) => !addedUsers.includes(u));
      if (watchers.length)
        await this.notifications.notify(tx, watchers, {
          kind: "task_status",
          title: `${task.name}: ${e.stage.from?.name ?? "—"} → ${e.stage.to.name}`.slice(0, 200),
          body: `Diubah oleh ${actor}`,
          link: taskLink(task.id),
        });
      if (e.stage.to.isDone && !e.stage.from?.isDone && task.recurrence) await this.spawnNext(tx, task);
    }
    if (e.automated) return;
    if (e.kind === "created") await this.runRules(tx, task, "task_created");
    if (e.kind === "checklist_completed") await this.runRules(tx, task, "checklist_completed");
    if (e.kind === "updated" && e.stage) await this.runRules(tx, task, "status_changed", e.stage.to.id);
    if (e.kind === "updated" && e.addedAssignees?.length) await this.runRules(tx, task, "assignee_changed");
  }

  private async actorName(tx: Db) {
    const userId = currentContext().userId;
    if (!userId) return "Otomasi";
    const [me] = await tx.select({ name: U.name }).from(U).where(eq(U.id, userId));
    return me?.name ?? "Seseorang";
  }

  private async employeeUsers(tx: Db, employeeIds: string[]) {
    if (!employeeIds.length) return [];
    const rows = await tx.select({ userId: E.userId }).from(E).where(inArray(E.id, employeeIds));
    return rows.map((r) => r.userId).filter((u): u is string => !!u);
  }

  /* ───────────── Pengikut ───────────── */

  /** Pengikut yang masih bisa melihat tugas (yang aksesnya dicabut tidak diberi tahu lagi). */
  async watcherIds(tx: Db, taskId: string) {
    const rows = await tx.select({ userId: W.userId }).from(W).where(eq(W.taskId, taskId));
    return this.readers(
      tx,
      taskId,
      rows.map((r) => r.userId),
    );
  }

  private async readers(tx: Db, taskId: string, userIds: string[]) {
    if (!userIds.length) return [];
    const [p] = await tx
      .select({ id: P.id, companyId: P.companyId })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(eq(T.id, taskId));
    if (!p) return [];
    const ok = await projectReaders(tx, p.id, p.companyId, userIds);
    return userIds.filter((u) => ok.has(u));
  }

  async watch(tx: Db, taskId: string, userIds: string[]) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (ids.length)
      await tx
        .insert(W)
        .values(ids.map((userId) => ({ taskId, userId })))
        .onConflictDoNothing();
  }

  async watchers(tx: Db, taskId: string) {
    await this.tasks.findTask(tx, taskId);
    const rows = await tx
      .select({ id: U.id, name: U.name })
      .from(W)
      .innerJoin(U, eq(U.id, W.userId))
      .where(eq(W.taskId, taskId))
      .orderBy(asc(U.name));
    return { watching: rows.some((r) => r.id === currentContext().userId), users: rows };
  }

  async setWatching(tx: Db, taskId: string, on: boolean) {
    await this.tasks.findTask(tx, taskId);
    const userId = currentContext().userId;
    if (on) await this.watch(tx, taskId, [userId]);
    else await tx.delete(W).where(and(eq(W.taskId, taskId), eq(W.userId, userId)));
    return this.watchers(tx, taskId);
  }

  /* ───────────── Tugas berulang ───────────── */

  /**
   * Tugas berulang diselesaikan → buat kejadian berikutnya (tanggal digeser sesuai aturan; penanggung jawab, tag,
   * field, dan checklist yang direset ikut disalin). Aturan pindah ke kejadian baru sehingga membuka-menutup ulang tugas
   * lama tidak menggandakan.
   */
  private async spawnNext(tx: Db, task: Task) {
    const rule = task.recurrence!;
    const base = task.dateDeadline ?? task.dateStart ?? businessToday();
    const next = nextTaskOccurrence({ ...rule, weekdays: rule.weekdays }, base);
    const root = task.recurrenceParentId ?? task.id;
    // Klaim aturannya: penyelesaian bersamaan tidak membuat dua kejadian berikutnya.
    const [claimed] = await tx
      .update(T)
      .set({ recurrence: null })
      .where(and(eq(T.id, task.id), isNotNull(T.recurrence)))
      .returning({ id: T.id });
    if (!claimed || !next) return null;
    if (rule.count) {
      const [n] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(T)
        .where(or(eq(T.id, root), eq(T.recurrenceParentId, root)));
      if ((n?.n ?? 0) >= rule.count) return null;
    }
    const shift = daysBetween(base, next);
    const move = (d: string | null) =>
      d ? new Date(Date.parse(`${d}T00:00:00Z`) + shift * 864e5).toISOString().slice(0, 10) : null;
    const row = await this.tasks.create(
      tx,
      {
        projectId: task.projectId,
        parentId: task.parentId,
        name: task.name,
        assigneeIds: await this.tasks.assigneeIds(tx, task.id),
        priority: task.priority,
        dateStart: move(task.dateStart),
        dateDeadline: task.dateDeadline || !task.dateStart ? (move(task.dateDeadline) ?? next) : null,
        estimateHours: task.estimateHours,
        description: task.description,
        tags: task.tags,
        customValues: task.customValues,
      },
      { events: false },
    );
    await tx
      .update(T)
      .set({
        recurrence: rule,
        recurrenceParentId: root,
        descriptionDoc: task.descriptionDoc,
        visibleToGuest: task.visibleToGuest,
      })
      .where(eq(T.id, row.id));
    const items = await tx.select().from(CL).where(eq(CL.taskId, task.id)).orderBy(asc(CL.sequence));
    if (items.length)
      await tx.insert(CL).values(
        items.map((c) => ({
          taskId: row.id,
          name: c.name,
          assigneeId: c.assigneeId,
          sequence: c.sequence,
        })),
      );
    await this.watch(tx, row.id, await this.watcherIds(tx, task.id));
    await this.activity.log(tx, {
      resModel: "project_task",
      resId: task.id,
      action: "comment",
      message: `Tugas berulang: kejadian berikutnya dibuat (${row.dateDeadline ?? row.dateStart ?? next})`,
    });
    return row;
  }

  /* ───────────── Otomasi ───────────── */

  async rules(tx: Db, projectId: string) {
    return tx.select().from(AU).where(eq(AU.projectId, projectId)).orderBy(asc(AU.createdAt));
  }

  async findRule(tx: Db, id: string) {
    const [row] = await tx.select().from(AU).where(eq(AU.id, id));
    if (!row) throw new NotFoundException("Aturan otomasi tidak ditemukan");
    const project = await this.projects.find(tx, row.projectId);
    return { rule: row, project };
  }

  /** Rujukan aturan (status, karyawan, pengguna) harus ada di proyek/perusahaan ini. */
  async validateRule(tx: Db, project: Project, input: ProjectAutomation) {
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const stageIds = new Set(stages.map((s) => s.id));
    if (input.trigger.stageId && !stageIds.has(input.trigger.stageId))
      throw fieldError("trigger", "Status tidak ditemukan di proyek ini");
    for (const a of input.actions) {
      if (a.type === "set_status" && !stageIds.has(a.stageId))
        throw fieldError("actions", "Status tidak ditemukan di proyek ini");
      if (a.type === "assign") {
        const found = await tx
          .select({ id: E.id })
          .from(E)
          .where(and(inArray(E.id, a.employeeIds), eq(E.companyId, project.companyId)));
        if (found.length !== new Set(a.employeeIds).size)
          throw fieldError("actions", "Karyawan tidak ditemukan di perusahaan ini");
      }
      if (a.type === "add_watchers") {
        const found = await tx
          .select({ id: schema.userCompanies.userId })
          .from(schema.userCompanies)
          .where(
            and(
              inArray(schema.userCompanies.userId, a.userIds),
              eq(schema.userCompanies.companyId, project.companyId),
            ),
          );
        if (new Set(found.map((f) => f.id)).size !== new Set(a.userIds).size)
          throw fieldError("actions", "Pengguna tidak ditemukan di perusahaan ini");
      }
    }
  }

  async saveRule(tx: Db, project: Project, input: ProjectAutomation, id?: string) {
    if (!this.projects.canManage(project))
      throw new ForbiddenException("Hanya pengelola proyek yang bisa mengatur otomasi");
    await this.validateRule(tx, project, input);
    const values = {
      name: input.name,
      active: input.active,
      trigger: input.trigger,
      conditions: input.conditions,
      actions: input.actions as Record<string, unknown>[],
    };
    const [row] = id
      ? await tx
          .update(AU)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(AU.id, id))
          .returning()
      : await tx
          .insert(AU)
          .values({ ...values, projectId: project.id, createdBy: currentContext().userId || null })
          .returning();
    return row!;
  }

  /** Jalankan aturan aktif proyek tugas untuk satu pemicu. */
  private async runRules(tx: Db, task: Task, trigger: string, stageId?: string) {
    const rules = await tx
      .select()
      .from(AU)
      .where(
        and(eq(AU.projectId, task.projectId), eq(AU.active, true), sql`${AU.trigger}->>'type' = ${trigger}`),
      );
    let current = task;
    for (const rule of rules) {
      const parsed = projectAutomationSchema.safeParse(rule);
      if (!parsed.success) continue;
      if (
        trigger === "status_changed" &&
        parsed.data.trigger.stageId &&
        parsed.data.trigger.stageId !== stageId
      )
        continue;
      if (!automationMatches(parsed.data.conditions, current)) continue;
      current = await this.execute(tx, rule, parsed.data, current);
    }
  }

  /**
   * Aksi aturan untuk satu tugas. Perubahan memakai jalur edit biasa (tercatat di riwayat, pengikut diberi tahu)
   * tetapi tidak memicu otomasi lagi. Aksi yang ditolak (mis. tugas masih menunggu dependensi) dicatat, aksi lain
   * tetap jalan.
   */
  private async execute(tx: Db, rule: Rule, def: ProjectAutomation, task: Task): Promise<Task> {
    const done: string[] = [];
    const failed: string[] = [];
    let t = task;
    const opts = { automated: true };
    for (const a of def.actions) {
      try {
        switch (a.type) {
          case "set_status":
            if (t.stageId !== a.stageId) t = await this.tasks.patch(tx, t.id, { stageId: a.stageId }, opts);
            break;
          case "assign": {
            const now = await this.tasks.assigneeIds(tx, t.id);
            const ids = a.mode === "replace" ? a.employeeIds : [...new Set([...now, ...a.employeeIds])];
            t = await this.tasks.patch(tx, t.id, { assigneeIds: ids }, opts);
            break;
          }
          case "set_priority":
            t = await this.tasks.patch(tx, t.id, { priority: a.priority }, opts);
            break;
          case "add_tags":
            t = await this.tasks.patch(tx, t.id, { tags: [...t.tags, ...a.tags] }, opts);
            break;
          case "set_deadline": {
            const due = new Date(Date.parse(`${businessToday()}T00:00:00Z`) + a.days * 864e5)
              .toISOString()
              .slice(0, 10);
            t = await this.tasks.patch(
              tx,
              t.id,
              { dateDeadline: due, ...(t.dateStart && t.dateStart > due ? { dateStart: due } : {}) },
              opts,
            );
            break;
          }
          case "add_watchers":
            await this.watch(tx, t.id, a.userIds);
            break;
          case "notify": {
            const to = new Set<string>();
            if (a.to.includes("assignees"))
              for (const u of await this.employeeUsers(tx, await this.tasks.assigneeIds(tx, t.id))) to.add(u);
            if (a.to.includes("watchers")) for (const u of await this.watcherIds(tx, t.id)) to.add(u);
            if (a.to.includes("manager") || a.to.includes("creator")) {
              const [p] = await tx.select({ managerId: P.managerId }).from(P).where(eq(P.id, t.projectId));
              if (a.to.includes("manager") && p?.managerId) to.add(p.managerId);
              if (a.to.includes("creator") && t.createdBy) to.add(t.createdBy);
            }
            const readers = await this.readers(tx, t.id, [...to]);
            if (readers.length)
              await this.notifications.notify(tx, readers, {
                kind: "task_automation",
                title: `${t.name}`.slice(0, 200),
                body: a.message,
                link: taskLink(t.id),
              });
            break;
          }
        }
        done.push(a.type);
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        const res = err.getResponse() as { message?: string | string[] } | string;
        const msg = typeof res === "string" ? res : [res.message ?? err.message].flat().join(", ");
        failed.push(msg);
      }
    }
    await tx
      .update(AU)
      .set({ runCount: sql`${AU.runCount} + 1`, lastRunAt: sql`now()` })
      .where(eq(AU.id, rule.id));
    await this.activity.log(tx, {
      resModel: "project_task",
      resId: t.id,
      action: "comment",
      message: `Otomasi "${rule.name}" dijalankan${failed.length ? `; gagal: ${failed.join("; ")}` : ""}`,
    });
    return t;
  }

  /* ───────────── Pengingat & pemicu tanggal (harian) ───────────── */

  /**
   * Untuk satu perusahaan: (1) pengingat tenggat besok ke penanggung jawab & pengikut, (2) aturan "tenggat mendekat" &
   * "lewat tenggat". Masing-masing sekali per tugas (per tenggat untuk aturan).
   */
  async runDaily(tx: Db, companyId: string) {
    const today = businessToday();
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
    const open = sql`p.company_id = ${companyId} and not p.is_template and p.state in ('active', 'on_hold')
      and not coalesce((select s.is_done from project_stages s where s.id = k.stage_id), false)`;
    const due = await tx.execute<{ id: string; name: string; code: string }>(sql`
      select k.id, k.name, p.code from project_tasks k join projects p on p.id = k.project_id
      where ${open} and k.date_deadline = ${tomorrow}::date
        and not exists (select 1 from project_task_notices n where n.task_id = k.id and n.kind = 'due'
          and n.sent_on = ${today}::date)`);
    let reminders = 0;
    for (const r of due) {
      await tx.insert(NT).values({ taskId: r.id, kind: "due", sentOn: today });
      const users = new Set([
        ...(await this.readers(
          tx,
          r.id,
          await this.employeeUsers(tx, await this.tasks.assigneeIds(tx, r.id)),
        )),
        ...(await this.watcherIds(tx, r.id)),
      ]);
      if (!users.size) continue;
      await this.notifications.notify(
        tx,
        [...users],
        {
          kind: "task_due",
          title: `Tenggat besok: ${r.name}`.slice(0, 200),
          body: r.code,
          link: taskLink(r.id),
          companyId,
        },
        { includeSelf: true },
      );
      reminders++;
    }
    let automations = 0;
    const rules = await tx.execute<Rule & { project_id: string }>(sql`
      select a.* from project_automations a join projects p on p.id = a.project_id
      where p.company_id = ${companyId} and not p.is_template and p.state in ('active', 'on_hold') and a.active
        and a.trigger->>'type' in ('due_soon', 'due_passed')`);
    for (const raw of rules) {
      const rule = (await tx.select().from(AU).where(eq(AU.id, raw.id)))[0]!;
      const parsed = projectAutomationSchema.safeParse(rule);
      if (!parsed.success) continue;
      const days = parsed.data.trigger.days ?? 0;
      const when =
        parsed.data.trigger.type === "due_soon"
          ? sql`k.date_deadline = ${today}::date + ${days}::int`
          : sql`k.date_deadline < ${today}::date`;
      const kind = `rule:${rule.id}`;
      const hits = await tx.execute<{ id: string; deadline: string }>(sql`
        select k.id, k.date_deadline::text as deadline from project_tasks k join projects p on p.id = k.project_id
        where k.project_id = ${rule.projectId} and ${open} and ${when}
          and not exists (select 1 from project_task_notices n where n.task_id = k.id and n.kind = ${kind}
            and n.sent_on = k.date_deadline)
        limit 500`);
      for (const h of hits) {
        await tx.insert(NT).values({ taskId: h.id, kind, sentOn: h.deadline });
        const task = await this.tasks.findTask(tx, h.id);
        if (!automationMatches(parsed.data.conditions, task)) continue;
        await this.execute(tx, rule, parsed.data, task);
        automations++;
      }
    }
    return { reminders, automations };
  }

  /* ───────────── Tugas Saya ───────────── */

  async myTasks(tx: Db, includeDone: boolean) {
    const ctx = currentContext();
    const me = await this.projects.myEmployee(tx);
    const today = businessToday();
    const myProjects = me
      ? await tx
          .select({ id: P.id, code: P.code, name: P.name })
          .from(PM)
          .innerJoin(P, eq(P.id, PM.projectId))
          .where(
            and(
              eq(PM.employeeId, me.id),
              eq(P.companyId, ctx.companyId),
              eq(P.isTemplate, false),
              inArray(P.state, ["active", "on_hold", "draft"]),
              sql`${projectRole(P.id)} >= 2`,
            ),
          )
          .orderBy(asc(P.code))
      : [];
    if (!me) return { today, employeeId: null, tasks: [], checklist: [], projects: [] };
    const ids = await tx.execute<{ id: string }>(sql`
      select k.id from project_tasks k join projects p on p.id = k.project_id
      left join project_stages s on s.id = k.stage_id
      where p.company_id = ${ctx.companyId} and not p.is_template and p.state not in ('done', 'cancel')
        and ${canSeeProject(sql`p.id`)}
        and (exists (select 1 from project_task_assignees a where a.task_id = k.id and a.employee_id = ${me.id})
          or exists (select 1 from project_task_checklists c where c.task_id = k.id and c.assignee_id = ${me.id}
            and not c.done))
        and (not coalesce(s.is_done, false)
          or (${includeDone} and k.done_at >= now() - interval '7 days'))
      limit 1000`);
    const list = ids.length
      ? await this.tasks.tasks(
          tx,
          inArray(
            T.id,
            [...ids].map((r) => r.id),
          ),
        )
      : [];
    const projectIds = [...new Set(list.map((t) => t.projectId))];
    const stageInfo = new Map<string, { name: string; color: string; isDone: boolean }>();
    const doneStage = new Map<string, string>();
    const openStage = new Map<string, string>();
    // Sama dengan syarat PATCH /project-tasks/:id: project.write + peran editor di proyeknya.
    const canWrite = hasPermission(ctx.permissions, "project.write");
    const editable = new Set<string>();
    for (const pid of projectIds) {
      const [p] = await tx
        .select({ companyId: P.companyId, role: projectRole(P.id) })
        .from(P)
        .where(eq(P.id, pid));
      if (canWrite && p!.role >= ACCESS_LEVEL.editor) editable.add(pid);
      const stages = await this.projects.stages(tx, p!.companyId, pid);
      for (const s of stages) stageInfo.set(s.id, { name: s.name, color: s.color, isDone: s.isDone });
      const d = stages.find((s) => s.isDone);
      if (d) doneStage.set(pid, d.id);
      const o = stages.find((s) => !s.isDone);
      if (o) openStage.set(pid, o.id);
    }
    const checklist = await tx
      .select({ id: CL.id, taskId: CL.taskId, name: CL.name, done: CL.done })
      .from(CL)
      .innerJoin(T, eq(T.id, CL.taskId))
      .where(and(eq(CL.assigneeId, me.id), inArray(CL.taskId, list.length ? list.map((t) => t.id) : [me.id])))
      .orderBy(asc(CL.sequence));
    const rank = { urgent: 0, high: 1, normal: 2, low: 3 } as Record<string, number>;
    return {
      today,
      employeeId: me.id,
      projects: myProjects,
      checklist,
      tasks: list
        .map((t) => ({
          ...t,
          mine: t.assigneeIds.includes(me.id),
          canEdit: editable.has(t.projectId),
          bucket: myTaskBucket(t.dateDeadline, today),
          stage: t.stageId ? (stageInfo.get(t.stageId) ?? null) : null,
          doneStageId: doneStage.get(t.projectId) ?? null,
          openStageId: openStage.get(t.projectId) ?? null,
        }))
        .sort(
          (a, b) =>
            Number(a.done) - Number(b.done) ||
            (a.dateDeadline ?? "9999").localeCompare(b.dateDeadline ?? "9999") ||
            (rank[a.priority] ?? 2) - (rank[b.priority] ?? 2),
        ),
    };
  }

  /** Penanggung jawab tugas (atau pemegang project.write) boleh menyelesaikan/membuka lagi dari Tugas Saya. */
  async completeMine(tx: Db, taskId: string, done: boolean) {
    const task = await this.tasks.findTask(tx, taskId);
    const me = await this.projects.myEmployee(tx);
    const mine = me ? (await this.tasks.assigneeIds(tx, taskId)).includes(me.id) : false;
    if (!mine && !hasPermission(currentContext().permissions, "project.write"))
      throw new ForbiddenException("Hanya penanggung jawab tugas yang bisa menandainya");
    const project = await this.projects.find(tx, task.projectId);
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const target = done ? stages.find((s) => s.isDone) : stages.find((s) => !s.isDone);
    if (!target) throw new BadRequestException("Proyek tidak punya status selesai");
    return this.tasks.patch(tx, taskId, { stageId: target.id });
  }

  /** Centang butir checklist dari Tugas Saya: butir milik saya, atau tugas yang saya pegang. */
  async toggleMyChecklist(tx: Db, itemId: string, done: boolean) {
    const [item] = await tx.select().from(CL).where(eq(CL.id, itemId));
    if (!item) throw new NotFoundException("Butir checklist tidak ditemukan");
    const me = await this.projects.myEmployee(tx);
    const mine =
      !!me && (item.assigneeId === me.id || (await this.tasks.assigneeIds(tx, item.taskId)).includes(me.id));
    if (!mine && !hasPermission(currentContext().permissions, "project.write"))
      throw new ForbiddenException("Hanya penanggung jawab tugas yang bisa menandainya");
    return this.tasks.updateChecklist(tx, itemId, { done });
  }

  /** Tambah cepat dari Tugas Saya: anggota proyek (atau project.write), langsung ditugaskan ke saya. */
  async quickAdd(tx: Db, input: { projectId: string; name: string; dateDeadline?: string | null }) {
    const me = await this.projects.myEmployee(tx);
    if (!me)
      throw new BadRequestException("Akun Anda belum terhubung dengan data karyawan di perusahaan ini");
    const project = await this.projects.find(tx, input.projectId);
    if (project.isTemplate) throw fieldError("projectId", "Proyek ini adalah template");
    const member = await this.projects.member(tx, project.id, me.id);
    if (!member && !hasPermission(currentContext().permissions, "project.write"))
      throw fieldError("projectId", "Anda bukan anggota proyek ini");
    return this.tasks.create(tx, {
      projectId: project.id,
      name: input.name,
      assigneeIds: [me.id],
      priority: "normal",
      dateDeadline: input.dateDeadline ?? null,
    });
  }

  /* ───────────── Timer ───────────── */

  async timer(tx: Db) {
    const [row] = await tx
      .select({
        timer: TM,
        taskName: T.name,
        projectCode: P.code,
        projectName: P.name,
      })
      .from(TM)
      .innerJoin(P, eq(P.id, TM.projectId))
      .leftJoin(T, eq(T.id, TM.taskId))
      .where(eq(TM.userId, currentContext().userId));
    if (!row) return null;
    return {
      ...row.timer,
      taskName: row.taskName,
      projectCode: row.projectCode,
      projectName: row.projectName,
      elapsedMs: Date.now() - row.timer.startedAt.getTime(),
      now: new Date().toISOString(),
    };
  }

  /** Mulai timer di tugas; timer lain yang berjalan dihentikan dulu (dicatat sebagai timesheet draf). */
  async startTimer(tx: Db, taskId: string) {
    const task = await this.tasks.findTask(tx, taskId);
    const me = await this.projects.myEmployee(tx);
    if (!me)
      throw new BadRequestException("Akun Anda belum terhubung dengan data karyawan di perusahaan ini");
    await this.projects.assertTimesheet(tx, me.id, { projectId: task.projectId, taskId });
    const running = await this.timer(tx);
    let stopped = null;
    if (running) {
      if (running.taskId === taskId) return { timer: running, stopped: null };
      if (running.elapsedMs > TIMER_CONFIRM_HOURS * 3_600_000)
        throw new BadRequestException(
          "Timer sebelumnya berjalan lebih dari 12 jam; hentikan dulu dan isi jam sebenarnya",
        );
      stopped = await this.stopTimer(tx, {});
    }
    await tx.insert(TM).values({
      userId: currentContext().userId,
      employeeId: me.id,
      projectId: task.projectId,
      taskId,
    });
    return { timer: await this.timer(tx), stopped };
  }

  /** Hentikan timer → timesheet draf (jam dibulatkan 0,25) pada tanggal mulai. */
  async stopTimer(tx: Db, input: z.infer<typeof timerStopSchema>) {
    const running = await this.timer(tx);
    if (!running) throw new NotFoundException("Tidak ada timer yang berjalan");
    // Dua permintaan bersamaan: hanya yang berhasil menghapus timer yang mencatat timesheet.
    const [taken] = await tx.delete(TM).where(eq(TM.id, running.id)).returning({ id: TM.id });
    if (!taken) throw new NotFoundException("Tidak ada timer yang berjalan");
    if (input.discard) return null;
    if (running.elapsedMs > TIMER_CONFIRM_HOURS * 3_600_000 && input.hours == null)
      throw fieldError("hours", "Timer berjalan lebih dari 12 jam; isi jam kerja sebenarnya");
    const hours = input.hours ?? timerHours(running.elapsedMs);
    const date = businessToday(running.startedAt);
    const [emp] = await tx.select().from(E).where(eq(E.id, running.employeeId));
    await this.projects.assertTimesheet(tx, running.employeeId, {
      projectId: running.projectId,
      taskId: running.taskId,
    });
    const day = (await this.projects.dayTotals(tx, running.employeeId, [date])).get(date) ?? 0;
    if (day + hours > 24) throw fieldError("hours", "Total jam pada tanggal ini melebihi 24 jam");
    const [row] = await tx
      .insert(TS)
      .values({
        companyId: emp!.companyId,
        employeeId: running.employeeId,
        projectId: running.projectId,
        taskId: running.taskId,
        date,
        hours: hours.toFixed(2),
        description: input.description || running.taskName || null,
        billable: true,
        createdBy: currentContext().userId,
      })
      .returning();
    return row!;
  }

  /* ───────────── Template proyek ───────────── */

  async templates(tx: Db) {
    const rows = await tx
      .select({
        id: P.id,
        code: P.code,
        name: P.name,
        description: P.description,
        tasks: sql<number>`(select count(*)::int from ${T} t where t.project_id = ${P.id})`,
      })
      .from(P)
      .where(and(eq(P.companyId, currentContext().companyId), eq(P.isTemplate, true), canSeeProject(P.id)))
      .orderBy(asc(P.name));
    return {
      builtin: BUILTIN_PROJECT_TEMPLATES.map((t) => ({
        key: t.key,
        name: t.name,
        description: t.description,
        icon: t.icon,
        tasks: t.tasks.length,
      })),
      projects: rows,
    };
  }

  async setTemplate(tx: Db, projectId: string, isTemplate: boolean) {
    const project = await this.projects.find(tx, projectId);
    if (!this.projects.canManage(project)) throw new ForbiddenException("Tidak berhak mengubah proyek ini");
    await tx
      .update(P)
      .set({ isTemplate, ...(isTemplate ? { state: "draft" as const } : {}), updatedAt: sql`now()` })
      .where(eq(P.id, projectId));
    await this.activity.log(tx, {
      resModel: "project",
      resId: projectId,
      action: "comment",
      message: isTemplate ? "Dijadikan template proyek" : "Bukan template lagi",
    });
    return this.projects.find(tx, projectId);
  }

  /** Buat proyek baru dari template bawaan atau proyek template (tanggal digeser ke tanggal mulai baru). */
  async fromTemplate(tx: Db, input: FromTemplate) {
    if (input.template) {
      const tpl = BUILTIN_PROJECT_TEMPLATES.find((t) => t.key === input.template);
      if (!tpl) throw fieldError("template", "Template tidak ditemukan");
      return this.fromBuiltin(tx, tpl, input);
    }
    const src = await this.projects.find(tx, input.sourceId!);
    if (!src.isTemplate) throw fieldError("sourceId", "Proyek ini bukan template");
    if (!input.spaceId && src.spaceId) {
      // Bawaan: ruang yang sama dengan template, selama pemanggil boleh menambah proyek di sana.
      const own = await this.projects.findSpace(tx, src.spaceId, 2).catch(() => null);
      if (own) return this.copyProject(tx, src, { ...input, spaceId: own.id, folderId: src.folderId });
    }
    return this.copyProject(tx, src, input);
  }

  private async newProject(tx: Db, input: FromTemplate, extra: Partial<z.input<typeof projectSchema>> = {}) {
    const parsed = projectSchema.parse({
      ...extra,
      name: input.name,
      code: input.code ?? null,
      partnerId: input.partnerId ?? null,
      managerId: input.managerId ?? null,
      dateStart: input.dateStart,
      state: "active",
      billingType: input.partnerId ? (extra.billingType ?? "none") : "none",
    });
    return this.projects.create(tx, parsed, { spaceId: input.spaceId, folderId: input.folderId });
  }

  private async fromBuiltin(tx: Db, tpl: (typeof BUILTIN_PROJECT_TEMPLATES)[number], input: FromTemplate) {
    const ctx = currentContext();
    const last = Math.max(...tpl.tasks.map((t) => t.due));
    const day = (n: number) =>
      new Date(Date.parse(`${input.dateStart}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    const project = await this.newProject(tx, input, {
      dateEnd: day(last),
      description: tpl.description[0],
    });
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const first = stages.find((s) => !s.isDone)!;
    const ids: string[] = [];
    for (const [i, t] of tpl.tasks.entries()) {
      const [row] = await tx
        .insert(T)
        .values({
          projectId: project.id,
          stageId: first.id,
          name: t.name,
          priority: t.priority ?? "normal",
          dateStart: day(t.start),
          dateDeadline: day(t.due),
          estimateHours: t.estimate != null ? t.estimate.toFixed(2) : null,
          tags: t.tags ?? [],
          sequence: (i + 1) * 10,
          createdBy: ctx.userId || null,
        })
        .returning({ id: T.id });
      ids.push(row!.id);
      if (t.checklist?.length)
        await tx
          .insert(CL)
          .values(t.checklist.map((name, j) => ({ taskId: row!.id, name, sequence: (j + 1) * 10 })));
    }
    const deps = tpl.tasks.flatMap((t, i) =>
      (t.after ?? []).map((a) => ({ taskId: ids[i]!, dependsOnId: ids[a]! })),
    );
    if (deps.length) await tx.insert(DEP).values(deps);
    if (input.includeDocs)
      for (const [i, d] of (tpl.docs ?? []).entries()) {
        const doc = DOC_TEMPLATES.find((x) => x.key === d.template)?.doc();
        if (!doc) continue;
        await tx.insert(DP).values({
          companyId: project.companyId,
          projectId: project.id,
          title: d.title,
          icon: d.icon,
          content: doc,
          contentText: extractText(doc, 20000),
          sequence: (i + 1) * 10,
          createdBy: ctx.userId || null,
          updatedBy: ctx.userId || null,
        });
      }
    await this.activity.log(tx, {
      resModel: "project",
      resId: project.id,
      action: "comment",
      message: `Dibuat dari template ${tpl.name[0]}`,
    });
    return project;
  }

  /**
   * Salin proyek template: status khusus, field kustom, view bersama, anggota, tugas (+subtugas, penanggung jawab,
   * checklist direset, dependensi, aturan berulang), aturan otomasi, dan halaman Docs. Tanggal digeser sejauh selisih
   * tanggal mulai template → tanggal mulai baru.
   */
  private async copyProject(tx: Db, src: Project, input: FromTemplate) {
    const ctx = currentContext();
    const srcTasks = await tx.select().from(T).where(eq(T.projectId, src.id)).orderBy(asc(T.sequence));
    const dates = srcTasks.flatMap((t) => [t.dateStart, t.dateDeadline]).filter((d): d is string => !!d);
    const base = src.dateStart ?? dates.sort()[0] ?? input.dateStart;
    const shift = daysBetween(base, input.dateStart);
    const move = (d: string | null) =>
      d ? new Date(Date.parse(`${d}T00:00:00Z`) + shift * 864e5).toISOString().slice(0, 10) : null;
    const project = await this.newProject(tx, input, {
      dateEnd: move(src.dateEnd),
      budgetHours: src.budgetHours,
      budgetCost: src.budgetCost,
      billingType: src.billingType,
      billRate: src.billRate,
      fixedPrice: src.fixedPrice,
      productId: src.productId,
      branchId: src.branchId,
      businessUnitId: src.businessUnitId,
      profitCenterId: src.profitCenterId,
      description: src.description,
    });
    const ids = new Map<string, string>();

    // Status khusus proyek
    const ownStages = await tx.select().from(ST).where(eq(ST.projectId, src.id)).orderBy(asc(ST.sequence));
    for (const s of ownStages) {
      const [row] = await tx
        .insert(ST)
        .values({
          companyId: project.companyId,
          projectId: project.id,
          name: s.name,
          color: s.color,
          category: s.category,
          sequence: s.sequence,
          isDone: s.isDone,
          fold: s.fold,
        })
        .returning({ id: ST.id });
      ids.set(s.id, row!.id);
    }
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const firstOpen = stages.find((s) => !s.isDone)!;
    const doneIds = new Set(stages.filter((s) => s.isDone).map((s) => s.id));

    // Field kustom
    for (const f of await tx.select().from(CF).where(eq(CF.projectId, src.id))) {
      const [row] = await tx
        .insert(CF)
        .values({
          projectId: project.id,
          name: f.name,
          fieldType: f.fieldType,
          options: f.options,
          sequence: f.sequence,
        })
        .returning({ id: CF.id });
      ids.set(f.id, row!.id);
    }

    // Anggota
    const memberIds = new Set<string>();
    if (input.includeMembers) {
      const members = await tx.select().from(PM).where(eq(PM.projectId, src.id));
      if (members.length)
        await tx.insert(PM).values(
          members.map((m) => ({
            projectId: project.id,
            employeeId: m.employeeId,
            role: m.role,
            costRate: m.costRate,
            billRate: m.billRate,
          })),
        );
      for (const m of members) memberIds.add(m.employeeId);
    }

    // Tugas: induk dulu.
    const pending = [...srcTasks];
    const ordered: typeof srcTasks = [];
    const placed = new Set<string>();
    while (pending.length) {
      const i = pending.findIndex(
        (t) => !t.parentId || placed.has(t.parentId) || !srcTasks.some((x) => x.id === t.parentId),
      );
      const [t] = pending.splice(i < 0 ? 0 : i, 1);
      ordered.push(t!);
      placed.add(t!.id);
    }
    for (const t of ordered) {
      const stageId = t.stageId ? (ids.get(t.stageId) ?? t.stageId) : firstOpen.id;
      const [row] = await tx
        .insert(T)
        .values({
          projectId: project.id,
          parentId: t.parentId ? (ids.get(t.parentId) ?? null) : null,
          stageId: doneIds.has(stageId) ? firstOpen.id : stageId,
          name: t.name,
          priority: t.priority,
          dateStart: move(t.dateStart),
          dateDeadline: move(t.dateDeadline),
          estimateHours: t.estimateHours,
          description: t.description,
          descriptionDoc: t.descriptionDoc,
          tags: t.tags,
          customValues: remapJson(t.customValues, ids),
          recurrence: t.recurrence,
          visibleToGuest: t.visibleToGuest,
          sequence: t.sequence,
          createdBy: ctx.userId || null,
        })
        .returning({ id: T.id });
      ids.set(t.id, row!.id);
    }
    const oldTaskIds = srcTasks.map((t) => t.id);
    if (oldTaskIds.length) {
      if (input.includeMembers) {
        const as = await tx.select().from(TA).where(inArray(TA.taskId, oldTaskIds));
        const keep = as.filter((a) => memberIds.has(a.employeeId));
        if (keep.length)
          await tx.insert(TA).values(
            keep.map((a) => ({
              taskId: ids.get(a.taskId)!,
              employeeId: a.employeeId,
              sequence: a.sequence,
            })),
          );
        for (const t of srcTasks) {
          const first = keep
            .filter((a) => a.taskId === t.id)
            .sort((a, b) => a.sequence - b.sequence || a.employeeId.localeCompare(b.employeeId))[0];
          if (first)
            await tx
              .update(T)
              .set({ assigneeId: first.employeeId })
              .where(eq(T.id, ids.get(t.id)!));
        }
      }
      const items = await tx.select().from(CL).where(inArray(CL.taskId, oldTaskIds));
      if (items.length)
        await tx.insert(CL).values(
          items.map((c) => ({
            taskId: ids.get(c.taskId)!,
            name: c.name,
            sequence: c.sequence,
            assigneeId:
              input.includeMembers && c.assigneeId && memberIds.has(c.assigneeId) ? c.assigneeId : null,
          })),
        );
      const deps = await tx.select().from(DEP).where(inArray(DEP.taskId, oldTaskIds));
      const inside = deps.filter((d) => ids.has(d.dependsOnId));
      if (inside.length)
        await tx
          .insert(DEP)
          .values(inside.map((d) => ({ taskId: ids.get(d.taskId)!, dependsOnId: ids.get(d.dependsOnId)! })));
    }

    // View bersama & otomasi
    const views = await tx
      .select()
      .from(V)
      .where(and(eq(V.projectId, src.id), isNull(V.userId)));
    if (views.length)
      await tx.insert(V).values(
        views.map((v) => ({
          projectId: project.id,
          name: v.name,
          kind: v.kind,
          config: remapJson(v.config, ids),
          sequence: v.sequence,
          createdBy: ctx.userId || null,
        })),
      );
    const rules = await tx.select().from(AU).where(eq(AU.projectId, src.id));
    if (rules.length)
      await tx.insert(AU).values(
        rules.map((r) => ({
          projectId: project.id,
          name: r.name,
          active: r.active,
          trigger: remapJson(r.trigger, ids),
          conditions: r.conditions,
          actions: remapJson(r.actions, ids),
          createdBy: ctx.userId || null,
        })),
      );

    // Halaman Docs proyek (tanpa arsip), gambar ikut ditautkan ke blob yang sama.
    if (input.includeDocs) {
      const pages = await tx
        .select()
        .from(DP)
        .where(and(eq(DP.projectId, src.id), isNull(DP.archivedAt)))
        .orderBy(asc(DP.sequence));
      const pageIds = new Map<string, string>();
      const left = [...pages];
      while (left.length) {
        const i = left.findIndex(
          (p) => !p.parentId || pageIds.has(p.parentId) || !pages.some((x) => x.id === p.parentId),
        );
        const [pg] = left.splice(i < 0 ? 0 : i, 1);
        const [row] = await tx
          .insert(DP)
          .values({
            companyId: project.companyId,
            projectId: project.id,
            parentId: pg!.parentId ? (pageIds.get(pg!.parentId) ?? null) : null,
            title: pg!.title,
            icon: pg!.icon,
            content: pg!.content,
            contentText: pg!.contentText,
            mentionIds: pg!.mentionIds,
            sequence: pg!.sequence,
            createdBy: ctx.userId || null,
            updatedBy: ctx.userId || null,
          })
          .returning({ id: DP.id });
        pageIds.set(pg!.id, row!.id);
      }
      if (pageIds.size) {
        const files = await tx
          .select()
          .from(DF)
          .where(inArray(DF.pageId, [...pageIds.keys()]));
        const fileIds = new Map<string, string>();
        for (const f of files) {
          const [row] = await tx
            .insert(DF)
            .values({
              pageId: pageIds.get(f.pageId)!,
              blobId: f.blobId,
              fileName: f.fileName,
              createdBy: ctx.userId || null,
            })
            .returning({ id: DF.id });
          fileIds.set(f.id, row!.id);
        }
        const map = new Map([...ids, ...pageIds, ...fileIds]);
        for (const newId of pageIds.values()) {
          const [pg] = await tx.select({ content: DP.content }).from(DP).where(eq(DP.id, newId));
          const next = remapJson(pg!.content, map);
          if (JSON.stringify(next) !== JSON.stringify(pg!.content))
            await tx.update(DP).set({ content: next }).where(eq(DP.id, newId));
        }
      }
    }
    await this.activity.log(tx, {
      resModel: "project",
      resId: project.id,
      action: "comment",
      message: `Dibuat dari template ${src.code} ${src.name}`,
    });
    return project;
  }
}

/** Penjadwal pengingat tenggat & otomasi tanggal (tiap jam; de-dup per tugas per hari/tenggat). */
@Injectable()
export class ProjectReminderScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("ProjectReminder");
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(OWNER_DB) private readonly ownerDb: Db,
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectProductivityService) private readonly service: ProjectProductivityService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.projectReminder.scheduler) return;
    this.timer = setInterval(
      () =>
        void this.runAll().catch((e: unknown) => {
          this.logger.error(e);
          reportError(e, { job: "project-reminder" });
        }),
      60 * 60_000,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async runAll() {
    const tenants = await this.ownerDb.select({ id: schema.tenants.id }).from(schema.tenants);
    let total = 0;
    for (const t of tenants) {
      const companies = await this.ownerDb
        .select({ id: schema.companies.id })
        .from(schema.companies)
        .where(eq(schema.companies.tenantId, t.id));
      for (const c of companies) {
        const r = await runWithContext(
          { tenantId: t.id, userId: "", companyIds: [c.id], companyId: c.id, permissions: [] },
          () => this.tenantDb.runAs(t.id, (tx) => this.service.runDaily(tx, c.id)),
        );
        total += r.reminders + r.automations;
      }
    }
    if (total) this.logger.log(`${total} pengingat/otomasi tugas dijalankan`);
    return total;
  }
}
