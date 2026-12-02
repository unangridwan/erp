import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from "@nestjs/common";
import { and, asc, eq, ne, schema, sql, type Db } from "@erp/db";
import {
  businessToday,
  DEFAULT_LETTER_BODIES,
  EMPLOYMENT_TYPE_LABEL,
  LETTER_KINDS,
  LETTER_PLACEHOLDERS,
  letterTemplateSchema,
  renderContractTemplate,
  serviceLength,
  tanggalPanjang,
  type LetterKind,
} from "@erp/shared";
import type { Response } from "express";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { EmployeeService } from "./employee.service.js";
import { renderLetterPdf } from "./letters-pdf.js";
import { hideSalary } from "./privacy.js";

const LT = schema.letterTemplates;
const E = schema.employees;
type Employee = typeof E.$inferSelect;
type Template = Pick<typeof LT.$inferSelect, "title" | "body" | "signerName" | "signerTitle" | "city">;

const MOVEMENT_LABEL: Record<string, string> = {
  promotion: "Promosi",
  demotion: "Demosi",
  transfer: "Mutasi",
  rotation: "Rotasi",
  wage_adjustment: "Penyesuaian Upah",
  company_transfer: "Mutasi Antar Perusahaan",
};

const rupiah = (v: string | null) =>
  v == null ? "-" : `Rp ${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Number(v))}`;

const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, "_");

/** Template surat SDM & isian placeholder-nya dari data karyawan, kontrak, dan mutasi. */
@Injectable()
export class LetterService {
  constructor(@Inject(EmployeeService) private readonly employees: EmployeeService) {}

  /** Template aktif: pilihan eksplisit, bawaan perusahaan, atau template sistem. */
  async template(tx: Db, companyId: string, kind: LetterKind, templateId?: string | null): Promise<Template> {
    if (templateId) {
      const [t] = await tx
        .select()
        .from(LT)
        .where(and(eq(LT.id, templateId), eq(LT.companyId, companyId), eq(LT.kind, kind)));
      if (!t) throw new NotFoundException("Template surat tidak ditemukan");
      return t;
    }
    const [t] = await tx
      .select()
      .from(LT)
      .where(and(eq(LT.companyId, companyId), eq(LT.kind, kind), eq(LT.active, true)))
      .orderBy(sql`${LT.isDefault} desc`, asc(LT.name))
      .limit(1);
    return t ?? { ...DEFAULT_LETTER_BODIES[kind], signerName: null, signerTitle: null, city: null };
  }

  /** Isian placeholder umum: perusahaan, penandatangan, dan data karyawan. */
  async vars(tx: Db, employee: Employee, tpl: Template, extra: Record<string, string> = {}) {
    const plain = this.employees.decrypted(employee);
    const name = async (table: "jobPositions" | "departments", id: string | null) => {
      if (!id) return null;
      const t = schema[table];
      const [row] = await tx.select({ n: t.name }).from(t).where(eq(t.id, id));
      return row?.n ?? null;
    };
    const [company] = await tx
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.id, employee.companyId));
    const address = company
      ? [company.street, company.city, company.province, company.postalCode].filter(Boolean).join(", ") ||
        null
      : null;
    const blank = "………………";
    const v = (x: string | null | undefined) => (x && x.trim() ? x : blank);
    return {
      company: { name: company?.name ?? "", address },
      vars: {
        nomor_surat: blank,
        tanggal_surat: tanggalPanjang(businessToday()),
        kota: v(tpl.city ?? company?.city),
        perusahaan: v(company?.name),
        alamat_perusahaan: v(address),
        penandatangan: v(tpl.signerName),
        jabatan_penandatangan: v(tpl.signerTitle),
        nama: plain.name,
        no_karyawan: plain.employeeNumber,
        nik: v(plain.nik),
        tempat_lahir: v(plain.birthPlace),
        tanggal_lahir: plain.birthDate ? tanggalPanjang(plain.birthDate) : blank,
        alamat: v(plain.address),
        jabatan: v(await name("jobPositions", employee.jobId)),
        departemen: v(await name("departments", employee.departmentId)),
        jenis_karyawan: employee.employmentType ? EMPLOYMENT_TYPE_LABEL[employee.employmentType].id : blank,
        tanggal_masuk: tanggalPanjang(employee.joinDate),
        ...extra,
      } as Record<string, string>,
    };
  }

  /** Isi surat yang sudah dirender (judul & isi), untuk pratinjau atau PDF. */
  async render(
    tx: Db,
    employee: Employee,
    kind: LetterKind,
    extra: Record<string, string>,
    templateId?: string,
  ) {
    const tpl = await this.template(tx, employee.companyId, kind, templateId);
    const { company, vars } = await this.vars(tx, employee, tpl, extra);
    return {
      company: company.name,
      address: company.address,
      title: renderContractTemplate(tpl.title, vars),
      body: renderContractTemplate(tpl.body, vars),
    };
  }

  async pdf(
    tx: Db,
    employee: Employee,
    kind: LetterKind,
    extra: Record<string, string>,
    templateId?: string,
  ) {
    return renderLetterPdf(await this.render(tx, employee, kind, extra, templateId));
  }
}

