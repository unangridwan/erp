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
  Patch,
  Post,
  Query,
  Res,
  type Type,
} from "@nestjs/common";
import {
  and,
  asc,
  count,
  eq,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type Db,
  type PgColumn,
  type PgTable,
  type SQL,
} from "@erp/db";
import {
  customColumnName,
  LIST_LOAD_LIMIT,
  parseCsv,
  toCsv,
  type CustomFieldModel,
  type Permission,
} from "@erp/shared";
import type { Response } from "express";
import { z } from "zod";
import { ActivityService, registerActivityModel } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "./database.js";
import { companiesWith, currentContext, hasAllCompanies } from "./request-context.js";
import { coerceCsvRow, exportColumns, parseXlsx, toXlsx, type AnyZodObject } from "./csv-import.js";
import { parse } from "./zod.js";
import {
  customFromImportRow,
  customRefNames,
  loadCustomDefs,
  normalizeCustom,
  withCustomColumns,
} from "../customization/custom-values.js";

type Table = PgTable & { id: PgColumn };

export interface CrudOptions<T extends Table> {
  /** Path URL, mis. "partners". */
  path: string;
  /** Nama model untuk log aktivitas, mis. "partner". */
  model: string;
  table: T;
  schema: AnyZodObject;
  read: Permission;
  write: Permission;
  /** Kolom yang dicari oleh parameter `q`. */
  searchColumns: PgColumn[];
  orderBy: PgColumn;
  /** Kolom company_id opsional: baris null = milik bersama grup; selain itu dibatasi perusahaan yang boleh diakses. */
  companyColumn?: PgColumn;
  /**
   * Data milik satu perusahaan (mis. bagan akun): list hanya menampilkan perusahaan aktif, dan
   * `companyId` diisi otomatis dengan perusahaan aktif saat membuat data.
   */
  perCompany?: boolean;
  /**
   * Field yang merujuk tabel lain. Pemeriksaan FK Postgres mengabaikan RLS, jadi setiap id rujukan
   * dicek terlihat oleh tenant pemanggil sebelum disimpan.
   */
  refs?: Record<string, Table>;
  /** Validasi tambahan sebelum simpan. */
  beforeSave?: (tx: Db, values: Record<string, unknown>, id?: string) => Promise<void>;
  /** Dipanggil sebelum menghapus (mis. menolak penghapusan data yang sudah dipakai). */
  beforeDelete?: (tx: Db, row: Record<string, unknown>) => Promise<void>;
  /** Batasan baris tambahan untuk semua operasi (mis. hanya status bawaan, bukan per proyek). */
  scope?: () => SQL;
  /** Tabel punya kolom `custom` untuk field kustom model ini. */
  customModel?: CustomFieldModel;
  /** Dipanggil setelah baris baru dibuat, dalam transaksi yang sama. */
  afterCreate?: (tx: Db, row: Record<string, unknown> & { id: string }) => Promise<void>;
}

/** Pastikan setiap id rujukan ada dan terlihat (RLS) oleh tenant saat ini. */
export async function assertRefsVisible(
  tx: Db,
  refs: Record<string, Table>,
  values: Record<string, unknown>,
) {
  for (const [field, refTable] of Object.entries(refs)) {
    const id = values[field];
    if (typeof id !== "string") continue;
    const [found] = await tx.select({ id: refTable.id }).from(refTable).where(eq(refTable.id, id));
    if (!found)
      throw new BadRequestException({
        message: "Validasi gagal",
        errors: [{ path: field, message: "Data rujukan tidak ditemukan" }],
      });
  }
}

/**
 * Kolom ekspor pilihan user (`columns=a,b`), urutan mengikuti pilihan; `id` selalu ikut di depan agar berkas bisa
 * diimpor ulang. Kosong = semua kolom.
 */
