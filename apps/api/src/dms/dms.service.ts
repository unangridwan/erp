import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, schema, sql, type Db } from "@erp/db";
import {
  folderAccess,
  hasPermission,
  RECORD_MODELS,
  safeFileName,
  sniffMime,
  type DmsAccessRule,
  type dmsDocumentSchema,
  type dmsFolderAccessSchema,
  type dmsFolderSchema,
} from "@erp/shared";
import { createHash } from "node:crypto";
import type { z } from "zod";
import { fieldError } from "../accounting/context.js";
import { ActivityService, registerActivityGuard } from "../activity/activity.service.js";
import { currentContext } from "../common/request-context.js";
import { canSeeLinkedRecord } from "../project/project-access.js";
import { SequenceService } from "../sequences/sequence.service.js";
import { blobKey, type ObjectStore } from "./object-store.js";

const F = schema.dmsFolders;
const A = schema.dmsFolderAccess;
const D = schema.dmsDocuments;
const V = schema.dmsVersions;
const B = schema.dmsBlobs;

/** Batas ukuran satu file (MB), dari env `DMS_MAX_MB` (bawaan 25). */
export const dmsMaxBytes = () => Math.max(1, Number(process.env.DMS_MAX_MB ?? 25)) * 1024 * 1024;

type Level = "none" | "read" | "write";
export type DmsDocument = typeof D.$inferSelect;

/** Token injeksi penyimpanan objek (null = isi file di Postgres). */
export const OBJECT_STORE = Symbol("DMS_OBJECT_STORE");
/** Awalan kunci objek di bucket (mis. `dms/`). */
export const OBJECT_PREFIX = Symbol("DMS_OBJECT_PREFIX");

/**
 * Penyimpanan isi file, dedupe per sha256 dalam satu tenant. Driver `db` menyimpan `bytea` di `dms_blobs`; driver
 * `s3` menyimpan isi di bucket dan barisnya hanya memuat `storage_key`. Blob lama tetap terbaca setelah driver
 * diganti (mode campuran) sampai dipindah dengan `pnpm storage:migrate`.
 */
@Injectable()
export class DmsStorage {
  private readonly logger = new Logger("DmsStorage");

  constructor(
    @Optional() @Inject(OBJECT_STORE) readonly objects: ObjectStore | null = null,
    @Optional() @Inject(OBJECT_PREFIX) readonly prefix: string = "dms/",
  ) {}

  async put(tx: Db, data: Buffer, mime: string) {
    const sha256 = createHash("sha256").update(data).digest("hex");
    const [found] = await tx
      .select({ id: B.id, size: B.size, mime: B.mime })
      .from(B)
      .where(eq(B.sha256, sha256));
    if (found) return { id: found.id, sha256, size: found.size, mime: found.mime };
    // Kunci deterministik: bila transaksi batal, objek yang sudah terunggah dipakai ulang oleh unggahan isi sama.
    const storageKey = this.objects ? blobKey(this.prefix, currentContext().tenantId, sha256) : null;
    if (storageKey) await this.objects!.put(storageKey, data, mime);
    const [row] = await tx
      .insert(B)
      .values({
        sha256,
        size: data.length,
        mime,
        data: storageKey ? null : data,
        storageKey,
        createdBy: currentContext().userId,
      })
      .returning({ id: B.id });
    return { id: row!.id, sha256, size: data.length, mime };
  }

  /** Metadata + isi blob (dari Postgres atau penyimpanan objek). */
  async get(tx: Db, id: string) {
    const [row] = await tx.select().from(B).where(eq(B.id, id));
    if (!row) throw new NotFoundException("File tidak ditemukan");
    return { ...row, data: await this.content(row) };
  }

