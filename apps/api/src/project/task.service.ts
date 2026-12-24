import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, eq, inArray, isNull, or, schema, sql, type Db } from "@erp/db";
import {
  allowedFor,
  DocValidationError,
  extractText,
  sanitizeDoc,
  type DocNode,
  hasDependencyCycle,
  recurrenceSchema,
  validateCustomValues,
  type checklistItemSchema,
  type checklistPatchSchema,
  type projectFieldSchema,
  type projectStagesSchema,
  type projectTaskV2Schema,
  type projectViewPatchSchema,
  type projectViewSchema,
  type ProjectFieldDef,
  type taskPatchSchema,
} from "@erp/shared";
import type { z } from "zod";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { currentContext } from "../common/request-context.js";
import { assertProjectEditor, canSeeProject, projectReaders, projectRole } from "./project-access.js";
import { ProjectService, type Project } from "./project.service.js";

const P = schema.projects;
const ST = schema.projectStages;
const PM = schema.projectMembers;
const T = schema.projectTasks;
const TA = schema.projectTaskAssignees;
const CL = schema.projectTaskChecklists;
const DEP = schema.projectTaskDependencies;
const CF = schema.projectCustomFields;
const V = schema.projectViews;
const TS = schema.timesheets;
const E = schema.employees;
const L = schema.activityLogs;

type Stage = typeof ST.$inferSelect;
export type Task = typeof T.$inferSelect;

/** Perubahan tugas untuk pendengar (pengikut, tugas berulang, otomasi), dijalankan di transaksi yang sama. */
export interface TaskChangeEvent {
  kind: "created" | "updated" | "checklist_completed";
  task: Task;
  before?: Task;
  /** Status berubah (dari → ke). */
  stage?: { from: Stage | null; to: Stage };
  /** Karyawan yang baru ditambahkan sebagai penanggung jawab. */
  addedAssignees?: string[];
  /** Perubahan dibuat oleh aturan otomasi (otomasi tidak dipicu lagi agar tidak berantai). */
  automated?: boolean;
}
export interface TaskChangeOpts {
  log?: boolean;
  /** false = tanpa pendengar (mis. salin template). */
  events?: boolean;
  automated?: boolean;
}
type CreateInput = z.infer<typeof projectTaskV2Schema>;
type PatchInput = z.infer<typeof taskPatchSchema>;

/** Dependensi ke tugas di proyek yang tidak boleh dilihat: tetap ada, namanya disamarkan. */
const HIDDEN_TASK = "(tugas di proyek privat)";

const PRIORITY_ID: Record<string, string> = {
  low: "Rendah",
  normal: "Normal",
  high: "Tinggi",
  urgent: "Mendesak",
};