export function pickColumns(all: string[], requested: string | undefined) {
  if (!requested?.trim()) return all;
  const wanted = [
    ...new Set(
      requested
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  ];
  const unknown = wanted.filter((c) => !all.includes(c));
  if (unknown.length) throw new BadRequestException(`Kolom ekspor tidak dikenal: ${unknown.join(", ")}`);
  return ["id", ...wanted.filter((c) => c !== "id")];
}

/** List memuat s.d. 5.000 baris sekali lalu filter/sort/paginasi di browser. */
const MAX_LIMIT = LIST_LOAD_LIMIT;
export const MAX_IMPORT_ROWS = 5000;
const EXPORT_LIMIT = 50_000;
/** Isi CSV, atau berkas .xlsx dalam base64. */
export const importBody = z
  .object({
    csv: z.string().min(1).max(10_000_000).optional(),
    xlsx: z.string().min(1).max(14_000_000).optional(),
  })
  .refine((b) => !!b.csv !== !!b.xlsx, "Kirim salah satu: csv atau xlsx");

/**
 * Membuat controller REST standar (list/get/create/update/delete) untuk sebuah tabel master,
 * lengkap dengan RLS tenant, pembatasan perusahaan, permission, dan log aktivitas.
 */
export function createCrudController<T extends Table>(opts: CrudOptions<T>): Type<unknown> {
  const table = opts.table as unknown as Table & Record<string, PgColumn>;
  registerActivityModel(opts.model, opts.read);
  const hasActive = "active" in table;
  const hasUpdatedAt = "updatedAt" in table;

  /**
   * Batas perusahaan. Hak `*` di perusahaan aktif tidak berarti akses ke perusahaan lain: hak dihitung per perusahaan
   * lewat `companiesWith`. Untuk ubah/hapus, baris perusahaan lain hanya boleh bila hak tulis ada di perusahaan itu.
   */
  const companyFilter = (mode: "read" | "write" = "read"): SQL | undefined => {
    const scoped = opts.scope?.();
    const base = companyOnly(mode);
    return scoped ? and(base, scoped) : base;
  };
  const companyOnly = (mode: "read" | "write"): SQL | undefined => {
    const ctx = currentContext();
    if (opts.companyColumn && opts.perCompany) return eq(opts.companyColumn, ctx.companyId);
    if (!opts.companyColumn || hasAllCompanies()) return undefined;
    const readable =
      mode === "write"
        ? companiesWith(opts.write, `/${opts.path}`, "PATCH")
        : companiesWith(opts.read, `/${opts.path}`);
    return readable.length
      ? or(isNull(opts.companyColumn), inArray(opts.companyColumn, readable))
      : isNull(opts.companyColumn);
  };

  const assertCompanyAllowed = (values: Record<string, unknown>) => {
    const companyId = values.companyId;
    if (
      typeof companyId === "string" &&
      !companiesWith(opts.write, `/${opts.path}`, "POST").includes(companyId)
    ) {
      throw new NotFoundException("Perusahaan tidak ditemukan");
    }
  };

  const listFilter = (query: Record<string, string | undefined>): SQL | undefined => {
    const filters: (SQL | undefined)[] = [companyFilter()];
    if (query.q && opts.searchColumns.length) {
      const term = `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      filters.push(or(...opts.searchColumns.map((c) => ilike(c, term))));
    }
    if (hasActive && query.active !== "all") filters.push(eq(table.active!, query.active !== "false"));
    return and(...filters);
  };

  const customDefs = (tx: Db) =>
    opts.customModel ? loadCustomDefs(tx, opts.customModel, { activeOnly: true }) : Promise.resolve([]);
  const bodyCustom = (body: unknown) =>
    body !== null && typeof body === "object" && "custom" in body
      ? (body as { custom: unknown }).custom
      : undefined;
  const hasCustom = (body: unknown) =>
    !!opts.customModel && body !== null && typeof body === "object" && "custom" in body;
  const rowCompany = (values: Record<string, unknown>) =>
    (values.companyId as string | null | undefined) ?? currentContext().companyId;

  @Controller(opts.path)
  class CrudController {
    constructor(
      @Inject(TenantDb) readonly tenantDb: TenantDb,
      @Inject(ActivityService) readonly activity: ActivityService,
    ) {}

    @Get()
    @RequirePermission(opts.read)
    list(@Query() query: Record<string, string | undefined>) {
      const limit = Math.min(Math.max(Number(query.limit) || 50, 1), MAX_LIMIT);
      const offset = Math.max(Number(query.offset) || 0, 0);
      const where = listFilter(query);

      return this.tenantDb.run(async (tx) => {
        const items = await tx
          .select()
          .from(table)
          .where(where)
          .orderBy(asc(opts.orderBy))
          .limit(limit)
          .offset(offset);
        const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(table).where(where);
        return { items, total, limit, offset };
      });
    }

    /** Kolom yang bisa dipilih untuk ekspor (dialog pemilih kolom). */
    @Get("export-columns")
    @RequirePermission(opts.read)
    exportColumns() {
      return this.tenantDb.run(async (tx) => [
        ...exportColumns(opts.schema),
        ...(await customDefs(tx)).map((d) => customColumnName(d.key)),
      ]);
    }

    /** Ekspor CSV dengan filter yang sama seperti list. Didaftarkan sebelum `:id` agar tidak tertangkap rute itu. */
    @Get("export")
    @RequirePermission(opts.read)
    async export(@Query() query: Record<string, string | undefined>, @Res() res: Response) {
      const { columns, rows } = await this.tenantDb.run(async (tx) => {
        const defs = await customDefs(tx);
        const columns = pickColumns(
          [...exportColumns(opts.schema), ...defs.map((d) => customColumnName(d.key))],
          query.columns,
        );
        const raw = (await tx
          .select()
          .from(table)
          .where(listFilter(query))
          .orderBy(asc(opts.orderBy))
          .limit(EXPORT_LIMIT)) as Record<string, unknown>[];
        return {
          columns,
          rows: defs.length ? withCustomColumns(defs, raw, await customRefNames(tx, defs, raw)) : raw,
        };
      });
      if (query.format === "xlsx")
        return res
          .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
          .attachment(`${opts.path}.xlsx`)
          .send(await toXlsx(opts.path, columns, rows as Record<string, unknown>[]));
      res
        .type("text/csv; charset=utf-8")
        .attachment(`${opts.path}.csv`)
        .send("\uFEFF" + toCsv(columns, rows as Record<string, unknown>[]));
    }

    /**
     * Impor CSV: baris dengan `id` memperbarui data yang ada, tanpa `id` membuat baru.
     * Semua baris divalidasi dulu; bila ada yang gagal, tidak ada yang disimpan.
     */
    @Post("import")
    @HttpCode(200)
    @RequirePermission(opts.write)
    async import(@Body() body: unknown) {
      const input = parse(importBody, body);
      let rows: Record<string, string>[];
      try {
        rows = input.xlsx ? await parseXlsx(input.xlsx) : parseCsv(input.csv!);
      } catch (e) {
        throw new BadRequestException(e instanceof Error ? e.message : "Berkas tidak valid");
      }
      if (rows.length === 0) throw new BadRequestException("Berkas impor kosong");
      if (rows.length > MAX_IMPORT_ROWS)
        throw new BadRequestException(`Maksimal ${MAX_IMPORT_ROWS} baris per impor`);

      const errors: { row: number; path: string; message: string }[] = [];
      const parsed = rows.map((raw, i) => {
        const id = raw.id?.trim() || undefined;
        const schema = id ? opts.schema.partial() : opts.schema;
        const row = coerceCsvRow(opts.schema, raw);
        const result = schema.safeParse(row);
        if (!result.success) {
          for (const issue of result.error.issues) {
            errors.push({ row: i + 2, path: issue.path.join("."), message: issue.message });
          }
        }
        const data = result.success ? (result.data as Record<string, unknown>) : {};
        // Pembaruan: kolom yang kosong di berkas tidak boleh diisi nilai bawaan skema.
        const values = id ? Object.fromEntries(Object.entries(data).filter(([k]) => k in row)) : data;
        return { id, raw, values };
      });
      if (errors.length)
        throw new BadRequestException({ message: "Impor dibatalkan: ada baris tidak valid", errors });

      return this.tenantDb.run(async (tx) => {
        let created = 0;
        let updated = 0;
        const defs = await customDefs(tx);
        for (const [i, { id, raw, values }] of parsed.entries()) {
          try {
            if (opts.perCompany && !id) values.companyId ??= currentContext().companyId;
            assertCompanyAllowed(values);
            await assertRefsVisible(tx, opts.refs ?? {}, values);
            if (id) {
              const before = await this.find(tx, id, "write");
              if (opts.perCompany) delete values.companyId;
              const custom = opts.customModel && customFromImportRow(defs, raw);
              if (custom)
                values.custom = await normalizeCustom(
                  tx,
                  opts.customModel!,
                  custom,
                  before.custom as Record<string, unknown>,
                  (before.companyId as string | null) ?? currentContext().companyId,
                );
              await opts.beforeSave?.(tx, { companyId: before.companyId, ...values }, id);
              await tx
                .update(table)
                .set({ ...values, ...(hasUpdatedAt ? { updatedAt: sql`now()` } : {}) })
                .where(eq(table.id, id));
              await this.activity.log(tx, {
                resModel: opts.model,
                resId: id,
                action: "update",
                message: input.xlsx ? "Impor Excel" : "Impor CSV",
              });
              updated++;
            } else {
              if (opts.customModel)
                values.custom = await normalizeCustom(
                  tx,
                  opts.customModel,
                  customFromImportRow(defs, raw),
                  null,
                  rowCompany(values),
                );
              await opts.beforeSave?.(tx, values);
              const [row] = await tx.insert(table).values(values).returning();
              const createdRow = row as Record<string, unknown> & { id: string };
              await opts.afterCreate?.(tx, createdRow);
              await this.activity.log(tx, {
                resModel: opts.model,
                resId: createdRow.id,
                action: "create",
                message: input.xlsx ? "Impor Excel" : "Impor CSV",
              });
              created++;
            }
          } catch (e) {
            // Sertakan nomor baris agar user tahu baris mana yang gagal; transaksi otomatis di-rollback.
            if (e instanceof BadRequestException || e instanceof NotFoundException) {
              const response = e.getResponse() as {
                message?: string;
                errors?: { path: string; message: string }[];
              };
              throw new BadRequestException({
                message: `Impor dibatalkan pada baris ${i + 2}`,
                errors: (response.errors ?? [{ path: "", message: response.message ?? e.message }]).map(
                  (err) => ({
                    row: i + 2,
                    ...err,
                  }),
                ),
              });
            }
            throw e;
          }
        }
        return { created, updated };
      });
    }

    @Get(":id")
    @RequirePermission(opts.read)
    get(@Param("id", ParseUUIDPipe) id: string) {
      return this.tenantDb.run((tx) => this.find(tx, id));
    }

    @Post()
    @RequirePermission(opts.write)
    create(@Body() body: unknown) {
      const values = parse(opts.schema, body) as Record<string, unknown>;
      if (opts.perCompany) values.companyId ??= currentContext().companyId;
      assertCompanyAllowed(values);
      return this.tenantDb.run(async (tx) => {
        await assertRefsVisible(tx, opts.refs ?? {}, values);
        if (opts.customModel)
          values.custom = await normalizeCustom(
            tx,
            opts.customModel,
            bodyCustom(body),
            null,
            rowCompany(values),
          );
        await opts.beforeSave?.(tx, values);
        const [row] = await tx.insert(table).values(values).returning();
        const created = row as Record<string, unknown> & { id: string };
        await opts.afterCreate?.(tx, created);
        await this.activity.log(tx, { resModel: opts.model, resId: created.id, action: "create" });
        return created;
      });
    }

    @Patch(":id")
    @RequirePermission(opts.write)
    update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
      const values = parse(opts.schema.partial().strip(), body) as Record<string, unknown>;
      // Field yang tidak dikirim tidak diubah (default zod tidak boleh menimpa nilai lama).
      // Data per-perusahaan tidak boleh dipindah ke perusahaan lain.
      const sent = Object.fromEntries(
        Object.entries(values).filter(
          ([k]) =>
            body !== null && typeof body === "object" && k in body && !(opts.perCompany && k === "companyId"),
        ),
      );
      assertCompanyAllowed(sent);
      return this.tenantDb.run(async (tx) => {
        const before = await this.find(tx, id, "write");
        await assertRefsVisible(tx, opts.refs ?? {}, sent);
        await opts.beforeSave?.(tx, { companyId: before.companyId, ...sent }, id);
        if (hasCustom(body))
          sent.custom = await normalizeCustom(
            tx,
            opts.customModel!,
            bodyCustom(body),
            before.custom as Record<string, unknown>,
            (before.companyId as string | null) ?? currentContext().companyId,
          );
        if (Object.keys(sent).length === 0) return before;
        const [row] = await tx
          .update(table)
          .set({ ...sent, ...(hasUpdatedAt ? { updatedAt: sql`now()` } : {}) })
          .where(eq(table.id, id))
          .returning();
        const changes = Object.fromEntries(
          Object.entries(sent)
            .filter(([k, v]) => before[k] !== v)
            .map(([k, v]) => [k, { from: before[k], to: v }]),
        );
        await this.activity.log(tx, { resModel: opts.model, resId: id, action: "update", changes });
        return row;
      });
    }

    @Delete(":id")
    @HttpCode(204)
    @RequirePermission(opts.write)
    remove(@Param("id", ParseUUIDPipe) id: string) {
      return this.tenantDb.run(async (tx) => {
        const row = await this.find(tx, id, "write");
        await opts.beforeDelete?.(tx, row);
        await tx.delete(table).where(eq(table.id, id));
        await this.activity.log(tx, { resModel: opts.model, resId: id, action: "delete" });
      });
    }

    async find(tx: Db, id: string, mode: "read" | "write" = "read"): Promise<Record<string, unknown>> {
      const [row] = await tx
        .select()
        .from(table)
        .where(and(eq(table.id, id), companyFilter(mode)));
      if (!row) throw new NotFoundException("Data tidak ditemukan");
      return row as Record<string, unknown>;
    }
  }

  Object.defineProperty(CrudController, "name", { value: `${opts.model}CrudController` });
  return CrudController;
}