  /** Isi blob dari baris `dms_blobs` (dipakai juga oleh unduhan tautan berbagi). */
  async content(row: { data: Buffer | null; storageKey: string | null }): Promise<Buffer> {
    if (row.data) return row.data;
    if (!row.storageKey) throw new NotFoundException("File tidak ditemukan");
    if (!this.objects)
      throw new ServiceUnavailableException(
        "File tersimpan di penyimpanan objek, tetapi STORAGE_DRIVER bukan s3",
      );
    return this.objects.get(row.storageKey);
  }

  /**
   * Hapus blob yang tidak lagi dipakai versi mana pun. Mengembalikan kunci objek yang harus dihapus dari bucket
   * **setelah** transaksi commit (lihat `deleteObjects`), agar rollback tidak menghilangkan file.
   */
  async collect(tx: Db, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await tx.execute<{ storage_key: string | null }>(sql`
      delete from dms_blobs b where b.id in (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )}) and not exists (select 1 from dms_versions v where v.blob_id = b.id)
        and not exists (select 1 from doc_page_files f where f.blob_id = b.id)
      returning b.storage_key`);
    return [...rows].map((r) => r.storage_key).filter((k): k is string => !!k);
  }

  /** Hapus objek bucket setelah commit; kegagalan hanya dicatat (objek yatim tidak merusak data). */
  async deleteObjects(keys: string[]) {
    if (!keys.length || !this.objects) return;
    await this.objects.delete(keys).catch((e: Error) => {
      this.logger.warn(`Gagal menghapus ${keys.length} objek DMS: ${e.message}`);
    });
  }
}

/** Manajemen dokumen: folder & hak akses, dokumen, versi, tempat sampah, tautan ke dokumen bisnis. */
@Injectable()
export class DmsService {
  constructor(
    @Inject(DmsStorage) readonly storage: DmsStorage,
    @Inject(SequenceService) private readonly sequences: SequenceService,
    @Inject(ActivityService) private readonly activity: ActivityService,
  ) {
    // Riwayat & komentar dokumen mengikuti hak akses foldernya.
    registerActivityGuard("dms_document", (tx, id) => this.find(tx, id, "read", { trash: true }));
  }

  // ---- Hak akses ----

  /** Konteks hak akses pengguna aktif (peran & departemen) + semua folder & aturan perusahaan. */
  async accessContext(tx: Db) {
    const ctx = currentContext();
    const [folders, rules, roles, emp] = await Promise.all([
      tx.select().from(F).where(eq(F.companyId, ctx.companyId)).orderBy(asc(F.sequence), asc(F.name)),
      tx
        .select({
          folderId: A.folderId,
          userId: A.userId,
          roleId: A.roleId,
          departmentId: A.departmentId,
          level: A.level,
        })
        .from(A)
        .innerJoin(F, eq(F.id, A.folderId))
        .where(eq(F.companyId, ctx.companyId)),
      tx
        .select({ roleId: schema.userRoles.roleId })
        .from(schema.userRoles)
        .where(
          and(
            eq(schema.userRoles.userId, ctx.userId),
            or(isNull(schema.userRoles.companyId), eq(schema.userRoles.companyId, ctx.companyId)),
          ),
        ),
      tx
        .select({ departmentId: schema.employees.departmentId })
        .from(schema.employees)
        .where(
          and(
            eq(schema.employees.userId, ctx.userId),
            eq(schema.employees.companyId, ctx.companyId),
            eq(schema.employees.active, true),
          ),
        )
        .limit(1),
    ]);
    const who = {
      userId: ctx.userId,
      roleIds: roles.map((r) => r.roleId),
      departmentId: emp[0]?.departmentId ?? null,
      manage: hasPermission(ctx.permissions, "dms.manage"),
      write: hasPermission(ctx.permissions, "dms.write") || hasPermission(ctx.permissions, "dms.manage"),
    };
    const level = (folderId: string): Level => folderAccess(folders, rules as DmsAccessRule[], folderId, who);
    return { folders, rules, who, level };
  }

