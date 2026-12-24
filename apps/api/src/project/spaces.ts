import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, notInArray, schema, sql, type Db } from "@erp/db";
import {
  ACCESS_LEVEL,
  type guestCommentSchema,
  type projectAccessSchema,
  type projectFolderSchema,
  type projectGuestSchema,
  type projectLocationSchema,
  type projectSpaceSchema,
  type ProjectRole,
  type spaceMembersSchema,
} from "@erp/shared";
import type { z } from "zod";
import { fieldError } from "../accounting/context.js";
import { ActivityService } from "../activity/activity.service.js";
import { companyReaders } from "../activity/readers.js";
import { currentContext } from "../common/request-context.js";
import { NotificationService } from "../notifications/notification.service.js";
import { canSeeProject, projectReaders, spaceRole } from "./project-access.js";
import { ProjectProductivityService } from "./productivity.js";
import { ProjectService } from "./project.service.js";
import { TaskService } from "./task.service.js";

const P = schema.projects;
const T = schema.projectTasks;
const ST = schema.projectStages;
const SP = schema.projectSpaces;
const SM = schema.projectSpaceMembers;
const FO = schema.projectFolders;
const AC = schema.projectAccess;
const G = schema.projectGuests;
const FV = schema.projectFavorites;
const U = schema.users;
const L = schema.activityLogs;
const PU = schema.portalUsers;
const PT = schema.partners;

/** Siapa yang memanggil dari portal (diisi PortalGuard). */
export interface GuestPrincipal {
  partnerId: string;
  name: string;
}

/** Pesan di percakapan pelanggan (tamu ↔ tim); komentar internal lain tidak pernah ikut. */
const guestThread = sql`(${L.changes} ? 'guest' or ${L.changes} ? 'guestReply')`;