/** Template surat SDM per perusahaan + cetak surat keterangan kerja & SK mutasi/promosi. */
@Controller()
export class LettersController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(LetterService) private readonly letters: LetterService,
  ) {}

  @Get("letter-templates")
  @RequirePermission("hr.read")
  list(@Query("kind") kind?: string) {
    return this.tenantDb.run((tx) =>
      tx
        .select()
        .from(LT)
        .where(
          and(
            eq(LT.companyId, currentContext().companyId),
            kind && (LETTER_KINDS as readonly string[]).includes(kind)
              ? eq(LT.kind, kind as LetterKind)
              : undefined,
          ),
        )
        .orderBy(asc(LT.kind), asc(LT.name)),
    );
  }

  /** Template sistem & daftar placeholder per jenis surat (untuk editor). */
  @Get("letter-templates/defaults")
  @RequirePermission("hr.read")
  defaults() {
    return LETTER_KINDS.map((kind) => ({
      kind,
      ...DEFAULT_LETTER_BODIES[kind],
      placeholders: LETTER_PLACEHOLDERS[kind].map(([key, id, en]) => ({ key, id, en })),
    }));
  }

  @Post("letter-templates")
  @RequirePermission("hr.manage")
  create(@Body() body: unknown) {
    const input = parse(letterTemplateSchema, body);
    return this.tenantDb.run(async (tx) => {
      const companyId = currentContext().companyId;
      if (input.isDefault) await this.clearDefault(tx, companyId, input.kind);
      const [row] = await tx
        .insert(LT)
        .values({ ...this.values(input), companyId })
        .returning();
      return row;
    });
  }

  @Put("letter-templates/:id")
  @RequirePermission("hr.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(letterTemplateSchema, body);
    return this.tenantDb.run(async (tx) => {
      const current = await this.find(tx, id);
      if (input.isDefault) await this.clearDefault(tx, current.companyId, input.kind, id);
      const [row] = await tx
        .update(LT)
        .set({ ...this.values(input), updatedAt: sql`now()` })
        .where(eq(LT.id, id))
        .returning();
      return row;
    });
  }

  @Delete("letter-templates/:id")
  @HttpCode(204)
  @RequirePermission("hr.manage")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      await this.find(tx, id);
      await tx.delete(LT).where(eq(LT.id, id));
    });
  }

  /** Surat keterangan kerja (masih bekerja / pernah bekerja). */
  @Get("employees/:id/reference-letter")
  @RequirePermission("hr.read")
  async reference(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("purpose") purpose: string | undefined,
    @Query("number") number: string | undefined,
    @Query("templateId") templateId: string | undefined,
    @Query("format") format: string | undefined,
    @Res() res: Response,
  ) {
    const file = await this.tenantDb.run(async (tx) => {
      const employee = await this.employees.find(tx, id);
      const end = employee.resignDate ?? businessToday();
      const left = !!employee.resignDate && employee.resignDate < businessToday();
      const extra: Record<string, string> = {
        tanggal_keluar: employee.resignDate ? tanggalPanjang(employee.resignDate) : "-",
        masa_kerja: serviceLength(employee.joinDate, end),
        status_kerja: left
          ? `adalah benar pernah bekerja di perusahaan kami sampai dengan ${tanggalPanjang(employee.resignDate!)}`
          : "adalah benar karyawan aktif perusahaan kami",
        keperluan: purpose?.trim().slice(0, 200) || "administrasi",
        ...(number?.trim() ? { nomor_surat: number.trim().slice(0, 80) } : {}),
      };
      const rendered = await this.letters.render(
        tx,
        employee,
        "reference",
        extra,
        this.uuidOrUndefined(templateId),
      );
      return {
        name: `keterangan-kerja-${fileSafe(employee.employeeNumber)}.pdf`,
        rendered,
        content: format === "json" ? null : await renderLetterPdf(rendered),
      };
    });
    if (!file.content) return void res.json(file.rendered);
    res.type("application/pdf").attachment(file.name).send(file.content);
  }

  /** SK promosi/mutasi/penyesuaian upah dari data mutasi (upah hanya untuk yang berhak melihat gaji). */
  @Get("employee-movements/:id/decree")
  @RequirePermission("hr.read")
  async decree(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("templateId") templateId: string | undefined,
    @Query("format") format: string | undefined,
    @Res() res: Response,
  ) {
    const file = await this.tenantDb.run(async (tx) => {
      const MV = schema.employeeMovements;
      const [m] = await tx
        .select()
        .from(MV)
        .where(and(eq(MV.id, id), eq(MV.companyId, currentContext().companyId), ne(MV.state, "cancel")));
      if (!m) throw new NotFoundException("Mutasi tidak ditemukan");
      const employee = await this.employees.find(tx, m.employeeId);
      const done = m.state === "done";
      const name = async (
        table: "jobPositions" | "departments" | "branches" | "salaryGrades",
        ref: string | null,
      ) => {
        if (!ref) return null;
        const t = schema[table];
        const [row] = await tx.select({ n: t.name }).from(t).where(eq(t.id, ref));
        return row?.n ?? null;
      };
      const manager = async (ref: string | null) => {
        if (!ref) return null;
        const [row] = await tx.select({ n: E.name }).from(E).where(eq(E.id, ref));
        return row?.n ?? null;
      };
      const pairs: [string, string | null, string | null][] = [
        [
          "Jabatan",
          await name("jobPositions", done ? m.fromJobId : employee.jobId),
          await name("jobPositions", m.toJobId),
        ],
        [
          "Departemen",
          await name("departments", done ? m.fromDepartmentId : employee.departmentId),
          await name("departments", m.toDepartmentId),
        ],
        [
          "Cabang",
          await name("branches", done ? m.fromBranchId : employee.branchId),
          await name("branches", m.toBranchId),
        ],
        ["Atasan", await manager(done ? m.fromManagerId : employee.managerId), await manager(m.toManagerId)],
        [
          "Golongan",
          await name("salaryGrades", done ? m.fromGradeId : employee.gradeId),
          await name("salaryGrades", m.toGradeId),
        ],
      ];
      const wage = hideSalary({ oldWage: m.oldWage, newWage: m.newWage }, ["oldWage", "newWage"]) as {
        oldWage: string | null;
        newWage: string | null;
        salaryHidden?: boolean;
      };
      const lines = pairs
        .filter(([, , to]) => to)
        .map(([label, from, to]) => `- ${label}: ${from ?? "-"} → ${to}`);
      if (m.newWage != null && !wage.salaryHidden)
        lines.push(`- Upah pokok: ${rupiah(wage.oldWage)} → ${rupiah(wage.newWage)}`);
      let targetCompany = "-";
      if (m.toCompanyId) {
        const [c] = await tx
          .select({ n: schema.companies.name })
          .from(schema.companies)
          .where(eq(schema.companies.id, m.toCompanyId));
        targetCompany = c?.n ?? "-";
        lines.unshift(`- Perusahaan: ${targetCompany}`);
      }
      const extra: Record<string, string> = {
        nomor_sk: m.decreeNo ?? "………………",
        jenis_mutasi: MOVEMENT_LABEL[m.kind] ?? m.kind,
        tanggal_efektif: tanggalPanjang(m.effectiveDate),
        perubahan: lines.join("\n") || "-",
        perusahaan_tujuan: targetCompany,
        alasan: m.reason ?? "kebutuhan organisasi dan penilaian kinerja karyawan",
        ...(m.decreeNo ? { nomor_surat: m.decreeNo } : {}),
      };
      const rendered = await this.letters.render(
        tx,
        employee,
        "decree",
        extra,
        this.uuidOrUndefined(templateId),
      );
      return {
        name: `sk-${fileSafe(m.decreeNo ?? employee.employeeNumber)}.pdf`,
        rendered,
        content: format === "json" ? null : await renderLetterPdf(rendered),
      };
    });
    if (!file.content) return void res.json(file.rendered);
    res.type("application/pdf").attachment(file.name).send(file.content);
  }

  private uuidOrUndefined(v?: string) {
    if (!v) return undefined;
    if (!/^[0-9a-f-]{36}$/i.test(v)) throw new BadRequestException("Template surat tidak ditemukan");
    return v;
  }

  private async clearDefault(tx: Db, companyId: string, kind: LetterKind, exceptId?: string) {
    await tx
      .update(LT)
      .set({ isDefault: false })
      .where(and(eq(LT.companyId, companyId), eq(LT.kind, kind), exceptId ? ne(LT.id, exceptId) : undefined));
  }

  private async find(tx: Db, id: string) {
    const [row] = await tx
      .select()
      .from(LT)
      .where(and(eq(LT.id, id), eq(LT.companyId, currentContext().companyId)));
    if (!row) throw new NotFoundException("Template surat tidak ditemukan");
    return row;
  }

  private values(input: ReturnType<typeof letterTemplateSchema.parse>) {
    return {
      kind: input.kind,
      name: input.name,
      title: input.title,
      body: input.body,
      signerName: input.signerName ?? null,
      signerTitle: input.signerTitle ?? null,
      city: input.city ?? null,
      isDefault: input.isDefault,
      active: input.active,
    };
  }
}