  private async folderLevel(tx: Db, folderId: string, need: "read" | "write") {
    const acc = await this.accessContext(tx);
    const folder = acc.folders.find((f) => f.id === folderId);
    // Folder tanpa hak baca diperlakukan seperti tidak ada (tidak membocorkan keberadaannya).
    if (!folder || acc.level(folderId) === "none") throw new NotFoundException("Folder tidak ditemukan");
    if (need === "write" && acc.level(folderId) !== "write")
      throw new ForbiddenException("Anda tidak punya hak ubah di folder ini");
    return { folder, acc };
  }

  // ---- Folder ----

  async folders(tx: Db) {
    const acc = await this.accessContext(tx);
    const counts = new Map(
      (
        await tx
          .select({ folderId: D.folderId, n: sql<number>`count(*)::int` })
          .from(D)
          .where(and(eq(D.companyId, currentContext().companyId), isNull(D.deletedAt)))
          .groupBy(D.folderId)
      ).map((r) => [r.folderId, r.n]),
    );
    return acc.folders
      .filter((f) => acc.level(f.id) !== "none")
      .map((f) => ({
        id: f.id,
        parentId: f.parentId,
        name: f.name,
        description: f.description,
        access: f.access,
        sequence: f.sequence,
        level: acc.level(f.id),
        documents: counts.get(f.id) ?? 0,
      }));
  }

  async createFolder(tx: Db, input: z.infer<typeof dmsFolderSchema>) {
    const ctx = currentContext();
    if (input.parentId) await this.folderLevel(tx, input.parentId, "write");
    else if (!hasPermission(ctx.permissions, "dms.manage") && !hasPermission(ctx.permissions, "dms.write"))
      throw new ForbiddenException("Butuh hak tulis dokumen");
    await this.assertUniqueName(tx, input.name, input.parentId ?? null);
    const [row] = await tx
      .insert(F)
      .values({
        companyId: ctx.companyId,
        parentId: input.parentId ?? null,
        name: input.name,
        description: input.description,
        sequence: input.sequence,
        createdBy: ctx.userId,
      })
      .returning();
    return row!;
  }

  async updateFolder(tx: Db, id: string, input: z.infer<typeof dmsFolderSchema>) {
    const { acc } = await this.folderLevel(tx, id, "write");
    if (input.parentId) {
      await this.folderLevel(tx, input.parentId, "write");
      // Tidak boleh dipindah ke dalam dirinya sendiri / turunannya.
      for (
        let p: string | null = input.parentId;
        p;
        p = acc.folders.find((f) => f.id === p)?.parentId ?? null
      )
        if (p === id) throw fieldError("parentId", "Folder tidak bisa dipindah ke dalam dirinya sendiri");
    }
    await this.assertUniqueName(tx, input.name, input.parentId ?? null, id);
    const [row] = await tx
      .update(F)
      .set({
        name: input.name,
        parentId: input.parentId ?? null,
        description: input.description,
        sequence: input.sequence,
        updatedAt: sql`now()`,
      })
      .where(eq(F.id, id))
      .returning();
    return row!;
  }

  private async assertUniqueName(tx: Db, name: string, parentId: string | null, except?: string) {
    const [dup] = await tx
      .select({ id: F.id })
      .from(F)
      .where(
        and(
          eq(F.companyId, currentContext().companyId),
          parentId ? eq(F.parentId, parentId) : isNull(F.parentId),
          sql`lower(${F.name}) = lower(${name})`,
          except ? sql`${F.id} <> ${except}` : undefined,
        ),
      );
    if (dup) throw fieldError("name", "Nama folder sudah dipakai di lokasi ini");
  }

  async deleteFolder(tx: Db, id: string) {
    await this.folderLevel(tx, id, "write");
    const [child] = await tx.select({ id: F.id }).from(F).where(eq(F.parentId, id)).limit(1);
    const [doc] = await tx.select({ id: D.id }).from(D).where(eq(D.folderId, id)).limit(1);
    if (child || doc)
      throw new BadRequestException("Folder masih berisi subfolder atau dokumen (termasuk tempat sampah)");
    await tx.delete(F).where(eq(F.id, id));
  }