/** Ruang kerja, folder, letak & favorit proyek, akses per orang, tamu portal, dan percakapan pelanggan. */
@Injectable()
export class ProjectSpaceService {
  constructor(
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(TaskService) private readonly tasks: TaskService,
    @Inject(ProjectProductivityService) private readonly productivity: ProjectProductivityService,
    @Inject(ActivityService) private readonly activity: ActivityService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  /* ───────────── Ruang & folder ───────────── */

  /**
   * Pohon navigasi: ruang yang terlihat, foldernya, dan proyek terbuka yang boleh dilihat. Proyek di ruang yang tidak
   * terlihat (dibagikan per proyek) dikirim tanpa `spaceId`, jadi nama ruang privat tidak bocor.
   */
  async tree(tx: Db) {
    const ctx = currentContext();
    await this.projects.defaultSpace(tx);
    const spaces = await tx
      .select({
        id: SP.id,
        name: SP.name,
        icon: SP.icon,
        color: SP.color,
        privacy: SP.privacy,
        isDefault: SP.isDefault,
        sequence: SP.sequence,
        role: spaceRole(SP.id),
      })
      .from(SP)
      .where(and(eq(SP.companyId, ctx.companyId), sql`${spaceRole(SP.id)} > 0`))
      .orderBy(desc(SP.isDefault), asc(SP.sequence), asc(SP.name));
    const visible = new Set(spaces.map((s) => s.id));
    const folders = visible.size
      ? await tx
          .select({ id: FO.id, spaceId: FO.spaceId, name: FO.name, sequence: FO.sequence })
          .from(FO)
          .where(inArray(FO.spaceId, [...visible]))
          .orderBy(asc(FO.sequence), asc(FO.name))
      : [];
    const projects = await tx
      .select({
        id: P.id,
        code: P.code,
        name: P.name,
        state: P.state,
        privacy: P.privacy,
        spaceId: P.spaceId,
        folderId: P.folderId,
        favorite: sql<boolean>`exists (select 1 from ${FV} f where f.project_id = projects.id and f.user_id = ${ctx.userId || null}::uuid)`,
      })
      .from(P)
      .where(
        and(
          eq(P.companyId, ctx.companyId),
          eq(P.isTemplate, false),
          notInArray(P.state, ["done", "cancel"]),
          canSeeProject(P.id),
        ),
      )
      .orderBy(asc(P.name))
      .limit(1000);
    return {
      spaces,
      folders,
      projects: projects.map((p) =>
        p.spaceId && visible.has(p.spaceId) ? p : { ...p, spaceId: null, folderId: null },
      ),
    };
  }

  /** Detail ruang: anggota, folder, dan ringkasan tugas. */
  async space(tx: Db, id: string) {
    const space = await this.projects.findSpace(tx, id);
    const members = await tx
      .select({ userId: SM.userId, role: SM.role, name: U.name, email: U.email })
      .from(SM)
      .innerJoin(U, eq(U.id, SM.userId))
      .where(eq(SM.spaceId, id))
      .orderBy(asc(U.name));
    const folders = await tx
      .select({ id: FO.id, name: FO.name, sequence: FO.sequence })
      .from(FO)
      .where(eq(FO.spaceId, id))
      .orderBy(asc(FO.sequence), asc(FO.name));
    return {
      ...space,
      members,
      folders,
      canEdit: space.accessRole >= ACCESS_LEVEL.editor,
      canManage: space.accessRole >= ACCESS_LEVEL.owner,
      summary: (await this.summaries(tx, id))[0] ?? {
        spaceId: id,
        projects: 0,
        open: 0,
        overdue: 0,
        doneWeek: 0,
      },
    };
  }

  /** Ringkasan tugas per ruang (hanya proyek yang boleh dilihat): terbuka, terlambat, selesai minggu ini. */
  async summaries(tx: Db, spaceId?: string) {
    const rows = await tx.execute<{
      space_id: string;
      projects: number;
      open: number;
      overdue: number;
      done_week: number;
    }>(sql`
      select p.space_id, count(distinct p.id)::int as projects,
        count(k.id) filter (where not coalesce(s.is_done, false))::int as open,
        count(k.id) filter (where not coalesce(s.is_done, false) and k.date_deadline < current_date)::int as overdue,
        count(k.id) filter (where coalesce(s.is_done, false) and k.done_at >= date_trunc('week', now()))::int as done_week
      from projects p
      left join project_tasks k on k.project_id = p.id
      left join project_stages s on s.id = k.stage_id
      where p.company_id = ${currentContext().companyId} and not p.is_template and p.state not in ('done', 'cancel')
        and ${canSeeProject(sql`p.id`)} and ${spaceId ? sql`p.space_id = ${spaceId}::uuid` : sql`p.space_id is not null`}
      group by p.space_id`);
    return [...rows].map((r) => ({
      spaceId: r.space_id,
      projects: r.projects,
      open: r.open,
      overdue: r.overdue,
      doneWeek: r.done_week,
    }));
  }

  private async uniqueName(tx: Db, name: string, exceptId?: string) {
    const [dup] = await tx
      .select({ id: SP.id })
      .from(SP)
      .where(
        and(
          eq(SP.companyId, currentContext().companyId),
          sql`lower(${SP.name}) = lower(${name})`,
          // Nama yang bentrok dengan ruang privat orang lain tidak diberitahukan.
          sql`${spaceRole(SP.id)} > 0`,
          exceptId ? sql`${SP.id} <> ${exceptId}` : undefined,
        ),
      );
    if (dup) throw fieldError("name", "Nama ruang sudah dipakai");
  }

  async createSpace(tx: Db, input: z.infer<typeof projectSpaceSchema>) {
    const ctx = currentContext();
    await this.uniqueName(tx, input.name);
    const [max] = await tx
      .select({ seq: sql<number>`coalesce(max(${SP.sequence}), 0)::int` })
      .from(SP)
      .where(eq(SP.companyId, ctx.companyId));
    const [row] = await tx
      .insert(SP)
      .values({
        companyId: ctx.companyId,
        name: input.name,
        icon: input.icon || null,
        color: input.color,
        privacy: input.privacy,
        sequence: input.sequence ?? (max?.seq ?? 0) + 10,
        createdBy: ctx.userId,
      })
      .returning();
    await tx.insert(SM).values({ spaceId: row!.id, userId: ctx.userId, role: "owner" });
    return this.space(tx, row!.id);
  }

  async updateSpace(tx: Db, id: string, input: z.infer<typeof projectSpaceSchema>) {
    const space = await this.projects.findSpace(tx, id, ACCESS_LEVEL.owner);
    if (space.isDefault && input.privacy === "private")
      throw fieldError("privacy", "Ruang bawaan selalu terbuka untuk perusahaan");
    await this.uniqueName(tx, input.name, id);
    await tx
      .update(SP)
      .set({
        name: input.name,
        icon: input.icon || null,
        color: input.color,
        privacy: input.privacy,
        ...(input.sequence !== undefined ? { sequence: input.sequence } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(SP.id, id));
    return this.space(tx, id);
  }

  async removeSpace(tx: Db, id: string) {
    const space = await this.projects.findSpace(tx, id, ACCESS_LEVEL.owner);
    if (space.isDefault) throw new BadRequestException("Ruang bawaan tidak bisa dihapus");
    const [project] = await tx.select({ id: P.id }).from(P).where(eq(P.spaceId, id)).limit(1);
    const [page] = await tx
      .select({ id: schema.docPages.id })
      .from(schema.docPages)
      .where(eq(schema.docPages.spaceId, id))
      .limit(1);
    if (project || page)
      throw new BadRequestException("Ruang masih berisi proyek atau halaman; pindahkan atau hapus dulu");
    await tx.delete(SP).where(eq(SP.id, id));
  }

  /** Orang yang bisa diberi akses: pengguna perusahaan ini yang punya hak baca proyek. */
  async people(tx: Db, q?: string) {
    const rows = await companyReaders(tx, currentContext().companyId, "project.read", {
      q: q?.trim().slice(0, 60) || undefined,
      limit: 30,
    });
    return rows.map((r) => ({ id: r.id, name: r.name, email: r.email, department: r.department }));
  }

  private async assertUsers(tx: Db, field: string, userIds: string[]) {
    if (!userIds.length) return;
    const ok = await companyReaders(tx, currentContext().companyId, "project.read", { ids: userIds });
    if (ok.length !== new Set(userIds).size)
      throw fieldError(field, "Pengguna tidak ditemukan atau tidak punya hak baca proyek");
  }

  async saveMembers(tx: Db, id: string, input: z.infer<typeof spaceMembersSchema>) {
    const space = await this.projects.findSpace(tx, id, ACCESS_LEVEL.owner);
    const before = await tx.select().from(SM).where(eq(SM.spaceId, id));
    const known = new Set(before.map((m) => m.userId));
    const added = input.members.map((m) => m.userId).filter((u) => !known.has(u));
    await this.assertUsers(tx, "members", added);
    await tx.delete(SM).where(eq(SM.spaceId, id));
    if (input.members.length)
      await tx.insert(SM).values(input.members.map((m) => ({ spaceId: id, userId: m.userId, role: m.role })));
    // Pemilik tidak boleh mengunci dirinya sendiri (pengelola proyek tetap punya akses tanpa baris anggota).
    await this.projects.findSpace(tx, id, ACCESS_LEVEL.owner).catch(() => {
      throw fieldError("members", "Anda harus tetap menjadi pemilik ruang ini");
    });
    await this.notifications.notify(tx, added, {
      kind: "project_access",
      title: `Anda ditambahkan ke ruang ${space.name}`.slice(0, 200),
      link: `/projects/spaces/${id}`,
    });
    return this.space(tx, id);
  }

  async createFolder(tx: Db, spaceId: string, input: z.infer<typeof projectFolderSchema>) {
    await this.projects.findSpace(tx, spaceId, ACCESS_LEVEL.editor);
    await this.uniqueFolder(tx, spaceId, input.name);
    const [max] = await tx
      .select({ seq: sql<number>`coalesce(max(${FO.sequence}), 0)::int` })
      .from(FO)
      .where(eq(FO.spaceId, spaceId));
    const [row] = await tx
      .insert(FO)
      .values({ spaceId, name: input.name, sequence: input.sequence ?? (max?.seq ?? 0) + 10 })
      .returning();
    return row!;
  }

  private async uniqueFolder(tx: Db, spaceId: string, name: string, exceptId?: string) {
    const [dup] = await tx
      .select({ id: FO.id })
      .from(FO)
      .where(
        and(
          eq(FO.spaceId, spaceId),
          sql`lower(${FO.name}) = lower(${name})`,
          exceptId ? sql`${FO.id} <> ${exceptId}` : undefined,
        ),
      );
    if (dup) throw fieldError("name", "Nama folder sudah dipakai di ruang ini");
  }

  private async findFolder(tx: Db, id: string) {
    const [row] = await tx.select().from(FO).where(eq(FO.id, id));
    if (!row) throw new NotFoundException("Folder tidak ditemukan");
    await this.projects.findSpace(tx, row.spaceId, ACCESS_LEVEL.editor);
    return row;
  }

  async updateFolder(tx: Db, id: string, input: z.infer<typeof projectFolderSchema>) {
    const folder = await this.findFolder(tx, id);
    await this.uniqueFolder(tx, folder.spaceId, input.name, id);
    const [row] = await tx
      .update(FO)
      .set({
        name: input.name,
        ...(input.sequence !== undefined ? { sequence: input.sequence } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(FO.id, id))
      .returning();
    return row!;
  }

  /** Hapus folder; proyeknya tetap ada, langsung di bawah ruang. */
  async removeFolder(tx: Db, id: string) {
    await this.findFolder(tx, id);
    await tx.delete(FO).where(eq(FO.id, id));
  }

  /* ───────────── Letak, favorit, akses proyek ───────────── */

  private async managed(tx: Db, projectId: string) {
    const project = await this.projects.find(tx, projectId);
    if (!this.projects.canManage(project))
      throw new ForbiddenException("Hanya pengelola proyek yang bisa mengatur akses & letak proyek");
    return project;
  }

  async moveProject(tx: Db, projectId: string, input: z.infer<typeof projectLocationSchema>) {
    const project = await this.projects.find(tx, projectId);
    // Pindah folder di ruang yang sama cukup hak ubah; pindah ruang mengubah siapa yang bisa melihat.
    if (project.spaceId === input.spaceId) this.projects.assertEdit(project);
    else await this.managed(tx, projectId);
    const place = await this.projects.place(tx, input);
    await tx
      .update(P)
      .set({ ...place, updatedAt: sql`now()` })
      .where(eq(P.id, projectId));
    if (project.spaceId !== place.spaceId) {
      await this.projects.keepAccess(tx, projectId);
      const [space] = await tx.select({ name: SP.name }).from(SP).where(eq(SP.id, place.spaceId));
      await this.activity.log(tx, {
        resModel: "project",
        resId: projectId,
        action: "comment",
        message: `Dipindah ke ruang ${space?.name ?? ""}`,
      });
    }
    return place;
  }

  async setFavorite(tx: Db, projectId: string, on: boolean) {
    await this.projects.find(tx, projectId);
    const userId = currentContext().userId;
    if (on) await tx.insert(FV).values({ projectId, userId }).onConflictDoNothing();
    else await tx.delete(FV).where(and(eq(FV.projectId, projectId), eq(FV.userId, userId)));
    return { favorite: on };
  }

  async access(tx: Db, projectId: string) {
    const project = await this.projects.find(tx, projectId);
    const users = await tx
      .select({ userId: AC.userId, role: AC.role, name: U.name, email: U.email })
      .from(AC)
      .innerJoin(U, eq(U.id, AC.userId))
      .where(eq(AC.projectId, projectId))
      .orderBy(asc(U.name));
    const guests = await tx
      .select({
        id: G.id,
        partnerId: G.partnerId,
        name: PT.name,
        email: sql<string | null>`coalesce(${PU.email}, ${PT.email})`,
        canComment: G.canComment,
        portal: sql<"active" | "invited" | "none">`case when ${PU.id} is null or not ${PU.active} then 'none'
          when ${PU.passwordHash} is null then 'invited' else 'active' end`,
      })
      .from(G)
      .innerJoin(PT, eq(PT.id, G.partnerId))
      .leftJoin(PU, eq(PU.partnerId, G.partnerId))
      .where(eq(G.projectId, projectId))
      .orderBy(asc(PT.name));
    const [shared] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(T)
      .where(and(eq(T.projectId, projectId), eq(T.visibleToGuest, true)));
    return {
      privacy: project.privacy,
      restricted: project.restricted,
      canManage: this.projects.canManage(project),
      users,
      guests,
      sharedTasks: shared?.n ?? 0,
    };
  }

  async saveAccess(tx: Db, projectId: string, input: z.infer<typeof projectAccessSchema>) {
    const project = await this.managed(tx, projectId);
    const before = await tx.select().from(AC).where(eq(AC.projectId, projectId));
    const known = new Map<string, ProjectRole>(before.map((m) => [m.userId, m.role]));
    const added = input.users.map((m) => m.userId).filter((u) => !known.has(u));
    await this.assertUsers(tx, "users", added);
    await tx.delete(AC).where(eq(AC.projectId, projectId));
    if (input.users.length)
      await tx.insert(AC).values(input.users.map((m) => ({ projectId, userId: m.userId, role: m.role })));
    if (input.privacy !== project.privacy)
      await tx
        .update(P)
        .set({ privacy: input.privacy, updatedAt: sql`now()` })
        .where(eq(P.id, projectId));
    await this.projects.keepAccess(tx, projectId);
    await this.activity.log(tx, {
      resModel: "project",
      resId: projectId,
      action: "comment",
      message:
        input.privacy !== project.privacy
          ? input.privacy === "private"
            ? "Proyek dijadikan privat"
            : "Proyek mengikuti akses ruang"
          : `Akses proyek diperbarui (${input.users.length} orang)`,
    });
    await this.notifications.notify(tx, added, {
      kind: "project_access",
      title: `Anda diberi akses ke proyek ${project.code} ${project.name}`.slice(0, 200),
      link: `/projects/${projectId}`,
    });
    return this.access(tx, projectId);
  }

  /** Tambah/ubah tamu: kontak pelanggan perusahaan ini (akun portalnya diundang dari data kontak). */
  async saveGuest(tx: Db, projectId: string, input: z.infer<typeof projectGuestSchema>) {
    const project = await this.managed(tx, projectId);
    const [partner] = await tx.select().from(PT).where(eq(PT.id, input.partnerId));
    if (!partner || (partner.companyId && partner.companyId !== project.companyId))
      throw fieldError("partnerId", "Kontak tidak ditemukan");
    if (!partner.isCustomer) throw fieldError("partnerId", "Tamu proyek harus kontak pelanggan");
    await tx
      .insert(G)
      .values({ projectId, ...input, createdBy: currentContext().userId })
      .onConflictDoUpdate({ target: [G.projectId, G.partnerId], set: { canComment: input.canComment } });
    await this.activity.log(tx, {
      resModel: "project",
      resId: projectId,
      action: "comment",
      message: `Tamu portal: ${partner.name} (${input.canComment ? "lihat & komentar" : "lihat saja"})`,
    });
    return this.access(tx, projectId);
  }

  async removeGuest(tx: Db, projectId: string, partnerId: string) {
    await this.managed(tx, projectId);
    const rows = await tx
      .delete(G)
      .where(and(eq(G.projectId, projectId), eq(G.partnerId, partnerId)))
      .returning({ id: G.id });
    if (!rows.length) throw new NotFoundException("Tamu tidak ditemukan");
    await this.activity.log(tx, {
      resModel: "project",
      resId: projectId,
      action: "comment",
      message: "Tamu portal dihapus",
    });
  }

  /* ───────────── Percakapan pelanggan ───────────── */

  private async thread(tx: Db, taskId: string) {
    const rows = await tx
      .select({
        id: L.id,
        message: L.message,
        createdAt: L.createdAt,
        guest: sql<string | null>`${L.changes}->'guest'->>'name'`,
        userName: U.name,
      })
      .from(L)
      .leftJoin(U, eq(U.id, L.userId))
      .where(and(eq(L.resModel, "project_task"), eq(L.resId, taskId), eq(L.action, "message"), guestThread))
      .orderBy(asc(L.createdAt))
      .limit(500);
    return rows.map((r) => ({
      id: r.id,
      message: r.message,
      createdAt: r.createdAt,
      author: r.guest ?? r.userName ?? "Tim",
      fromGuest: r.guest != null,
    }));
  }

  /** Percakapan pelanggan di satu tugas (sisi tim). */
  async conversation(tx: Db, taskId: string) {
    const task = await this.tasks.findTask(tx, taskId);
    const project = await this.projects.find(tx, task.projectId);
    const [g] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(G)
      .where(eq(G.projectId, project.id));
    return {
      visible: task.visibleToGuest,
      guests: g?.n ?? 0,
      canReply: task.visibleToGuest && this.projects.canEdit(project),
      messages: await this.thread(tx, taskId),
    };
  }

  /** Balasan tim yang terlihat pelanggan di portal. */
  async reply(tx: Db, taskId: string, input: z.infer<typeof guestCommentSchema>) {
    const task = await this.tasks.findTask(tx, taskId);
    this.projects.assertEdit(await this.projects.find(tx, task.projectId));
    if (!task.visibleToGuest) throw new BadRequestException("Tugas ini tidak ditampilkan ke tamu portal");
    const ctx = currentContext();
    await tx.insert(L).values({
      resModel: "project_task",
      resId: taskId,
      action: "message",
      userId: ctx.userId,
      message: input.message,
      changes: { guestReply: true },
    });
    await this.productivity.watch(tx, taskId, [ctx.userId]);
    return this.conversation(tx, taskId);
  }

  /* ───────────── Portal pelanggan ───────────── */

  /** Proyek yang dibagikan ke kontak ini; hanya hitungan dari tugas yang ditandai untuk tamu. */
  async guestProjects(tx: Db, guest: GuestPrincipal, projectId?: string) {
    return tx
      .select({
        id: P.id,
        code: P.code,
        name: P.name,
        state: P.state,
        dateStart: P.dateStart,
        dateEnd: P.dateEnd,
        companyName: schema.companies.name,
        canComment: G.canComment,
        tasks: sql<number>`(select count(*)::int from ${T} k where k.project_id = ${P.id} and k.visible_to_guest)`,
        tasksDone: sql<number>`(select count(*)::int from ${T} k join ${ST} s on s.id = k.stage_id
          where k.project_id = ${P.id} and k.visible_to_guest and s.is_done)`,
      })
      .from(G)
      .innerJoin(P, eq(P.id, G.projectId))
      .innerJoin(schema.companies, eq(schema.companies.id, P.companyId))
      .where(
        and(
          eq(G.partnerId, guest.partnerId),
          eq(P.isTemplate, false),
          inArray(P.state, ["active", "on_hold", "done"]),
          projectId ? eq(P.id, projectId) : undefined,
        ),
      )
      .orderBy(asc(P.state), desc(P.createdAt));
  }

  private async guestProject(tx: Db, guest: GuestPrincipal, projectId: string) {
    const [project] = await this.guestProjects(tx, guest, projectId);
    if (!project) throw new NotFoundException("Proyek tidak ditemukan");
    return project;
  }

  async guestProjectDetail(tx: Db, guest: GuestPrincipal, projectId: string) {
    const project = await this.guestProject(tx, guest, projectId);
    const tasks = await tx
      .select({
        id: T.id,
        name: T.name,
        stage: ST.name,
        stageColor: ST.color,
        done: sql<boolean>`coalesce(${ST.isDone}, false)`,
        dateStart: T.dateStart,
        dateDeadline: T.dateDeadline,
        comments: sql<number>`(select count(*)::int from ${L} where ${L.resModel} = 'project_task' and ${L.resId} = ${T.id}
          and ${L.action} = 'message' and ${guestThread})`,
      })
      .from(T)
      .leftJoin(ST, eq(ST.id, T.stageId))
      .where(and(eq(T.projectId, projectId), eq(T.visibleToGuest, true)))
      .orderBy(sql`${T.dateDeadline} nulls last`, asc(T.sequence));
    // Nilai rupiah milestone tidak ditampilkan; penagihan terlihat dari faktur.
    const MS = schema.projectMilestones;
    const milestones = await tx
      .select({ id: MS.id, name: MS.name, dateDeadline: MS.dateDeadline, reachedAt: MS.reachedAt })
      .from(MS)
      .where(eq(MS.projectId, projectId))
      .orderBy(asc(MS.sequence), asc(MS.createdAt));
    return { ...project, items: tasks, milestones };
  }

  private async guestTask(tx: Db, guest: GuestPrincipal, taskId: string) {
    const [task] = await tx
      .select({ task: T, stage: ST.name, stageColor: ST.color, done: ST.isDone })
      .from(T)
      .leftJoin(ST, eq(ST.id, T.stageId))
      .where(and(eq(T.id, taskId), eq(T.visibleToGuest, true)));
    if (!task) throw new NotFoundException("Tugas tidak ditemukan");
    const [project] = await this.guestProjects(tx, guest, task.task.projectId);
    if (!project) throw new NotFoundException("Tugas tidak ditemukan");
    return { ...task, project };
  }

  async guestTaskDetail(tx: Db, guest: GuestPrincipal, taskId: string) {
    const { task, stage, stageColor, done, project } = await this.guestTask(tx, guest, taskId);
    return {
      id: task.id,
      name: task.name,
      description: task.description,
      stage,
      stageColor,
      done: !!done,
      dateStart: task.dateStart,
      dateDeadline: task.dateDeadline,
      project: { id: project.id, code: project.code, name: project.name },
      canComment: project.canComment && project.state !== "done",
      messages: await this.thread(tx, taskId),
    };
  }

  /** Komentar tamu: tercatat di riwayat tugas (tanpa pengguna internal) & memberi tahu pengikut serta manajer proyek. */
  async guestComment(
    tx: Db,
    guest: GuestPrincipal,
    taskId: string,
    input: z.infer<typeof guestCommentSchema>,
  ) {
    const { task, project } = await this.guestTask(tx, guest, taskId);
    if (!project.canComment || project.state === "done")
      throw new ForbiddenException("Akses Anda di proyek ini hanya melihat");
    await tx.insert(L).values({
      resModel: "project_task",
      resId: taskId,
      action: "message",
      userId: null,
      message: input.message,
      changes: { guest: { name: guest.name, partnerId: guest.partnerId } },
    });
    const [p] = await tx
      .select({ managerId: P.managerId, companyId: P.companyId })
      .from(P)
      .where(eq(P.id, project.id));
    const manager = p!.managerId ? await projectReaders(tx, project.id, p!.companyId, [p!.managerId]) : [];
    await this.notifications.notify(tx, [...(await this.productivity.watcherIds(tx, taskId)), ...manager], {
      kind: "comment",
      title: `${guest.name} (pelanggan) berkomentar di ${task.name}`.slice(0, 200),
      body: input.message.slice(0, 300),
      link: `/projects/tasks/${taskId}`,
      companyId: p!.companyId,
    });
    return this.guestTaskDetail(tx, guest, taskId);
  }
}