/** Tugas proyek v2: data kaya, edit sebagian, massal, checklist, dependensi, status & field per proyek, view. */
@Injectable()
export class TaskService {
  constructor(
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {}

  private readonly listeners: ((tx: Db, e: TaskChangeEvent) => Promise<void>)[] = [];
  /** Daftarkan pendengar perubahan tugas (dipanggil di transaksi yang sama, berurutan). */
  onChange(fn: (tx: Db, e: TaskChangeEvent) => Promise<void>) {
    this.listeners.push(fn);
  }
  private async emit(tx: Db, e: TaskChangeEvent, opts: TaskChangeOpts) {
    if (opts.events === false) return;
    for (const fn of this.listeners) await fn(tx, { ...e, automated: opts.automated });
  }

  /* ───────────── Akses ───────────── */

  canEditProject(project: Project) {
    return this.projects.canEdit(project);
  }

  assertEditProject(project: Project) {
    this.projects.assertEdit(project);
  }

  /** Tugas di proyek yang boleh dilihat (404 bila tidak); `edit` = peran minimal editor (viewer ditolak 403). */
  async findTask(tx: Db, id: string, need: "read" | "edit" = "read") {
    const [row] = await tx
      .select({ task: T, role: projectRole(P.id) })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(and(eq(T.id, id), eq(P.companyId, currentContext().companyId)));
    if (!row || !row.role) throw new NotFoundException("Tugas tidak ditemukan");
    if (need === "edit") assertProjectEditor(row.role);
    return row.task;
  }

  async fields(tx: Db, projectId: string): Promise<(ProjectFieldDef & { sequence: number })[]> {
    return tx
      .select({
        id: CF.id,
        name: CF.name,
        fieldType: CF.fieldType,
        options: CF.options,
        sequence: CF.sequence,
      })
      .from(CF)
      .where(eq(CF.projectId, projectId))
      .orderBy(asc(CF.sequence), asc(CF.createdAt));
  }

  /* ───────────── Papan (semua view) ───────────── */

  /** Tugas proyek lengkap dengan penanggung jawab, checklist, dependensi, dan jumlah komentar/subtugas. */
  async tasks(tx: Db, where: ReturnType<typeof and>) {
    const rows = await tx
      .select({
        task: T,
        projectCode: P.code,
        projectName: P.name,
        assigneeIds: sql<
          string[]
        >`coalesce((select array_agg(a.employee_id order by a.sequence, a.employee_id) from ${TA} a where a.task_id = ${T.id}), '{}')`,
        hours: sql<string>`(select coalesce(sum(s.hours), 0) from ${TS} s where s.task_id = ${T.id} and s.state <> 'rejected')`,
        checklistTotal: sql<number>`(select count(*)::int from ${CL} c where c.task_id = ${T.id})`,
        checklistDone: sql<number>`(select count(*)::int from ${CL} c where c.task_id = ${T.id} and c.done)`,
        subtasks: sql<number>`(select count(*)::int from ${T} k where k.parent_id = ${T.id})`,
        comments: sql<number>`(select count(*)::int from ${L} l where l.res_model = 'project_task' and l.res_id = ${T.id} and l.action = 'message')`,
        done: sql<boolean>`coalesce((select s.is_done from ${ST} s where s.id = ${T.stageId}), false)`,
      })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(and(eq(P.companyId, currentContext().companyId), where))
      .orderBy(asc(T.sequence), asc(T.createdAt))
      .limit(5000);
    const ids = rows.map((r) => r.task.id);
    const deps = ids.length
      ? await tx
          .select({
            taskId: DEP.taskId,
            dependsOnId: DEP.dependsOnId,
            depDone: sql<boolean>`coalesce((select s.is_done from ${T} k join ${ST} s on s.id = k.stage_id where k.id = ${DEP.dependsOnId}), false)`,
          })
          .from(DEP)
          .where(or(inArray(DEP.taskId, ids), inArray(DEP.dependsOnId, ids)))
      : [];
    return rows.map((r) => {
      const blockedBy = deps.filter((d) => d.taskId === r.task.id);
      return {
        ...r.task,
        projectCode: r.projectCode,
        projectName: r.projectName,
        assigneeIds: r.assigneeIds ?? [],
        hours: Number(r.hours),
        checklistTotal: r.checklistTotal,
        checklistDone: r.checklistDone,
        subtasks: r.subtasks,
        comments: r.comments,
        done: !!r.done,
        blockedBy: blockedBy.map((d) => d.dependsOnId),
        blocked: blockedBy.some((d) => !d.depDone),
        blocking: deps.filter((d) => d.dependsOnId === r.task.id).map((d) => d.taskId),
      };
    });
  }

  /** Semua data untuk tab Tugas: status, tugas, field kustom, view, dan orang yang bisa ditugaskan. */
  async board(tx: Db, project: Project) {
    const ctx = currentContext();
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const tasks = await this.tasks(tx, eq(T.projectId, project.id));
    const fields = await this.fields(tx, project.id);
    const views = await tx
      .select()
      .from(V)
      .where(and(eq(V.projectId, project.id), or(isNull(V.userId), eq(V.userId, ctx.userId))))
      .orderBy(asc(V.sequence), asc(V.createdAt));
    return {
      stages,
      customStages: stages.some((s) => s.projectId === project.id),
      tasks,
      fields,
      views: views.map((v) => ({ ...v, shared: v.userId == null })),
      people: await this.people(
        tx,
        project,
        tasks.flatMap((t) => t.assigneeIds),
      ),
      canEdit: this.canEditProject(project),
      canManage: this.projects.canManage(project),
      me: (await this.projects.myEmployee(tx))?.id ?? null,
    };
  }

  /** Anggota proyek + yang sudah ditugaskan; proyek tanpa anggota → semua karyawan aktif perusahaan. */
  private async people(tx: Db, project: Project, assigned: string[]) {
    const members = await tx
      .select({ id: E.id, name: E.name, userId: E.userId })
      .from(PM)
      .innerJoin(E, eq(E.id, PM.employeeId))
      .where(eq(PM.projectId, project.id));
    const ids = new Set(members.map((m) => m.id));
    const extra = [...new Set(assigned)].filter((x) => !ids.has(x));
    const others = members.length
      ? extra.length
        ? await tx.select({ id: E.id, name: E.name, userId: E.userId }).from(E).where(inArray(E.id, extra))
        : []
      : await tx
          .select({ id: E.id, name: E.name, userId: E.userId })
          .from(E)
          .where(
            and(
              eq(E.companyId, project.companyId),
              or(
                isNull(E.resignDate),
                sql`${E.resignDate} >= current_date`,
                inArray(E.id, extra.length ? extra : [project.id]),
              ),
              // Proyek terbatas: hanya karyawan yang punya akses (pengelola tetap bisa ditugaskan lewat pencarian).
              project.restricted
                ? sql`(project_role(${project.id}::uuid, ${E.userId}, false) > 0 or ${inArray(E.id, extra.length ? extra : [project.id])})`
                : undefined,
            ),
          )
          .limit(500);
    return [
      ...members.map((m) => ({ ...m, member: true })),
      ...others.map((m) => ({ ...m, member: false })),
    ].sort((a, b) => a.name.localeCompare(b.name, "id"));
  }

  /* ───────────── Buat / ubah ───────────── */

  async create(tx: Db, input: CreateInput, opts: TaskChangeOpts = {}) {
    const ctx = currentContext();
    const project = await this.projects.find(tx, input.projectId);
    assertProjectEditor(project.accessRole);
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const stage = input.stageId
      ? stages.find((s) => s.id === input.stageId)
      : (stages.find((s) => s.category !== "done") ?? stages[0]);
    if (!stage) throw fieldError("stageId", "Status tidak ditemukan di proyek ini");
    if (input.parentId) await this.assertParent(tx, project.id, input.parentId);
    const assigneeIds = input.assigneeIds ?? (input.assigneeId ? [input.assigneeId] : []);
    await this.assertEmployees(tx, project, assigneeIds);
    const custom = await this.customValues(tx, project.id, {}, input.customValues ?? {});
    const [max] = await tx
      .select({ seq: sql<number>`coalesce(max(${T.sequence}), 0)::int` })
      .from(T)
      .where(and(eq(T.projectId, project.id), eq(T.stageId, stage.id)));
    const [row] = await tx
      .insert(T)
      .values({
        projectId: project.id,
        parentId: input.parentId ?? null,
        stageId: stage.id,
        name: input.name,
        assigneeId: assigneeIds[0] ?? null,
        priority: input.priority,
        dateStart: input.dateStart ?? null,
        dateDeadline: input.dateDeadline ?? null,
        estimateHours: input.estimateHours ?? null,
        description: input.description ?? null,
        tags: input.tags ?? [],
        customValues: custom,
        sequence: (max?.seq ?? 0) + 10,
        doneAt: stage.isDone ? new Date() : null,
        completedBy: stage.isDone ? ctx.userId || null : null,
        createdBy: ctx.userId || null,
      })
      .returning();
    await this.setAssignees(tx, row!.id, assigneeIds);
    await this.activity.log(tx, { resModel: "project_task", resId: row!.id, action: "create" });
    await this.emit(tx, { kind: "created", task: row!, addedAssignees: assigneeIds }, opts);
    return row!;
  }

  /**
   * Ubah sebagian field. Pindah ke status "selesai" ditolak selama tugas masih menunggu dependensi yang belum
   * selesai, kecuali `force` oleh pengelola proyek. Setiap perubahan dicatat di riwayat tugas.
   */
  async patch(tx: Db, id: string, input: PatchInput, opts: TaskChangeOpts = {}) {
    const ctx = currentContext();
    const current = await this.findTask(tx, id, "edit");
    const project = await this.projects.find(tx, current.projectId);
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const set: Partial<typeof T.$inferInsert> = {};
    const notes: string[] = [];
    const fmt = (v: unknown) => (v == null || v === "" ? "—" : String(v));
    let stageChange: TaskChangeEvent["stage"];
    let addedAssignees: string[] = [];

    if (input.name !== undefined && input.name !== current.name) {
      set.name = input.name;
      notes.push(`Nama: ${current.name} → ${input.name}`);
    }
    if (input.stageId !== undefined && input.stageId !== current.stageId) {
      const stage = stages.find((s) => s.id === input.stageId);
      if (!stage) throw fieldError("stageId", "Status tidak ditemukan di proyek ini");
      const was = stages.find((s) => s.id === current.stageId);
      if (stage.isDone && !was?.isDone) {
        const blockers = await this.openBlockers(tx, id);
        if (blockers.length) {
          if (!(input.force && this.projects.canManage(project)))
            throw fieldError(
              "stageId",
              `Tugas masih menunggu: ${blockers.map((b) => b.name).join(", ")}. Selesaikan dulu atau minta manajer proyek memaksa.`,
            );
          notes.push(`Diselesaikan paksa walau menunggu ${blockers.map((b) => b.name).join(", ")}`);
        }
        set.doneAt = new Date();
        set.completedBy = ctx.userId || null;
      } else if (!stage.isDone) {
        set.doneAt = null;
        set.completedBy = null;
      }
      set.stageId = stage.id;
      stageChange = { from: was ?? null, to: stage };
      notes.push(`Status: ${was?.name ?? "—"} → ${stage.name}`);
    }
    if (input.parentId !== undefined && input.parentId !== current.parentId) {
      if (input.parentId) {
        if (input.parentId === id) throw fieldError("parentId", "Tugas induk tidak boleh dirinya sendiri");
        await this.assertParent(tx, project.id, input.parentId, id);
      }
      set.parentId = input.parentId ?? null;
      notes.push("Tugas induk diubah");
    }
    if (input.priority !== undefined && input.priority !== current.priority) {
      set.priority = input.priority;
      notes.push(`Prioritas: ${PRIORITY_ID[current.priority]} → ${PRIORITY_ID[input.priority]}`);
    }
    const dateStart = input.dateStart !== undefined ? (input.dateStart ?? null) : current.dateStart;
    const dateDeadline =
      input.dateDeadline !== undefined ? (input.dateDeadline ?? null) : current.dateDeadline;
    if (dateStart && dateDeadline && dateStart > dateDeadline)
      throw fieldError("dateStart", "Tanggal mulai setelah tenggat");
    if (dateStart !== current.dateStart) {
      set.dateStart = dateStart;
      notes.push(`Mulai: ${fmt(current.dateStart)} → ${fmt(dateStart)}`);
    }
    if (dateDeadline !== current.dateDeadline) {
      set.dateDeadline = dateDeadline;
      notes.push(`Tenggat: ${fmt(current.dateDeadline)} → ${fmt(dateDeadline)}`);
    }
    if (input.estimateHours !== undefined && (input.estimateHours ?? null) !== current.estimateHours) {
      const next = input.estimateHours ?? null;
      if (next == null || current.estimateHours == null || Number(next) !== Number(current.estimateHours)) {
        set.estimateHours = next;
        notes.push(
          `Estimasi: ${fmt(current.estimateHours && Number(current.estimateHours))} → ${fmt(next && Number(next))} jam`,
        );
      }
    }
    if (input.descriptionDoc !== undefined) {
      let doc: DocNode | null = null;
      if (input.descriptionDoc !== null) {
        try {
          doc = sanitizeDoc(input.descriptionDoc);
        } catch (e) {
          if (e instanceof DocValidationError) throw fieldError("descriptionDoc", e.message);
          throw e;
        }
      }
      const text = doc ? extractText(doc, 10000) : "";
      if (JSON.stringify(doc) !== JSON.stringify(current.descriptionDoc ?? null)) {
        set.descriptionDoc = doc && text ? doc : null;
        set.description = text || null;
        if (set.description !== current.description) notes.push("Deskripsi diubah");
      }
    } else if (input.description !== undefined && (input.description ?? null) !== current.description) {
      set.description = input.description ?? null;
      set.descriptionDoc = null;
      notes.push("Deskripsi diubah");
    }
    if (input.recurrence !== undefined) {
      let rule: Task["recurrence"] = null;
      if (input.recurrence !== null) {
        const parsed = recurrenceSchema.safeParse(input.recurrence);
        if (!parsed.success)
          throw fieldError("recurrence", parsed.error.issues[0]?.message ?? "Aturan berulang tidak valid");
        rule = parsed.data;
      }
      if (JSON.stringify(rule) !== JSON.stringify(current.recurrence ?? null)) {
        set.recurrence = rule;
        notes.push(rule ? "Tugas dijadikan berulang" : "Tugas tidak lagi berulang");
      }
    }
    if (input.visibleToGuest !== undefined && input.visibleToGuest !== current.visibleToGuest) {
      set.visibleToGuest = input.visibleToGuest;
      notes.push(input.visibleToGuest ? "Ditampilkan ke tamu portal" : "Disembunyikan dari tamu portal");
    }
    if (input.tags !== undefined && input.tags.join("\u0000") !== current.tags.join("\u0000")) {
      set.tags = input.tags;
      notes.push(`Tag: ${input.tags.join(", ") || "—"}`);
    }
    if (input.customValues !== undefined) {
      const merged = await this.customValues(tx, project.id, current.customValues, input.customValues);
      if (JSON.stringify(merged) !== JSON.stringify(current.customValues)) {
        set.customValues = merged;
        notes.push("Field kustom diubah");
      }
    }
    if (input.assigneeIds !== undefined) {
      const ids = [...new Set(input.assigneeIds)];
      const before = await this.assigneeIds(tx, id);
      if (ids.join() !== before.join()) {
        // Hanya yang baru ditambahkan: penanggung jawab lama yang aksesnya dicabut tidak menghalangi perubahan.
        await this.assertEmployees(
          tx,
          project,
          ids.filter((x) => !before.includes(x)),
        );
        await this.setAssignees(tx, id, ids);
        set.assigneeId = ids[0] ?? null;
        addedAssignees = ids.filter((x) => !before.includes(x));
        const names = ids.length
          ? (await tx.select({ id: E.id, name: E.name }).from(E).where(inArray(E.id, ids)))
              .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
              .map((e) => e.name)
          : [];
        notes.push(`Penanggung jawab: ${names.join(", ") || "—"}`);
      }
    }
    if (Object.keys(set).length)
      await tx
        .update(T)
        .set({ ...set, updatedAt: sql`now()` })
        .where(eq(T.id, id));
    if (notes.length && opts.log !== false)
      await this.activity.log(tx, {
        resModel: "project_task",
        resId: id,
        action: "comment",
        message: notes.join(" · "),
      });
    const after = await this.findTask(tx, id);
    if (notes.length)
      await this.emit(
        tx,
        { kind: "updated", task: after, before: current, stage: stageChange, addedAssignees },
        opts,
      );
    return after;
  }

  async remove(tx: Db, id: string) {
    await this.findTask(tx, id, "edit");
    const [used] = await tx
      .select({ id: TS.id })
      .from(TS)
      .where(
        and(
          sql`${TS.taskId} in (with recursive sub(id) as (select ${id}::uuid union all select k.id from ${T} k join sub on k.parent_id = sub.id) select id from sub)`,
          sql`${TS.state} in ('submitted', 'approved')`,
        ),
      )
      .limit(1);
    if (used) throw new BadRequestException("Tugas sudah punya timesheet yang diajukan/disetujui");
    await tx.delete(T).where(eq(T.id, id));
  }

  /** Urutkan ulang (seret di List/Board): urutan = posisi × 10, opsional sekaligus pindah status. */
  async reorder(tx: Db, ids: string[], stageId?: string) {
    const rows = await tx
      .select({ id: T.id, projectId: T.projectId })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(and(inArray(T.id, ids), eq(P.companyId, currentContext().companyId)));
    if (rows.length !== new Set(ids).size) throw new NotFoundException("Tugas tidak ditemukan");
    if (new Set(rows.map((r) => r.projectId)).size > 1)
      throw new BadRequestException("Urutkan tugas dalam satu proyek saja");
    if (rows[0]) assertProjectEditor((await this.projects.find(tx, rows[0].projectId)).accessRole);
    if (stageId) for (const id of ids) await this.patch(tx, id, { stageId });
    for (const [i, id] of ids.entries())
      await tx
        .update(T)
        .set({ sequence: (i + 1) * 10 })
        .where(eq(T.id, id));
    return { count: ids.length };
  }

  /** Duplikat tugas: data, penanggung jawab, dan checklist (belum dicentang); tanpa subtugas & timesheet. */
  async duplicate(tx: Db, id: string) {
    const t = await this.findTask(tx, id);
    const project = await this.projects.find(tx, t.projectId);
    const stages = await this.projects.stages(tx, project.companyId, project.id);
    const stage = stages.find((s) => s.id === t.stageId && !s.isDone) ?? stages.find((s) => !s.isDone)!;
    const row = await this.create(tx, {
      projectId: t.projectId,
      parentId: t.parentId,
      stageId: stage.id,
      name: `${t.name} (salinan)`.slice(0, 300),
      assigneeIds: await this.assigneeIds(tx, id),
      priority: t.priority,
      dateStart: t.dateStart,
      dateDeadline: t.dateDeadline,
      estimateHours: t.estimateHours,
      description: t.description,
      tags: t.tags,
      customValues: t.customValues,
    });
    const items = await tx.select().from(CL).where(eq(CL.taskId, id)).orderBy(asc(CL.sequence));
    if (items.length)
      await tx.insert(CL).values(
        items.map((c) => ({
          taskId: row.id,
          name: c.name,
          assigneeId: c.assigneeId,
          sequence: c.sequence,
        })),
      );
    return row;
  }

  /** Detail tugas untuk panel samping. */
  async detail(tx: Db, id: string) {
    const task = await this.findTask(tx, id);
    const project = await this.projects.find(tx, task.projectId);
    const [row] = await this.tasks(tx, eq(T.id, id));
    const checklist = await tx
      .select({ item: CL, assigneeName: E.name })
      .from(CL)
      .leftJoin(E, eq(E.id, CL.assigneeId))
      .where(eq(CL.taskId, id))
      .orderBy(asc(CL.sequence), asc(CL.createdAt));
    const depRows = await tx
      .select({
        dep: DEP,
        other: T,
        visible: canSeeProject(T.projectId),
        done: sql<boolean>`coalesce(${ST.isDone}, false)`,
      })
      .from(DEP)
      .innerJoin(
        T,
        or(
          and(eq(DEP.taskId, id), eq(T.id, DEP.dependsOnId)),
          and(eq(DEP.dependsOnId, id), eq(T.id, DEP.taskId)),
        ),
      )
      .leftJoin(ST, eq(ST.id, T.stageId))
      .where(or(eq(DEP.taskId, id), eq(DEP.dependsOnId, id)));
    const subtasks = await this.tasks(tx, eq(T.parentId, id));
    const [parent] = task.parentId
      ? await tx.select({ id: T.id, name: T.name }).from(T).where(eq(T.id, task.parentId))
      : [];
    const dep = (d: (typeof depRows)[number]) => ({
      id: d.dep.id,
      taskId: d.other.id,
      name: d.visible ? d.other.name : HIDDEN_TASK,
      done: !!d.done,
      projectId: d.other.projectId,
    });
    return {
      ...row!,
      descriptionDoc: task.descriptionDoc ?? null,
      project: { id: project.id, code: project.code, name: project.name },
      parent: parent ?? null,
      checklist: checklist.map((c) => ({ ...c.item, assigneeName: c.assigneeName })),
      waitingOn: depRows.filter((d) => d.dep.taskId === id).map(dep),
      blocks: depRows.filter((d) => d.dep.dependsOnId === id).map(dep),
      subtaskList: subtasks,
    };
  }

  /* ───────────── Checklist ───────────── */

  async addChecklist(tx: Db, taskId: string, input: z.infer<typeof checklistItemSchema>) {
    const task = await this.findTask(tx, taskId, "edit");
    if (input.assigneeId)
      await this.assertEmployees(tx, await this.projects.find(tx, task.projectId), [input.assigneeId]);
    const [max] = await tx
      .select({ seq: sql<number>`coalesce(max(${CL.sequence}), 0)::int` })
      .from(CL)
      .where(eq(CL.taskId, taskId));
    const [row] = await tx
      .insert(CL)
      .values({
        taskId,
        name: input.name,
        done: input.done,
        doneAt: input.done ? new Date() : null,
        assigneeId: input.assigneeId ?? null,
        sequence: input.sequence ?? (max?.seq ?? 0) + 10,
      })
      .returning();
    return row!;
  }

  async updateChecklist(tx: Db, id: string, input: z.infer<typeof checklistPatchSchema>) {
    const item = await this.findChecklist(tx, id);
    if (input.assigneeId) {
      const task = await this.findTask(tx, item.taskId);
      await this.assertEmployees(tx, await this.projects.find(tx, task.projectId), [input.assigneeId]);
    }
    const [row] = await tx
      .update(CL)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.done !== undefined
          ? { done: input.done, doneAt: input.done ? (item.doneAt ?? new Date()) : null }
          : {}),
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId ?? null } : {}),
        ...(input.sequence !== undefined ? { sequence: input.sequence } : {}),
      })
      .where(eq(CL.id, id))
      .returning();
    if (input.done && !item.done) {
      const [left] = await tx
        .select({ open: sql<number>`count(*) filter (where not ${CL.done})::int` })
        .from(CL)
        .where(eq(CL.taskId, item.taskId));
      if (left && left.open === 0)
        await this.emit(tx, { kind: "checklist_completed", task: await this.findTask(tx, item.taskId) }, {});
    }
    return row!;
  }

  async removeChecklist(tx: Db, id: string) {
    await this.findChecklist(tx, id);
    await tx.delete(CL).where(eq(CL.id, id));
  }

  private async findChecklist(tx: Db, id: string) {
    const [row] = await tx.select().from(CL).where(eq(CL.id, id));
    if (!row) throw new NotFoundException("Butir checklist tidak ditemukan");
    await this.findTask(tx, row.taskId, "edit");
    return row;
  }

  /* ───────────── Dependensi ───────────── */

  /** `taskId` menunggu `dependsOnId` selesai; keduanya di perusahaan yang sama, tanpa siklus. */
  async addDependency(tx: Db, taskId: string, dependsOnId: string) {
    if (taskId === dependsOnId) throw fieldError("dependsOnId", "Tugas tidak bisa menunggu dirinya sendiri");
    await this.findTask(tx, taskId, "edit");
    await this.findTask(tx, dependsOnId).catch(() => {
      throw fieldError("dependsOnId", "Tugas yang ditunggu tidak ditemukan");
    });
    const edges = await tx
      .select({ taskId: DEP.taskId, dependsOnId: DEP.dependsOnId })
      .from(DEP)
      .innerJoin(T, eq(T.id, DEP.taskId))
      .innerJoin(P, eq(P.id, T.projectId))
      .where(eq(P.companyId, currentContext().companyId));
    if (edges.some((e) => e.taskId === taskId && e.dependsOnId === dependsOnId))
      throw fieldError("dependsOnId", "Dependensi sudah ada");
    if (hasDependencyCycle(edges, taskId, dependsOnId))
      throw fieldError("dependsOnId", "Dependensi ini membentuk lingkaran (saling menunggu)");
    const [row] = await tx.insert(DEP).values({ taskId, dependsOnId }).returning();
    const [other] = await tx.select({ name: T.name }).from(T).where(eq(T.id, dependsOnId));
    await this.activity.log(tx, {
      resModel: "project_task",
      resId: taskId,
      action: "comment",
      message: `Menunggu: ${other?.name ?? ""}`,
    });
    return row!;
  }

  async removeDependency(tx: Db, taskId: string, depId: string) {
    await this.findTask(tx, taskId, "edit");
    const [row] = await tx
      .delete(DEP)
      .where(and(eq(DEP.id, depId), or(eq(DEP.taskId, taskId), eq(DEP.dependsOnId, taskId))))
      .returning();
    if (!row) throw new NotFoundException("Dependensi tidak ditemukan");
  }

  private openBlockers(tx: Db, taskId: string) {
    return tx
      .select({
        id: T.id,
        name: sql<string>`case when ${canSeeProject(T.projectId)} then ${T.name} else ${HIDDEN_TASK} end`,
      })
      .from(DEP)
      .innerJoin(T, eq(T.id, DEP.dependsOnId))
      .leftJoin(ST, eq(ST.id, T.stageId))
      .where(and(eq(DEP.taskId, taskId), sql`coalesce(${ST.isDone}, false) = false`));
  }

  /* ───────────── Status per proyek ───────────── */

  /**
   * Simpan daftar status proyek (menyalin status bawaan bila belum punya). Tugas di status yang dihapus pindah ke status
   * pertama berkategori sama; `done_at` diselaraskan.
   */
  async saveStages(tx: Db, project: Project, input: z.infer<typeof projectStagesSchema>) {
    this.assertEditProject(project);
    const before = await this.projects.stages(tx, project.companyId, project.id);
    const own = before.filter((s) => s.projectId === project.id);
    const ownIds = new Set(own.map((s) => s.id));
    const mapping = new Map<string, string>();
    const keep: Stage[] = [];
    for (const [i, row] of input.stages.entries()) {
      const values = {
        name: row.name,
        color: row.color,
        category: row.category,
        isDone: row.category === "done",
        fold: row.fold,
        sequence: (i + 1) * 10,
      };
      if (row.id && ownIds.has(row.id)) {
        const [u] = await tx
          .update(ST)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(ST.id, row.id))
          .returning();
        keep.push(u!);
        mapping.set(row.id, row.id);
      } else {
        const [n] = await tx
          .insert(ST)
          .values({ ...values, companyId: project.companyId, projectId: project.id })
          .returning();
        keep.push(n!);
        if (row.id) mapping.set(row.id, n!.id);
      }
    }
    await this.remapTasks(tx, project, before, keep, mapping);
    const removed = own.filter((s) => !keep.some((k) => k.id === s.id)).map((s) => s.id);
    if (removed.length) await tx.delete(ST).where(inArray(ST.id, removed));
    await this.activity.log(tx, {
      resModel: "project",
      resId: project.id,
      action: "comment",
      message: `Status tugas proyek: ${keep.map((s) => s.name).join(" → ")}`,
    });
    return keep;
  }

  /** Kembali ke status bawaan perusahaan. */
  async resetStages(tx: Db, project: Project) {
    this.assertEditProject(project);
    const before = await this.projects.stages(tx, project.companyId, project.id);
    const own = before.filter((s) => s.projectId === project.id);
    if (!own.length) return before;
    const company = await this.projects.stages(tx, project.companyId);
    const byName = new Map(company.map((s) => [s.name.toLowerCase(), s.id]));
    const mapping = new Map(
      own.flatMap((s) =>
        byName.has(s.name.toLowerCase()) ? [[s.id, byName.get(s.name.toLowerCase())!]] : [],
      ),
    );
    await this.remapTasks(tx, project, before, company, mapping as Map<string, string>);
    await tx.delete(ST).where(
      inArray(
        ST.id,
        own.map((s) => s.id),
      ),
    );
    return company;
  }

  private async remapTasks(
    tx: Db,
    project: Project,
    before: Stage[],
    after: Stage[],
    mapping: Map<string, string>,
  ) {
    const target = (old: Stage | undefined) =>
      (old && mapping.get(old.id)) ??
      after.find((s) => s.category === old?.category)?.id ??
      after.find((s) => s.isDone === !!old?.isDone)?.id ??
      after[0]!.id;
    const afterIds = new Set(after.map((s) => s.id));
    const tasks = await tx
      .select({ id: T.id, stageId: T.stageId })
      .from(T)
      .where(eq(T.projectId, project.id));
    const moves = new Map<string, string[]>();
    for (const t of tasks) {
      if (t.stageId && afterIds.has(t.stageId)) continue;
      const to = target(before.find((s) => s.id === t.stageId));
      moves.set(to, [...(moves.get(to) ?? []), t.id]);
    }
    for (const [stageId, ids] of moves) await tx.update(T).set({ stageId }).where(inArray(T.id, ids));
    // done_at selaras kategori status baru (status yang diubah kategorinya juga).
    await tx.execute(sql`
      update ${T} t set
        done_at = case when s.is_done then coalesce(t.done_at, now()) else null end,
        completed_by = case when s.is_done then t.completed_by else null end
      from ${ST} s
      where s.id = t.stage_id and t.project_id = ${project.id}
        and (s.is_done) <> (t.done_at is not null)`);
  }

  /* ───────────── Field kustom ───────────── */

  async createField(tx: Db, project: Project, input: z.infer<typeof projectFieldSchema>) {
    this.assertEditProject(project);
    const [row] = await tx
      .insert(CF)
      .values({ projectId: project.id, ...input })
      .returning();
    return row!;
  }

  async updateField(tx: Db, id: string, input: z.infer<typeof projectFieldSchema>) {
    const field = await this.findField(tx, id);
    if (field.fieldType !== input.fieldType)
      throw fieldError("fieldType", "Jenis field tidak bisa diubah; buat field baru");
    const [row] = await tx
      .update(CF)
      .set({ ...input, updatedAt: sql`now()` })
      .where(eq(CF.id, id))
      .returning();
    // Nilai pilihan yang dihapus dibersihkan dari tugas.
    if (input.fieldType === "select" || input.fieldType === "multi_select") {
      const ids = new Set(input.options.map((o) => o.id));
      const tasks = await tx
        .select({ id: T.id, customValues: T.customValues })
        .from(T)
        .where(and(eq(T.projectId, field.projectId), sql`${T.customValues} ? ${id}`));
      for (const t of tasks) {
        const v = t.customValues[id];
        const next = Array.isArray(v) ? v.filter((x) => ids.has(String(x))) : ids.has(String(v)) ? v : null;
        if (JSON.stringify(next) === JSON.stringify(v)) continue;
        const values = { ...t.customValues };
        if (next == null || (Array.isArray(next) && !next.length)) delete values[id];
        else values[id] = next;
        await tx.update(T).set({ customValues: values }).where(eq(T.id, t.id));
      }
    }
    return row!;
  }

  async removeField(tx: Db, id: string) {
    const field = await this.findField(tx, id);
    await tx.delete(CF).where(eq(CF.id, id));
    await tx
      .update(T)
      .set({ customValues: sql`${T.customValues} - ${id}::text` })
      .where(eq(T.projectId, field.projectId));
  }

  private async findField(tx: Db, id: string) {
    const [row] = await tx.select().from(CF).where(eq(CF.id, id));
    if (!row) throw new NotFoundException("Field tidak ditemukan");
    this.assertEditProject(await this.projects.find(tx, row.projectId));
    return row;
  }

  /* ───────────── View tersimpan ───────────── */

  async createView(tx: Db, project: Project, input: z.infer<typeof projectViewSchema>) {
    const ctx = currentContext();
    if (input.shared && !this.canEditProject(project))
      throw new ForbiddenException("Hanya pengelola proyek yang bisa membagikan view");
    const [row] = await tx
      .insert(V)
      .values({
        projectId: project.id,
        userId: input.shared ? null : ctx.userId,
        name: input.name,
        kind: input.kind,
        config: input.config,
        sequence: input.sequence,
        createdBy: ctx.userId,
      })
      .returning();
    return { ...row!, shared: row!.userId == null };
  }

  async updateView(tx: Db, id: string, input: z.infer<typeof projectViewPatchSchema>) {
    const view = await this.findView(tx, id);
    const project = await this.projects.find(tx, view.projectId!);
    const shared = input.shared ?? view.userId == null;
    if (shared && !this.canEditProject(project))
      throw new ForbiddenException("Hanya pengelola proyek yang bisa mengubah view bersama");
    const [row] = await tx
      .update(V)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.config !== undefined ? { config: input.config } : {}),
        ...(input.sequence !== undefined ? { sequence: input.sequence } : {}),
        userId: shared ? null : (view.userId ?? currentContext().userId),
        updatedAt: sql`now()`,
      })
      .where(eq(V.id, id))
      .returning();
    return { ...row!, shared: row!.userId == null };
  }

  async removeView(tx: Db, id: string) {
    const view = await this.findView(tx, id);
    if (view.userId == null && !this.canEditProject(await this.projects.find(tx, view.projectId!)))
      throw new ForbiddenException("Hanya pengelola proyek yang bisa menghapus view bersama");
    await tx.delete(V).where(eq(V.id, id));
  }

  /** View milik saya atau dibagikan, di proyek perusahaan aktif (butuh hak baca proyek). */
  private async findView(tx: Db, id: string) {
    if (!allowedFor(currentContext().permissions, "project.read", { path: "/projects", method: "GET" }))
      throw new ForbiddenException("Butuh permission project.read");
    const [row] = await tx
      .select({ view: V })
      .from(V)
      .innerJoin(P, eq(P.id, V.projectId))
      .where(
        and(
          eq(V.id, id),
          eq(P.companyId, currentContext().companyId),
          or(isNull(V.userId), eq(V.userId, currentContext().userId)),
        ),
      );
    if (!row) throw new NotFoundException("View tidak ditemukan");
    return row.view;
  }

  /* ───────────── Pembantu ───────────── */

  async assigneeIds(tx: Db, taskId: string) {
    const rows = await tx
      .select({ id: TA.employeeId })
      .from(TA)
      .where(eq(TA.taskId, taskId))
      .orderBy(asc(TA.sequence), asc(TA.employeeId));
    return rows.map((r) => r.id);
  }

  private async setAssignees(tx: Db, taskId: string, ids: string[]) {
    await tx.delete(TA).where(eq(TA.taskId, taskId));
    if (ids.length)
      await tx
        .insert(TA)
        .values(ids.map((employeeId, i) => ({ taskId, employeeId, sequence: (i + 1) * 10 })));
  }

  private async assertEmployees(tx: Db, project: Project, ids: string[]) {
    if (!ids.length) return;
    const found = await tx
      .select({ id: E.id, name: E.name, userId: E.userId })
      .from(E)
      .where(and(inArray(E.id, ids), eq(E.companyId, project.companyId)));
    if (found.length !== new Set(ids).size)
      throw fieldError("assigneeIds", "Karyawan tidak ditemukan di perusahaan ini");
    if (!project.restricted) return;
    // Proyek terbatas: penanggung jawab harus bisa membuka tugasnya (karyawan tanpa akun dilewati).
    const users = found.flatMap((e) => (e.userId ? [e.userId] : []));
    const ok = await projectReaders(tx, project.id, project.companyId, users);
    const blocked = found.filter((e) => e.userId && !ok.has(e.userId));
    if (blocked.length)
      throw fieldError(
        "assigneeIds",
        `Belum punya akses ke proyek ini: ${blocked.map((e) => e.name).join(", ")}`,
      );
  }

  /** Induk harus di proyek yang sama dan bukan turunan tugas ini (mencegah lingkaran induk). */
  private async assertParent(tx: Db, projectId: string, parentId: string, selfId?: string) {
    const [parent] = await tx
      .select({ id: T.id })
      .from(T)
      .where(and(eq(T.id, parentId), eq(T.projectId, projectId)));
    if (!parent) throw fieldError("parentId", "Tugas induk bukan milik proyek ini");
    if (!selfId) return;
    const [loop] = await tx.execute<{ id: string }>(sql`
      with recursive sub(id) as (select ${selfId}::uuid union all select k.id from ${T} k join sub on k.parent_id = sub.id)
      select id from sub where id = ${parentId}::uuid`);
    if (loop) throw fieldError("parentId", "Tugas induk tidak boleh subtugasnya sendiri");
  }

  private async customValues(
    tx: Db,
    projectId: string,
    current: Record<string, unknown>,
    patch: Record<string, unknown>,
  ) {
    if (!Object.keys(patch).length) return current;
    const { values, errors } = validateCustomValues(await this.fields(tx, projectId), patch);
    const firstKey = Object.keys(errors)[0];
    if (firstKey) throw fieldError(`customValues.${firstKey}`, errors[firstKey]!);
    const merged = { ...current };
    for (const [k, v] of Object.entries(values)) {
      if (v == null) delete merged[k];
      else merged[k] = v;
    }
    return merged;
  }
}