  async folderRules(tx: Db, id: string) {
    const { folder } = await this.folderLevel(tx, id, "read");
    const rules = await tx.select().from(A).where(eq(A.folderId, id));
    return { access: folder.access, rules };
  }

  /** Atur hak akses folder (pengelola dokumen). Folder terbatas tanpa aturan hanya terlihat oleh pengelola. */
  async saveRules(tx: Db, id: string, input: z.infer<typeof dmsFolderAccessSchema>) {
    if (!hasPermission(currentContext().permissions, "dms.manage"))
      throw new ForbiddenException("Hanya pengelola dokumen yang mengatur hak akses folder");
    await this.folderLevel(tx, id, "write");
    await tx
      .update(F)
      .set({ access: input.access, updatedAt: sql`now()` })
      .where(eq(F.id, id));
    await tx.delete(A).where(eq(A.folderId, id));
    if (input.access === "restricted" && input.rules.length)
      await tx.insert(A).values(
        input.rules.map((r) => ({
          folderId: id,
          userId: r.userId ?? null,
          roleId: r.roleId ?? null,
          departmentId: r.departmentId ?? null,
          level: r.level,
        })),
      );
    await this.activity.log(tx, {
      resModel: "dms_folder",
      resId: id,
      action: "update",
      message: `Hak akses folder: ${input.access === "restricted" ? `terbatas (${input.rules.length} aturan)` : "seluruh perusahaan"}`,
    });
    return this.folderRules(tx, id);
  }

  // ---- Unggah ----

  /** Simpan isi file setelah cek ukuran & tipe (magic bytes cocok dengan ekstensi). */
  async upload(tx: Db, data: Buffer, fileName: string) {
    if (!data.length) throw new BadRequestException("File kosong");
    if (data.length > dmsMaxBytes())
      throw new BadRequestException(`File terlalu besar (maks. ${dmsMaxBytes() / 1024 / 1024} MB)`);
    const name = safeFileName(fileName);
    const mime = sniffMime(new Uint8Array(data.subarray(0, 4096)), name);
    if (!mime) throw new BadRequestException("Tipe file tidak diizinkan atau isi tidak sesuai ekstensinya");
    const blob = await this.storage.put(tx, data, mime);
    return { blobId: blob.id, fileName: name, size: blob.size, mime: blob.mime, sha256: blob.sha256 };
  }

  // ---- Dokumen ----

