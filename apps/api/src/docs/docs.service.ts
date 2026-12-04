import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, schema, sql, type Db } from "@erp/db";
import {
  DOC_TEMPLATES,
  DocValidationError,
  EMPTY_DOC,
  extractMentions,
  extractText,
  hasPermission,
  sanitizeDoc,
  sniffMime,
  type DocNode,
  type docPageCreateSchema,
  type docPageMoveSchema,
  type docPagePatchSchema,
} from "@erp/shared";
import type { z } from "zod";
import { fieldError } from "../accounting/context.js";
import { ActivityService, registerActivityGuard } from "../activity/activity.service.js";
import { companyReaders } from "../activity/readers.js";
import { currentContext } from "../common/request-context.js";
import { DmsStorage } from "../dms/dms.service.js";
import { NotificationService } from "../notifications/notification.service.js";
import { ProjectService, type Project } from "../project/project.service.js";

const DP = schema.docPages;
const DV = schema.docPageVersions;
const DF = schema.docPageFavorites;
const FL = schema.docPageFiles;

export type DocPage = typeof DP.$inferSelect;

/** Simpan versi otomatis paling sering tiap 10 menit penyuntingan; maksimal 50 versi per halaman. */
const AUTO_VERSION_MS = 10 * 60 * 1000;
const MAX_VERSIONS = 50;
export const DOC_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const READ = "project.read";

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Docs/Wiki: pohon halaman per perusahaan/proyek, isi Tiptap, versi, favorit, gambar, mention. */
@Injectable()
export class DocsService implements OnModuleInit {
  constructor(
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ActivityService) private readonly activity: ActivityService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(DmsStorage) private readonly storage: DmsStorage,
  ) {}

  onModuleInit() {
    registerActivityGuard("doc_page", (tx, id) => this.find(tx, id));
  }

  /* ───────────── Akses ───────────── */

  /** Halaman di perusahaan aktif (termasuk yang diarsipkan); halaman proyek mengikuti akses proyek. */
  async find(tx: Db, id: string) {
    const [page] = await tx
      .select()
      .from(DP)
      .where(and(eq(DP.id, id), eq(DP.companyId, currentContext().companyId)));
    if (!page) throw new NotFoundException("Halaman tidak ditemukan");
    const project = page.projectId ? await this.projects.find(tx, page.projectId) : null;
    return { page, project };
  }

  /** Pengelola halaman: pembuatnya, manajer proyek (halaman proyek), atau pemegang project.manage. */
  canManage(page: DocPage, project: Project | null) {
    const ctx = currentContext();
    if (page.createdBy === ctx.userId) return true;
    if (project) return this.projects.canManage(project);
    return hasPermission(ctx.permissions, "project.manage");
  }

  canEdit(page: DocPage, project: Project | null) {
    return !page.archivedAt && (!page.locked || this.canManage(page, project));
  }

  private assertEdit(page: DocPage, project: Project | null) {
    if (page.archivedAt) throw new BadRequestException("Halaman ada di arsip; pulihkan dulu");
    if (!this.canEdit(page, project))
      throw new ForbiddenException("Halaman dikunci; hanya pembuat atau pengelola yang bisa mengubah");
  }

  private assertManage(page: DocPage, project: Project | null) {
    if (!this.canManage(page, project))
      throw new ForbiddenException("Hanya pembuat halaman atau pengelola yang bisa melakukan ini");
  }

  /* ───────────── Pohon & halaman ───────────── */

  /** Pohon halaman (ringkas) untuk perusahaan (`projectId` kosong) atau satu proyek. */
  async tree(tx: Db, opts: { projectId?: string | null; archived?: boolean }) {
    const ctx = currentContext();
    if (opts.projectId) await this.projects.find(tx, opts.projectId);
    const rows = await tx
      .select({
        id: DP.id,
        parentId: DP.parentId,
        title: DP.title,
        icon: DP.icon,
        sequence: DP.sequence,
        isTemplate: DP.isTemplate,
        locked: DP.locked,
        updatedAt: DP.updatedAt,
        archivedAt: DP.archivedAt,
        favorite: sql<boolean>`exists (select 1 from doc_page_favorites f where f.page_id = ${DP.id} and f.user_id = ${ctx.userId})`,
      })
      .from(DP)
      .where(
        and(
          eq(DP.companyId, ctx.companyId),
          opts.projectId ? eq(DP.projectId, opts.projectId) : isNull(DP.projectId),
          opts.archived ? isNotNull(DP.archivedAt) : isNull(DP.archivedAt),
        ),
      )
      .orderBy(asc(DP.sequence), asc(DP.createdAt));
    return rows;
  }

  /** Favorit & terakhir diubah milik pengguna (lintas proyek) untuk beranda Docs. */
  async home(tx: Db) {
    const ctx = currentContext();
    const cols = {
      id: DP.id,
      title: DP.title,
      icon: DP.icon,
      projectId: DP.projectId,
      projectName: schema.projects.name,
      updatedAt: DP.updatedAt,
    };
    const base = and(eq(DP.companyId, ctx.companyId), isNull(DP.archivedAt));
    const favorites = await tx
      .select(cols)
      .from(DF)
      .innerJoin(DP, eq(DP.id, DF.pageId))
      .leftJoin(schema.projects, eq(schema.projects.id, DP.projectId))
      .where(and(base, eq(DF.userId, ctx.userId)))
      .orderBy(asc(DP.title));
    const recent = await tx
      .select(cols)
      .from(DP)
      .leftJoin(schema.projects, eq(schema.projects.id, DP.projectId))
      .where(and(base, eq(DP.isTemplate, false)))
      .orderBy(desc(DP.updatedAt))
      .limit(12);
    return { favorites, recent };
  }

  async get(tx: Db, id: string) {
    const ctx = currentContext();
    const { page, project } = await this.find(tx, id);
    const crumbs: { id: string; title: string; icon: string | null }[] = [];
    let parentId = page.parentId;
    for (let i = 0; parentId && i < 30; i++) {
      const [p] = await tx
        .select({ id: DP.id, title: DP.title, icon: DP.icon, parentId: DP.parentId })
        .from(DP)
        .where(eq(DP.id, parentId));
      if (!p) break;
      crumbs.unshift({ id: p.id, title: p.title, icon: p.icon });
      parentId = p.parentId;
    }
    const children = await tx
      .select({ id: DP.id, title: DP.title, icon: DP.icon })
      .from(DP)
      .where(and(eq(DP.parentId, id), isNull(DP.archivedAt)))
      .orderBy(asc(DP.sequence), asc(DP.createdAt));
    const [fav] = await tx
      .select({ id: DF.id })
      .from(DF)
      .where(and(eq(DF.pageId, id), eq(DF.userId, ctx.userId)));
    const people = await this.userNames(tx, [page.createdBy, page.updatedBy]);
    return {
      ...page,
      crumbs,
      children,
      favorite: !!fav,
      project: project ? { id: project.id, code: project.code, name: project.name } : null,
      createdByName: page.createdBy ? (people.get(page.createdBy) ?? null) : null,
      updatedByName: page.updatedBy ? (people.get(page.updatedBy) ?? null) : null,
      canEdit: this.canEdit(page, project),
      canManage: this.canManage(page, project),
    };
  }

  async create(tx: Db, input: z.infer<typeof docPageCreateSchema>) {
    const ctx = currentContext();
    let projectId = input.projectId ?? null;
    let parentId = input.parentId ?? null;
    if (parentId) {
      const { page: parent, project } = await this.find(tx, parentId);
      if (parent.archivedAt) throw fieldError("parentId", "Halaman induk ada di arsip");
      if (input.projectId !== undefined && (input.projectId ?? null) !== parent.projectId)
        throw fieldError("parentId", "Halaman induk ada di ruang lain");
      projectId = parent.projectId;
      parentId = parent.id;
      void project;
    } else if (projectId) await this.projects.find(tx, projectId);

    let title = input.title;
    let icon = input.icon ?? null;
    let content: DocNode = EMPTY_DOC;
    if (input.fromPageId) {
      const { page: src } = await this.find(tx, input.fromPageId);
      content = src.content as DocNode;
      title ||= src.isTemplate ? src.title : `${src.title} (salinan)`;
      icon ??= src.icon;
    } else if (input.template) {
      const t = DOC_TEMPLATES.find((x) => x.key === input.template);
      if (!t) throw fieldError("template", "Template tidak ditemukan");
      content = t.doc();
      title ||= t.label[0];
      icon ??= t.icon;
    }
    const [{ next } = { next: 10 }] = await tx
      .select({ next: sql<number>`coalesce(max(${DP.sequence}), 0) + 10` })
      .from(DP)
      .where(this.siblings(ctx.companyId, projectId, parentId));
    const [row] = await tx
      .insert(DP)
      .values({
        companyId: ctx.companyId,
        projectId,
        parentId,
        title,
        icon,
        content,
        contentText: extractText(content),
        sequence: Number(next),
        isTemplate: input.isTemplate ?? false,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning();
    await this.activity.log(tx, {
      resModel: "doc_page",
      resId: row!.id,
      action: "create",
      message: `Halaman dibuat${title ? `: ${title}` : ""}`,
    });
    return row!;
  }

  private siblings(companyId: string, projectId: string | null, parentId: string | null) {
    return and(
      eq(DP.companyId, companyId),
      projectId ? eq(DP.projectId, projectId) : isNull(DP.projectId),
      parentId ? eq(DP.parentId, parentId) : isNull(DP.parentId),
    );
  }

  /**
   * Simpan perubahan (otomatis dari editor). `baseUpdatedAt` berbeda dengan versi server → 409 beserta halaman
   * terbaru agar klien bisa memilih. Versi lama disimpan otomatis tiap 10 menit penyuntingan.
   */
  async patch(tx: Db, id: string, input: z.infer<typeof docPagePatchSchema>) {
    const ctx = currentContext();
    const { page, project } = await this.find(tx, id);
    const meta = input.locked !== undefined || input.isTemplate !== undefined;
    if (meta) {
      if (page.archivedAt) throw new BadRequestException("Halaman ada di arsip; pulihkan dulu");
      this.assertManage(page, project);
    }
    const editsBody = input.content !== undefined || input.title !== undefined || input.icon !== undefined;
    if (editsBody) this.assertEdit(page, project);
    if (
      editsBody &&
      input.baseUpdatedAt &&
      new Date(input.baseUpdatedAt).getTime() !== page.updatedAt.getTime()
    ) {
      const [who] = page.updatedBy ? [(await this.userNames(tx, [page.updatedBy])).get(page.updatedBy)] : [];
      throw new ConflictException({
        message: "Halaman sudah diubah orang lain",
        page: {
          id: page.id,
          title: page.title,
          icon: page.icon,
          content: page.content,
          updatedAt: page.updatedAt,
          updatedByName: who ?? null,
        },
      });
    }

    const set: Partial<typeof DP.$inferInsert> = {};
    let content: DocNode | null = null;
    if (input.content !== undefined) {
      try {
        content = sanitizeDoc(input.content);
      } catch (e) {
        if (e instanceof DocValidationError) throw fieldError("content", e.message);
        throw e;
      }
      set.content = content;
      set.contentText = extractText(content);
    }
    if (input.title !== undefined) set.title = input.title;
    if (input.icon !== undefined) set.icon = input.icon;
    if (input.locked !== undefined) set.locked = input.locked;
    if (input.isTemplate !== undefined) set.isTemplate = input.isTemplate;
    if (!Object.keys(set).length) return this.summary(page);

    const bodyChanged =
      (content && JSON.stringify(content) !== JSON.stringify(page.content)) ||
      (input.title !== undefined && input.title !== page.title);
    if (bodyChanged) await this.autoVersion(tx, page);

    if (content) {
      const mentioned = extractMentions(content).user;
      const readers = mentioned.length
        ? await companyReaders(tx, ctx.companyId, READ, { ids: mentioned })
        : [];
      const valid = readers.map((r) => r.id);
      const fresh = valid.filter((u) => !page.mentionIds.includes(u) && u !== ctx.userId);
      set.mentionIds = valid;
      if (fresh.length) {
        const me = (await this.userNames(tx, [ctx.userId])).get(ctx.userId) ?? "Seseorang";
        const name = (input.title ?? page.title) || "Tanpa judul";
        await this.notifications.notify(tx, fresh, {
          kind: "mention",
          title: `${me} menyebut Anda di halaman ${name}`,
          body: extractText(content, 300),
          link: `/docs/${page.id}`,
        });
      }
    }
    if (bodyChanged || input.icon !== undefined) {
      set.updatedBy = ctx.userId;
      set.updatedAt = new Date();
    }
    const [row] = await tx.update(DP).set(set).where(eq(DP.id, id)).returning();
    if (meta)
      await this.activity.log(tx, {
        resModel: "doc_page",
        resId: id,
        action: "update",
        message: [
          input.locked !== undefined && input.locked !== page.locked
            ? input.locked
              ? "Halaman dikunci"
              : "Kunci halaman dibuka"
            : null,
          input.isTemplate !== undefined && input.isTemplate !== page.isTemplate
            ? input.isTemplate
              ? "Dijadikan template"
              : "Bukan template lagi"
            : null,
        ]
          .filter(Boolean)
          .join("; "),
      });
    return this.summary(row!);
  }

  private summary(p: DocPage) {
    return {
      id: p.id,
      title: p.title,
      icon: p.icon,
      locked: p.locked,
      isTemplate: p.isTemplate,
      updatedAt: p.updatedAt,
    };
  }

  /** Simpan keadaan sebelum perubahan sebagai versi bila versi terakhir lebih tua dari 10 menit. */
  private async autoVersion(tx: Db, page: DocPage) {
    const [last] = await tx
      .select({ createdAt: DV.createdAt })
      .from(DV)
      .where(eq(DV.pageId, page.id))
      .orderBy(desc(DV.createdAt))
      .limit(1);
    if (last && Date.now() - last.createdAt.getTime() < AUTO_VERSION_MS) return;
    if (!page.contentText && !page.title) return;
    await this.snapshot(tx, page, false);
  }

  private async snapshot(tx: Db, page: DocPage, manual: boolean) {
    const [v] = await tx
      .insert(DV)
      .values({
        pageId: page.id,
        title: page.title,
        content: page.content,
        manual,
        createdBy: page.updatedBy ?? currentContext().userId,
      })
      .returning();
    await tx.execute(sql`
      delete from doc_page_versions where page_id = ${page.id} and id not in (
        select id from doc_page_versions where page_id = ${page.id} order by created_at desc limit ${MAX_VERSIONS})`);
    return v!;
  }

  /** Pindah halaman ke induk lain (atau akar) & posisi di antara saudara. */
  async move(tx: Db, id: string, input: z.infer<typeof docPageMoveSchema>) {
    const { page, project } = await this.find(tx, id);
    this.assertEdit(page, project);
    if (input.parentId) {
      if (input.parentId === id) throw fieldError("parentId", "Halaman tidak bisa jadi induk dirinya");
      const { page: parent } = await this.find(tx, input.parentId);
      if (parent.projectId !== page.projectId)
        throw fieldError("parentId", "Halaman induk ada di ruang lain");
      if (parent.archivedAt) throw fieldError("parentId", "Halaman induk ada di arsip");
      const [cycle] = await tx.execute<{ hit: boolean }>(sql`
        with recursive up as (
          select id, parent_id from doc_pages where id = ${input.parentId}
          union all
          select d.id, d.parent_id from doc_pages d join up on d.id = up.parent_id
        ) select exists (select 1 from up where id = ${id}) as hit`);
      if (cycle?.hit) throw fieldError("parentId", "Halaman tidak bisa dipindah ke dalam sub-halamannya");
    }
    const sibs = await tx
      .select({ id: DP.id })
      .from(DP)
      .where(
        and(
          this.siblings(page.companyId, page.projectId, input.parentId),
          isNull(DP.archivedAt),
          sql`${DP.id} <> ${id}`,
        ),
      )
      .orderBy(asc(DP.sequence), asc(DP.createdAt));
    const order = sibs.map((s) => s.id);
    order.splice(Math.min(input.index, order.length), 0, id);
    for (const [i, sid] of order.entries())
      await tx
        .update(DP)
        .set(sid === id ? { sequence: (i + 1) * 10, parentId: input.parentId } : { sequence: (i + 1) * 10 })
        .where(eq(DP.id, sid));
    return { ok: true };
  }

  private async subtree(tx: Db, id: string) {
    const rows = await tx.execute<{ id: string }>(sql`
      with recursive down as (
        select id from doc_pages where id = ${id}
        union all
        select d.id from doc_pages d join down on d.parent_id = down.id
      ) select id from down`);
    return [...rows].map((r) => r.id);
  }

  /** Arsipkan halaman beserta sub-halamannya. */
  async archive(tx: Db, id: string) {
    const { page, project } = await this.find(tx, id);
    this.assertEdit(page, project);
    const ids = await this.subtree(tx, id);
    await tx
      .update(DP)
      .set({ archivedAt: new Date() })
      .where(and(inArray(DP.id, ids), isNull(DP.archivedAt)));
    await this.activity.log(tx, { resModel: "doc_page", resId: id, action: "update", message: "Diarsipkan" });
    return { ok: true, count: ids.length };
  }

  /** Pulihkan dari arsip (beserta sub-halaman); bila induknya masih diarsipkan, pindah ke akar. */
  async restore(tx: Db, id: string) {
    const { page } = await this.find(tx, id);
    if (!page.archivedAt) return { ok: true };
    const ids = await this.subtree(tx, id);
    await tx.update(DP).set({ archivedAt: null }).where(inArray(DP.id, ids));
    if (page.parentId) {
      const [parent] = await tx.select({ a: DP.archivedAt }).from(DP).where(eq(DP.id, page.parentId));
      if (!parent || parent.a) await tx.update(DP).set({ parentId: null }).where(eq(DP.id, id));
    }
    await this.activity.log(tx, { resModel: "doc_page", resId: id, action: "update", message: "Dipulihkan" });
    return { ok: true };
  }

  /** Hapus permanen halaman yang sudah diarsipkan (beserta sub-halaman, versi, & gambar). Kunci objek → hapus setelah commit. */
  async purge(tx: Db, id: string) {
    const { page, project } = await this.find(tx, id);
    if (!page.archivedAt) throw new BadRequestException("Arsipkan halaman dulu sebelum menghapus permanen");
    this.assertManage(page, project);
    const ids = await this.subtree(tx, id);
    const files = await tx.select({ blobId: FL.blobId }).from(FL).where(inArray(FL.pageId, ids));
    await tx.delete(DP).where(eq(DP.id, id));
    const keys = await this.storage.collect(tx, [...new Set(files.map((f) => f.blobId))]);
    return { ok: true, keys };
  }

  async duplicate(tx: Db, id: string) {
    const { page } = await this.find(tx, id);
    return this.create(tx, {
      title: `${page.title || "Tanpa judul"} (salinan)`,
      parentId: page.parentId,
      projectId: page.projectId,
      fromPageId: page.id,
      icon: page.icon,
    });
  }

  /* ───────────── Versi ───────────── */

  async versions(tx: Db, id: string) {
    await this.find(tx, id);
    const rows = await tx
      .select({
        id: DV.id,
        title: DV.title,
        manual: DV.manual,
        createdAt: DV.createdAt,
        createdBy: DV.createdBy,
        createdByName: schema.users.name,
      })
      .from(DV)
      .leftJoin(schema.users, eq(schema.users.id, DV.createdBy))
      .where(eq(DV.pageId, id))
      .orderBy(desc(DV.createdAt));
    return rows;
  }

  private async findVersion(tx: Db, vid: string) {
    const [v] = await tx.select().from(DV).where(eq(DV.id, vid));
    if (!v) throw new NotFoundException("Versi tidak ditemukan");
    const found = await this.find(tx, v.pageId);
    return { version: v, ...found };
  }

  async version(tx: Db, vid: string) {
    const { version } = await this.findVersion(tx, vid);
    return version;
  }

  /** Simpan versi manual dari isi saat ini. */
  async saveVersion(tx: Db, id: string) {
    const { page, project } = await this.find(tx, id);
    this.assertEdit(page, project);
    const v = await this.snapshot(tx, page, true);
    return { id: v.id, createdAt: v.createdAt };
  }

  /** Pulihkan isi dari versi lama; isi saat ini disimpan dulu sebagai versi. */
  async restoreVersion(tx: Db, vid: string) {
    const { version, page, project } = await this.findVersion(tx, vid);
    this.assertEdit(page, project);
    await this.snapshot(tx, page, false);
    const [row] = await tx
      .update(DP)
      .set({
        title: version.title,
        content: version.content,
        contentText: extractText(version.content as DocNode),
        updatedBy: currentContext().userId,
        updatedAt: new Date(),
      })
      .where(eq(DP.id, page.id))
      .returning();
    await this.activity.log(tx, {
      resModel: "doc_page",
      resId: page.id,
      action: "update",
      message: `Dipulihkan ke versi ${version.createdAt.toISOString().slice(0, 16).replace("T", " ")}`,
    });
    return this.summary(row!);
  }

  /* ───────────── Favorit ───────────── */

  async favorite(tx: Db, id: string, on: boolean) {
    await this.find(tx, id);
    const userId = currentContext().userId;
    if (on) await tx.insert(DF).values({ pageId: id, userId }).onConflictDoNothing();
    else await tx.delete(DF).where(and(eq(DF.pageId, id), eq(DF.userId, userId)));
    return { favorite: on };
  }

  /* ───────────── Cari, template, mention ───────────── */

  async search(tx: Db, q: string) {
    const ctx = currentContext();
    const term = q.trim();
    if (!term) return [];
    const rows = await tx
      .select({
        id: DP.id,
        title: DP.title,
        icon: DP.icon,
        projectId: DP.projectId,
        projectName: schema.projects.name,
        text: DP.contentText,
        updatedAt: DP.updatedAt,
      })
      .from(DP)
      .leftJoin(schema.projects, eq(schema.projects.id, DP.projectId))
      .where(
        and(
          eq(DP.companyId, ctx.companyId),
          isNull(DP.archivedAt),
          or(ilike(DP.title, like(term)), ilike(DP.contentText, like(term))),
        ),
      )
      .orderBy(sql`(${DP.title} ilike ${like(term)}) desc`, desc(DP.updatedAt))
      .limit(30);
    const lower = term.toLowerCase();
    return rows.map(({ text, ...r }) => {
      const at = text.toLowerCase().indexOf(lower);
      const snippet =
        at < 0 ? text.slice(0, 140) : `${at > 60 ? "…" : ""}${text.slice(Math.max(0, at - 60), at + 80)}`;
      return { ...r, snippet: snippet.replace(/\s+/g, " ").trim() };
    });
  }

  async templates(tx: Db) {
    const pages = await tx
      .select({ id: DP.id, title: DP.title, icon: DP.icon, projectId: DP.projectId })
      .from(DP)
      .where(
        and(eq(DP.companyId, currentContext().companyId), eq(DP.isTemplate, true), isNull(DP.archivedAt)),
      )
      .orderBy(asc(DP.title));
    return {
      builtin: DOC_TEMPLATES.map((t) => ({ key: t.key, label: t.label, icon: t.icon })),
      pages,
    };
  }

  /** Saran @mention: pengguna yang boleh membaca Docs, tugas proyek, dan halaman. */
  async mentionSearch(tx: Db, q: string) {
    const ctx = currentContext();
    const term = q.trim();
    const users = await companyReaders(tx, ctx.companyId, READ, { q: term || undefined, limit: 8 });
    const T = schema.projectTasks;
    const P = schema.projects;
    const tasks = await tx
      .select({ id: T.id, name: T.name, projectName: P.name })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .where(and(eq(P.companyId, ctx.companyId), term ? ilike(T.name, like(term)) : undefined))
      .orderBy(desc(T.createdAt))
      .limit(6);
    const pages = await tx
      .select({ id: DP.id, title: DP.title, icon: DP.icon })
      .from(DP)
      .where(
        and(
          eq(DP.companyId, ctx.companyId),
          isNull(DP.archivedAt),
          term ? ilike(DP.title, like(term)) : undefined,
        ),
      )
      .orderBy(desc(DP.updatedAt))
      .limit(6);
    return {
      users: users.map((u) => ({ id: u.id, label: u.name, hint: u.department ?? u.email })),
      tasks: tasks.map((t) => ({ id: t.id, label: t.name, hint: t.projectName })),
      pages: pages.map((p) => ({ id: p.id, label: p.title || "Tanpa judul", hint: p.icon })),
    };
  }

  /* ───────────── Gambar ───────────── */

  async upload(tx: Db, pageId: string, data: Buffer, fileName: string) {
    const { page, project } = await this.find(tx, pageId);
    this.assertEdit(page, project);
    const name = (fileName || "gambar").trim().slice(0, 255);
    if (!data.length) throw new BadRequestException("File kosong");
    const mime = sniffMime(data, name);
    if (!mime || !IMAGE_MIMES.has(mime))
      throw new BadRequestException("Hanya gambar PNG, JPEG, GIF, atau WebP yang bisa ditempel");
    const blob = await this.storage.put(tx, data, mime);
    const [row] = await tx
      .insert(FL)
      .values({ pageId, blobId: blob.id, fileName: name, createdBy: currentContext().userId })
      .returning({ id: FL.id });
    return { id: row!.id, fileName: name, size: blob.size, mime };
  }

  /** Isi gambar; hak akses mengikuti halaman tempat gambar diunggah. */
  async file(tx: Db, fileId: string) {
    const [f] = await tx.select().from(FL).where(eq(FL.id, fileId));
    if (!f) throw new NotFoundException("File tidak ditemukan");
    await this.find(tx, f.pageId);
    const blob = await this.storage.get(tx, f.blobId);
    return { fileName: f.fileName, mime: blob.mime, data: blob.data };
  }

  private async userNames(tx: Db, ids: (string | null)[]) {
    const list = [...new Set(ids.filter((i): i is string => !!i))];
    const out = new Map<string, string>();
    if (!list.length) return out;
    const rows = await tx
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .where(inArray(schema.users.id, list));
    for (const r of rows) out.set(r.id, r.name);
    return out;
  }
}