  async list(
    tx: Db,
    q: {
      folderId?: string;
      q?: string;
      tag?: string;
      kind?: string;
      state?: string;
      expiring?: number;
      resModel?: string;
      resId?: string;
      trash?: boolean;
      limit?: number;
    },
  ) {
    const acc = await this.accessContext(tx);
    const readable = acc.folders.filter((f) => acc.level(f.id) !== "none").map((f) => f.id);
    if (!readable.length) return [];
    const term = q.q?.trim();
    const like = term ? `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
    const rows = await tx
      .select({
        doc: D,
        folder: F.name,
        owner: schema.users.name,
        fileName: V.fileName,
        version: V.version,
        size: B.size,
        mime: B.mime,
      })
      .from(D)
      .innerJoin(F, eq(F.id, D.folderId))
      .leftJoin(V, eq(V.id, D.currentVersionId))
      .leftJoin(B, eq(B.id, V.blobId))
      .leftJoin(schema.users, eq(schema.users.id, D.ownerId))
      .where(
        and(
          eq(D.companyId, currentContext().companyId),
          inArray(D.folderId, readable),
          or(
            sql`${D.ownerId} = ${currentContext().userId || null}::uuid`,
            canSeeLinkedRecord(D.resModel, D.resId),
          ),
          q.trash ? isNotNull(D.deletedAt) : isNull(D.deletedAt),
          q.folderId ? eq(D.folderId, q.folderId) : undefined,
          q.kind ? eq(D.kind, q.kind) : undefined,
          q.state ? eq(D.state, q.state as DmsDocument["state"]) : undefined,
          q.tag ? sql`${q.tag.toLowerCase()} = any(${D.tags})` : undefined,
          q.resModel && q.resId ? and(eq(D.resModel, q.resModel), eq(D.resId, q.resId)) : undefined,
          q.expiring !== undefined
            ? sql`${D.validUntil} is not null and ${D.validUntil} <= current_date + ${q.expiring}::int`
            : undefined,
          like
            ? or(
                sql`${D.title} ilike ${like}`,
                sql`${D.number} ilike ${like}`,
                sql`${V.fileName} ilike ${like}`,
                sql`coalesce(${D.description}, '') ilike ${like}`,
                sql`exists (select 1 from unnest(${D.tags}) t where t ilike ${like})`,
              )
            : undefined,
        ),
      )
      .orderBy(desc(D.updatedAt))
      .limit(Math.min(q.limit ?? 2000, 2000));
    return rows.map((r) => ({
      ...r.doc,
      folder: r.folder,
      owner: r.owner,
      fileName: r.fileName,
      version: r.version,
      size: r.size,
      mime: r.mime,
      level: acc.level(r.doc.folderId),
    }));
  }

  /** Dokumen + hak pemanggil; dokumen di folder tanpa hak baca = tidak ditemukan. */
  async find(tx: Db, id: string, need: "read" | "write" = "read", opts: { trash?: boolean } = {}) {
    const [doc] = await tx
      .select()
      .from(D)
      .where(
        and(
          eq(D.id, id),
          eq(D.companyId, currentContext().companyId),
          // Lampiran proyek/tugas privat hanya untuk yang bisa membuka proyeknya (atau pemilik dokumen).
          or(
            sql`${D.ownerId} = ${currentContext().userId || null}::uuid`,
            canSeeLinkedRecord(D.resModel, D.resId),
          ),
        ),
      );
    if (!doc || (doc.deletedAt && !opts.trash)) throw new NotFoundException("Dokumen tidak ditemukan");
    const { folder, acc } = await this.folderLevel(tx, doc.folderId, need);
    return { doc, folder, level: acc.level(doc.folderId) };
  }

  async get(tx: Db, id: string) {
    const { doc, folder, level } = await this.find(tx, id, "read", { trash: true });
    const versions = await tx
      .select({
        id: V.id,
        version: V.version,
        fileName: V.fileName,
        note: V.note,
        createdAt: V.createdAt,
        createdBy: schema.users.name,
        size: B.size,
        mime: B.mime,
        sha256: B.sha256,
      })
      .from(V)
      .innerJoin(B, eq(B.id, V.blobId))
      .leftJoin(schema.users, eq(schema.users.id, V.createdBy))
      .where(eq(V.documentId, id))
      .orderBy(desc(V.version));
    const [owner] = doc.ownerId
      ? await tx
          .select({ name: schema.users.name })
          .from(schema.users)
          .where(eq(schema.users.id, doc.ownerId))
      : [];
    return {
      ...doc,
      folder: folder.name,
      owner: owner?.name ?? null,
      level,
      versions,
      current: versions.find((v) => v.id === doc.currentVersionId) ?? versions[0] ?? null,
    };
  }

  private async assertBlob(tx: Db, blobId: string) {
    const [b] = await tx.select({ id: B.id }).from(B).where(eq(B.id, blobId));
    if (!b) throw fieldError("blobId", "File unggahan tidak ditemukan; unggah ulang");
  }

  private async assertRecord(tx: Db, resModel: string | null | undefined, resId: string | null | undefined) {
    if (!resModel || !resId) return;
    if (!(resModel in RECORD_MODELS)) throw fieldError("resModel", "Jenis dokumen bisnis tidak dikenal");
  }

  async create(tx: Db, input: z.infer<typeof dmsDocumentSchema> & { blobId: string; fileName: string }) {
    const ctx = currentContext();
    await this.folderLevel(tx, input.folderId, "write");
    await this.assertBlob(tx, input.blobId);
    await this.assertRecord(tx, input.resModel, input.resId);
    const number = await this.sequences.next(tx, "dms.document", ctx.companyId, new Date(), "DOC");
    const [doc] = await tx
      .insert(D)
      .values({
        companyId: ctx.companyId,
        folderId: input.folderId,
        number,
        title: input.title,
        description: input.description,
        kind: input.kind,
        tags: input.tags,
        ownerId: input.ownerId ?? ctx.userId,
        issuedDate: input.issuedDate ?? null,
        validUntil: input.validUntil ?? null,
        reviewDate: input.reviewDate ?? null,
        resModel: input.resModel ?? null,
        resId: input.resId ?? null,
        state: input.state ?? "active",
        createdBy: ctx.userId,
      })
      .returning();
    const [v] = await tx
      .insert(V)
      .values({
        documentId: doc!.id,
        version: 1,
        blobId: input.blobId,
        fileName: safeFileName(input.fileName),
        createdBy: ctx.userId,
      })
      .returning();
    await tx.update(D).set({ currentVersionId: v!.id }).where(eq(D.id, doc!.id));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: doc!.id,
      action: "create",
      message: `Diunggah: ${v!.fileName}`,
    });
    return this.get(tx, doc!.id);
  }

  async update(tx: Db, id: string, input: z.infer<typeof dmsDocumentSchema>) {
    const { doc } = await this.find(tx, id, "write");
    if (doc.state === "in_approval") throw new BadRequestException("Dokumen sedang menunggu persetujuan");
    if (input.folderId !== doc.folderId) await this.folderLevel(tx, input.folderId, "write");
    await this.assertRecord(tx, input.resModel, input.resId);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const next = {
      folderId: input.folderId,
      title: input.title,
      description: input.description,
      kind: input.kind,
      tags: input.tags,
      ownerId: input.ownerId ?? doc.ownerId,
      issuedDate: input.issuedDate ?? null,
      validUntil: input.validUntil ?? null,
      reviewDate: input.reviewDate ?? null,
      resModel: input.resModel ?? null,
      resId: input.resId ?? null,
      state: input.state ?? doc.state,
    };
    for (const [k, v] of Object.entries(next)) {
      const before = (doc as Record<string, unknown>)[k];
      if (JSON.stringify(before ?? null) !== JSON.stringify(v ?? null))
        changes[k] = { from: before ?? null, to: v ?? null };
    }
    await tx
      .update(D)
      .set({ ...next, updatedAt: sql`now()` })
      .where(eq(D.id, id));
    if (Object.keys(changes).length)
      await this.activity.log(tx, { resModel: "dms_document", resId: id, action: "update", changes });
    return this.get(tx, id);
  }

  /** Versi baru (dokumen yang sedang menunggu persetujuan dikunci). */
  async addVersion(tx: Db, id: string, input: { blobId: string; fileName: string; note: string | null }) {
    const { doc } = await this.find(tx, id, "write");
    if (doc.state === "in_approval") throw new BadRequestException("Dokumen sedang menunggu persetujuan");
    await this.assertBlob(tx, input.blobId);
    const [last] = await tx
      .select({ n: sql<number>`coalesce(max(${V.version}), 0)::int` })
      .from(V)
      .where(eq(V.documentId, id));
    const [v] = await tx
      .insert(V)
      .values({
        documentId: id,
        version: (last?.n ?? 0) + 1,
        blobId: input.blobId,
        fileName: safeFileName(input.fileName),
        note: input.note,
        createdBy: currentContext().userId,
      })
      .returning();
    await tx
      .update(D)
      .set({ currentVersionId: v!.id, updatedAt: sql`now()` })
      .where(eq(D.id, id));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: id,
      action: "update",
      message: `Versi ${v!.version}: ${v!.fileName}${input.note ? ` — ${input.note}` : ""}`,
    });
    return this.get(tx, id);
  }

  /** Pulihkan versi lama sebagai versi terbaru (riwayat tidak dihapus). */
  async restoreVersion(tx: Db, id: string, versionId: string) {
    const [v] = await tx
      .select()
      .from(V)
      .where(and(eq(V.id, versionId), eq(V.documentId, id)));
    if (!v) throw new NotFoundException("Versi tidak ditemukan");
    return this.addVersion(tx, id, {
      blobId: v.blobId,
      fileName: v.fileName,
      note: `Dipulihkan dari versi ${v.version}`,
    });
  }

  async file(tx: Db, id: string, versionId?: string, opts: { preview?: boolean } = {}) {
    const { doc } = await this.find(tx, id, "read", { trash: true });
    const [v] = await tx
      .select()
      .from(V)
      .where(and(eq(V.documentId, id), eq(V.id, versionId ?? doc.currentVersionId ?? "")));
    if (!v) throw new NotFoundException("Versi tidak ditemukan");
    const blob = await this.storage.get(tx, v.blobId);
    // Pratinjau di layar tidak dicatat; unduhan dicatat sebagai catatan sistem.
    if (!opts.preview)
      await this.activity.log(tx, {
        resModel: "dms_document",
        resId: id,
        action: "comment",
        message: `Diunduh: ${v.fileName} (versi ${v.version})`,
      });
    return { data: blob.data, mime: blob.mime, fileName: v.fileName };
  }

  async trash(tx: Db, id: string) {
    const { doc } = await this.find(tx, id, "write");
    if (doc.state === "in_approval") throw new BadRequestException("Dokumen sedang menunggu persetujuan");
    await tx
      .update(D)
      .set({ deletedAt: sql`now()`, deletedBy: currentContext().userId, updatedAt: sql`now()` })
      .where(eq(D.id, id));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: id,
      action: "delete",
      message: "Dipindah ke tempat sampah",
    });
  }

  async restore(tx: Db, id: string) {
    const { doc } = await this.find(tx, id, "write", { trash: true });
    if (!doc.deletedAt) return this.get(tx, id);
    await tx
      .update(D)
      .set({ deletedAt: null, deletedBy: null, updatedAt: sql`now()` })
      .where(eq(D.id, id));
    await this.activity.log(tx, {
      resModel: "dms_document",
      resId: id,
      action: "update",
      message: "Dipulihkan dari tempat sampah",
    });
    return this.get(tx, id);
  }

  /** Hapus permanen (pengelola dokumen; hanya dari tempat sampah). File yang tidak dipakai lagi ikut dihapus. */
  /** Mengembalikan kunci objek yang perlu dihapus dari bucket setelah commit (`storage.deleteObjects`). */
  async purge(tx: Db, id: string): Promise<string[]> {
    if (!hasPermission(currentContext().permissions, "dms.manage"))
      throw new ForbiddenException("Hanya pengelola dokumen yang bisa menghapus permanen");
    const { doc } = await this.find(tx, id, "write", { trash: true });
    if (!doc.deletedAt) throw new BadRequestException("Pindahkan ke tempat sampah dulu");
    const blobs = (await tx.select({ blobId: V.blobId }).from(V).where(eq(V.documentId, id))).map(
      (b) => b.blobId,
    );
    await tx.update(D).set({ currentVersionId: null }).where(eq(D.id, id));
    await tx.delete(D).where(eq(D.id, id));
    return this.storage.collect(tx, [...new Set(blobs)]);
  }

  async move(tx: Db, ids: string[], folderId: string) {
    await this.folderLevel(tx, folderId, "write");
    for (const id of ids) {
      await this.find(tx, id, "write");
      await tx
        .update(D)
        .set({ folderId, updatedAt: sql`now()` })
        .where(eq(D.id, id));
    }
    return { moved: ids.length };
  }
}
