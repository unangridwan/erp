#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-explicit-any -- respons API berupa JSON tanpa tipe. */
/**
 * `pnpm demo:load` — muat data simulasi PT Didin Putra Agro ke ERP lewat API (aturan bisnis, jurnal & hak akses
 * tetap berlaku). Tiap tahap aman dijalankan ulang: data yang sudah ada (berdasarkan kode/nama/referensi) dilewati.
 *
 *   pnpm demo:load [-- --api http://localhost:3001 --slug didin-putra-agro --email admin@… --password … --file … --only tahap,tahap]
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Api, ApiError } from "./api.js";
import { BOMS, EQUIPMENT, FLEET_SERVICE_TYPES, QUALITY_POINTS, WORK_CENTERS } from "./catalog.js";
import {
  buildModel,
  DEMO_PASSWORD,
  EMAIL_DOMAIN,
  monthEnd,
  OPENING_DATE,
  PERIODS,
  TX_TO,
  YEARS,
  type Model,
  type Row,
} from "./model.js";
import { num, readWorkbook, SHEETS, str, yes } from "./sheets.js";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (a.startsWith("--"))
    args.set(a.slice(2), process.argv[i + 1]?.startsWith("--") ? "true" : (process.argv[++i] ?? "true"));
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** Alamat API: --api, env, lalu NEXT_PUBLIC_API_URL/API_ORIGIN di .env root (sama dengan web), bawaan :3001. */
function envFileApi() {
  try {
    const text = readFileSync(join(root, ".env"), "utf8");
    for (const key of ["NEXT_PUBLIC_API_URL", "API_ORIGIN"]) {
      const m = text.match(new RegExp(`^${key}=(.+)$`, "m"));
      if (m?.[1]?.trim()) return m[1].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* tanpa .env */
  }
  return undefined;
}
const API = (args.get("api") ?? process.env.API_URL ?? envFileApi() ?? "http://localhost:3001").replace(
  /\/+$/,
  "",
);
const SLUG = args.get("slug") ?? "didin-putra-agro";
const EMAIL = args.get("email") ?? `admin@${EMAIL_DOMAIN}`;
const PASSWORD = args.get("password") ?? DEMO_PASSWORD;
const FILE = args.get("file") ?? join(root, "demo/didin-putra-agro/Data-Simulasi-PT-Didin-Putra-Agro.xlsx");
const ONLY = args.get("only")?.split(",");
/** Untuk uji cepat: transaksi (pesanan, produksi) hanya sampai bulan ini (YYYY-MM). */
const UNTIL = args.get("until");

const api = new Api(API);
/** Surat keterangan dokter contoh (PDF satu halaman) untuk cuti sakit. */
const DOCTOR_NOTE = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 58>>stream\nBT /F1 12 Tf 20 150 Td (Surat keterangan sakit - contoh) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
).toString("base64");
const failures: string[] = [];
const started = Date.now();
const log = (msg: string) =>
  console.log(`[${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s] ${msg}`);
async function attempt<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    failures.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}
const csv = (columns: [string, string][], rows: Row[]) =>
  [
    columns.map(([, h]) => quote(h)).join(","),
    ...rows.map((r) =>
      columns.map(([k]) => quote(r[k] === true ? "ya" : r[k] === false ? "tidak" : str(r[k]))).join(","),
    ),
  ].join("\n");
const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const hrColumns = (sheet: string, extra: [string, string][] = []): [string, string][] => [
  ...SHEETS.find((s) => s.name === sheet)!
    .columns.filter(([k]) => k !== "company")
    .map(([k, h]) => [k, h] as [string, string]),
  ...extra,
];
const chunk = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

// ---- Konteks hasil muat (ID per kode/nama) ----
const company: Record<string, string> = {};
const ctx: Record<
  string,
  {
    accounts: Map<string, string>;
    partners: Map<string, string>;
    products: Map<string, string>;
    employees: Map<string, string>;
    journals: Record<string, string>;
    warehouse: { id: string; locationId: string };
    taxes: { sale?: string; purchase?: string };
  }
> = {};

async function main() {
  const model: Model = existsSync(FILE) ? await readWorkbook(FILE) : buildModel();
  log(`Sumber data: ${existsSync(FILE) ? FILE : "model bawaan (workbook tidak ditemukan)"}`);
  const rows = (sheet: string, code?: string) =>
    (model[sheet] ?? []).filter((r) => !code || str(r.company) === code);
  const stage = async (name: string, fn: () => Promise<void>) => {
    if (ONLY && !ONLY.includes(name)) return;
    const before = failures.length;
    log(`▶ ${name}`);
    await fn();
    log(`✓ ${name}${failures.length > before ? ` (${failures.length - before} gagal)` : ""}`);
  };

  // ---- 0. Tunggu API hidup (mis. `pnpm dev` baru dijalankan) ----
  log(`Menghubungi API ${API} …`);
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    up = await fetch(`${API}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (!up) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!up) {
    console.error(
      `\nAPI tidak bisa dihubungi di ${API}.\n` +
        "Jalankan API dulu di terminal lain dan biarkan tetap berjalan:  pnpm dev\n" +
        "Tunggu sampai muncul tulisan API siap (port 3001), lalu ulangi:  pnpm demo:load\n" +
        "Bila API memakai alamat lain:  pnpm demo:load --api http://localhost:PORT\n",
    );
    process.exit(1);
  }

  // ---- 1. Login / daftar ----
  try {
    await api.login(EMAIL, PASSWORD, SLUG);
    log(`Login ke tenant ${SLUG}`);
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 404 && e.status !== 400)) throw e;
    const holding = rows("Perusahaan").find((r) => !str(r.parent))!;
    const s = await api.post(
      "/auth/signup",
      {
        tenantSlug: SLUG,
        companyName: str(holding.name),
        name: "Admin Grup",
        email: EMAIL,
        password: PASSWORD,
      },
      null,
    );
    api.setSession(s);
    // Login ulang agar kredensial tersimpan (sesi diperbarui otomatis selama pemuatan yang lama).
    await api.login(EMAIL, PASSWORD, SLUG);
    log(`Tenant baru ${SLUG} dibuat`);
  }

  await stage("perusahaan", async () => {
    const existing = await api.list("/companies");
    const holding = rows("Perusahaan").find((r) => !str(r.parent))!;
    const profile = (r: Row) => ({
      name: str(r.name),
      npwp: str(r.npwp),
      pkp: yes(r.pkp),
      street: str(r.street),
      city: str(r.city),
      province: str(r.province),
      postalCode: str(r.postalCode),
      phone: str(r.phone),
      email: str(r.email),
    });
    let hq =
      existing.find((c) => c.code === str(holding.code)) ??
      existing.find((c) => c.code === "HQ") ??
      existing[0];
    hq = await api.patch(`/companies/${hq.id}`, {
      code: str(holding.code),
      entityType: "holding",
      ...profile(holding),
    });
    company[str(holding.code)] = hq.id;
    for (const r of rows("Perusahaan").filter((x) => str(x.parent))) {
      const found = existing.find((c) => c.code === str(r.code));
      const body = {
        code: str(r.code),
        parentId: company[str(r.parent)],
        entityType: str(r.entityType) || "subsidiary",
        ...profile(r),
      };
      company[str(r.code)] = (
        found ? await api.patch(`/companies/${found.id}`, body) : await api.post("/companies", body)
      ).id;
    }
    const owns = await api.list("/ownerships");
    for (const r of rows("Perusahaan").filter((x) => str(x.parent))) {
      if (owns.some((o) => o.childCompanyId === company[str(r.code)])) continue;
      await attempt(`kepemilikan ${r.code}`, () =>
        api.post("/ownerships", {
          parentCompanyId: company[str(r.parent)],
          childCompanyId: company[str(r.code)],
          pct: num(r.ownershipPct) || 100,
          method: "full",
          validFrom: "2020-01-01",
          consideration: String(num(r.capital)),
          acquiredNetAssets: String(num(r.capital)),
        }),
      );
    }
  });
  if (!Object.keys(company).length) for (const c of await api.list("/companies")) company[c.code] = c.id;
  const codes = rows("Perusahaan").map((r) => str(r.code));

  // Konteks per perusahaan (dibaca ulang setiap tahap agar aman dijalankan sebagian).
  const refresh = async (code: string) => {
    const id = company[code]!;
    const [accounts, partners, products, employees, journals, warehouses, taxes] = await Promise.all([
      api.list("/accounts", id),
      api.list("/partners", id),
      api.list("/products", id),
      api.list("/employees?active=all", id),
      api.list("/journals", id),
      api.list("/warehouses", id),
      api.list("/taxes", id),
    ]);
    ctx[code] = {
      accounts: new Map(accounts.map((a) => [a.code, a.id])),
      partners: new Map(
        partners.filter((p) => !p.companyId || p.companyId === id).map((p) => [p.name, p.id]),
      ),
      products: new Map(products.filter((p) => !p.companyId || p.companyId === id).map((p) => [p.sku, p.id])),
      employees: new Map(employees.map((e) => [e.employeeNumber, e.id])),
      journals: Object.fromEntries(journals.map((j) => [j.code, j.id])),
      warehouse: { id: warehouses[0]?.id, locationId: warehouses[0]?.lotStockId },
      taxes: {
        sale: taxes.find((t) => t.typeTaxUse === "sale" && /PPN/.test(t.name) && !/mewah/i.test(t.name))?.id,
        purchase: taxes.find(
          (t) => t.typeTaxUse === "purchase" && /PPN/.test(t.name) && !/mewah/i.test(t.name),
        )?.id,
      },
    };
    return ctx[code]!;
  };

  await stage("master", async () => {
    const hq = company[codes[0]!]!;
    const branches = await api.list("/branches");
    for (const r of rows("Cabang"))
      if (!branches.some((b) => b.code === str(r.code) && b.companyId === company[str(r.company)]))
        await attempt(`cabang ${r.code}`, () =>
          api.post("/branches", { companyId: company[str(r.company)], code: str(r.code), name: str(r.name) }),
        );
    const units = await api.list("/business-units");
    for (const r of rows("Unit Bisnis"))
      if (!units.some((u) => u.code === str(r.code)))
        await attempt(`unit ${r.code}`, () =>
          api.post("/business-units", { code: str(r.code), name: str(r.name) }),
        );
    const rates = await api.list("/currency-rates");
    for (const r of rows("Kurs"))
      if (!rates.some((x) => x.currencyCode === str(r.currencyCode) && x.rateDate === str(r.rateDate)))
        await attempt(`kurs ${r.currencyCode} ${r.rateDate}`, () =>
          api.post("/currency-rates", {
            currencyCode: str(r.currencyCode),
            rateDate: str(r.rateDate),
            rate: num(r.rate),
          }),
        );
    const grades = await api.list("/salary-grades");
    for (const r of rows("Golongan Upah"))
      if (!grades.some((g) => g.code === str(r.code)))
        await attempt(`golongan ${r.code}`, () =>
          api.post("/salary-grades", {
            code: str(r.code),
            name: str(r.name),
            baseWage: String(num(r.baseWage)),
            minWage: String(num(r.minWage)),
            maxWage: String(num(r.maxWage)),
            sequence: num(r.sequence),
          }),
        );
    const gradeId = new Map((await api.list("/salary-grades")).map((g) => [g.code, g.id]));
    const jobs = await api.list("/job-positions");
    for (const r of rows("Jabatan"))
      if (!jobs.some((j) => j.name === str(r.name)))
        await attempt(`jabatan ${r.name}`, () =>
          api.post("/job-positions", { name: str(r.name), gradeId: gradeId.get(str(r.grade)) }),
        );
    await attempt("hari libur nasional 2026", () =>
      api.post("/work-calendar/holidays/import-national", { year: 2026, collective: true }),
    );
    // Libur 2021–2025 (belum ada di daftar bawaan aplikasi) ditambahkan satu per satu.
    const holidays = new Set<string>();
    for (const year of YEARS.filter((y) => y < 2026))
      for (const h of (await api.get<any>(`/work-calendar/holidays?year=${year}`)).items ?? [])
        holidays.add(h.date);
    for (const r of rows("Libur Nasional"))
      if (!holidays.has(str(r.date)))
        await attempt(`libur ${r.date}`, () =>
          api.post("/public-holidays", {
            date: str(r.date),
            name: str(r.name),
            kind: str(r.kind) || "national",
          }),
        );
    const uoms = new Map((await api.list("/uoms")).map((u) => [u.name, u.id]));
    const terms = new Map((await api.list("/payment-terms")).map((t) => [t.name, t.id]));
    const cats = await api.list("/product-categories");
    for (const r of rows("Kategori Produk"))
      if (!cats.some((c) => c.name === str(r.name))) {
        const c = await attempt(`kategori ${r.name}`, () =>
          api.post("/product-categories", { name: str(r.name) }),
        );
        if (c) cats.push(c);
      }
    const catId = new Map(cats.map((c) => [c.name, c.id]));
    for (const code of codes) {
      const id = company[code]!;
      const c = await refresh(code);
      for (const r of rows("Akun Tambahan", code))
        if (!c.accounts.has(str(r.code)))
          await attempt(`akun ${code} ${r.code}`, () =>
            api.post(
              "/accounts",
              { code: str(r.code), name: str(r.name), accountType: str(r.accountType) },
              id,
            ),
          );
      for (const r of rows("Partner", code))
        if (!c.partners.has(str(r.name)))
          await attempt(`partner ${r.name}`, () =>
            api.post(
              "/partners",
              {
                companyId: id,
                name: str(r.name),
                kind: str(r.kind) || "company",
                isCustomer: yes(r.isCustomer),
                isSupplier: yes(r.isSupplier),
                npwp: str(r.npwp) || null,
                email: str(r.email) || null,
                phone: str(r.phone) || null,
                street: str(r.street) || null,
                city: str(r.city) || null,
                province: str(r.province) || null,
                countryCode: str(r.countryCode) || "IDN",
                taxDocumentType: str(r.taxDocumentType) || "TIN",
                taxTrxCode: str(r.taxTrxCode) || "04",
                paymentTermId: terms.get(str(r.paymentTerm)) ?? null,
              },
              id,
            ),
          );
      for (const r of rows("Produk", code))
        if (!c.products.has(str(r.sku)))
          await attempt(`produk ${r.sku}`, () =>
            api.post(
              "/products",
              {
                companyId: id,
                sku: str(r.sku),
                name: str(r.name),
                productType: str(r.productType) || "storable",
                categoryId: catId.get(str(r.category)) ?? null,
                uomId: uoms.get(str(r.uom)) ?? uoms.get("Pcs"),
                salePrice: String(num(r.salePrice)),
                cost: String(num(r.cost)),
                costMethod: str(r.costMethod) || "average",
              },
              id,
            ),
          );
      const fresh = await refresh(code);
      const usd = rows("Produk", code).filter((r) => num(r.exportPriceUsd) > 0);
      if (usd.length) {
        const pls = await api.list("/pricelists", id);
        if (!pls.some((p) => p.name === "Ekspor USD"))
          await attempt(`daftar harga USD ${code}`, () =>
            api.post(
              "/pricelists",
              {
                companyId: id,
                name: "Ekspor USD",
                currencyCode: "USD",
                items: usd.map((r) => ({
                  productId: fresh.products.get(str(r.sku)),
                  compute: "fixed",
                  fixedPrice: String(num(r.exportPriceUsd)),
                })),
              },
              id,
            ),
          );
      }
      void hq;
    }
  });

  await stage("sdm", async () => {
    const leaveTypes = new Map((await api.list("/leave-types")).map((t) => [t.name, t.id]));
    void leaveTypes;
    for (const code of codes) {
      const id = company[code]!;
      api.company = id;
      const c = await refresh(code);
      const depts = await api.list("/departments");
      for (const r of rows("Departemen", code))
        if (!depts.some((d) => d.name === str(r.name)))
          await attempt(`departemen ${r.name}`, () => api.post("/departments", { name: str(r.name) }));
      const schedules = await api.list("/work-schedules");
      for (const r of rows("Jadwal Kerja", code))
        if (!schedules.some((s) => s.name === str(r.name)))
          await attempt(`jadwal ${r.name}`, () =>
            api.post("/work-schedules", {
              name: str(r.name),
              startTime: str(r.startTime),
              endTime: str(r.endTime),
              workDays: [1, 2, 3, 4, 5],
            }),
          );
      const cats = await api.list("/expense-categories");
      for (const r of rows("Kategori Klaim", code))
        if (!cats.some((x) => x.name === str(r.name)))
          await attempt(`kategori klaim ${r.name}`, () =>
            api.post("/expense-categories", {
              name: str(r.name),
              accountId: c.accounts.get(str(r.accountCode)),
              annualLimit: String(num(r.annualLimit)),
            }),
          );
      const importHr = async (key: string, sheet: string, data: Row[], extra: [string, string][] = []) => {
        for (const part of chunk(data, 2000)) {
          const res = await attempt(`impor ${key} ${code}`, () =>
            api.post(`/data-transfer/${key}/import`, { csv: csv(hrColumns(sheet, extra), part) }),
          );
          if (res && (res as any).errors?.length)
            failures.push(`impor ${key} ${code}: ${JSON.stringify((res as any).errors.slice(0, 3))}`);
        }
      };
      const newEmployees = rows("Karyawan", code).filter((r) => !c.employees.has(str(r.employeeNumber)));
      // Atasan diimpor lebih dulu agar kolom "No. Karyawan Atasan" bisa dirujuk.
      const ordered = [
        ...newEmployees.filter((r) => !str(r.managerNumber)),
        ...newEmployees.filter((r) => str(r.managerNumber)),
      ];
      if (ordered.length)
        await importHr(
          "employees",
          "Karyawan",
          ordered.map((r) => ({ ...r, managerNumber: "" })),
        );
      const after = await refresh(code);
      // Atasan & kepala departemen diisi setelah semua karyawan ada.
      for (const r of newEmployees.filter((x) => str(x.managerNumber)))
        await attempt(`atasan ${r.employeeNumber}`, () =>
          api.patch(`/employees/${after.employees.get(str(r.employeeNumber))}`, {
            managerId: after.employees.get(str(r.managerNumber)),
          }),
        );
      for (const d of await api.list("/departments")) {
        const head = rows("Departemen", code).find((r) => str(r.name) === d.name);
        const managerId = head && after.employees.get(str(head.managerNumber));
        if (managerId && d.managerId !== managerId)
          await attempt(`kepala ${d.name}`, () => api.patch(`/departments/${d.id}`, { managerId }));
      }
      if (newEmployees.length) {
        const numbers = new Set(newEmployees.map((r) => str(r.employeeNumber)));
        await importHr(
          "contracts",
          "Kontrak",
          rows("Kontrak", code)
            .filter((r) => numbers.has(str(r.employeeNumber)))
            .map((r) => ({ ...r, start: true })),
          [["start", "Mulai Berlaku"]],
        );
        await importHr(
          "family",
          "Keluarga",
          rows("Keluarga", code).filter((r) => numbers.has(str(r.employeeNumber))),
        );
        await importHr(
          "education",
          "Pendidikan",
          rows("Pendidikan", code).filter((r) => numbers.has(str(r.employeeNumber))),
        );
        await importHr(
          "leave-allocations",
          "Alokasi Cuti",
          rows("Alokasi Cuti", code).filter((r) => numbers.has(str(r.employeeNumber))),
        );
      }
      // Kenaikan upah tahunan lewat SK Penyesuaian upah (satu jalur perubahan upah), lalu karyawan yang keluar.
      const mine = await refresh(code);
      const applied = new Set(
        (await api.list("/employee-movements"))
          .filter((m) => m.kind === "wage_adjustment")
          .map((m) => `${m.employeeId}|${m.effectiveDate}`),
      );
      let raised = 0;
      for (const r of rows("Penyesuaian Upah", code)) {
        const employeeId = mine.employees.get(str(r.employeeNumber));
        if (!employeeId || applied.has(`${employeeId}|${str(r.effectiveDate)}`)) continue;
        await attempt(`upah ${r.employeeNumber} ${r.effectiveDate}`, async () => {
          const mv = await api.post("/employee-movements", {
            employeeId,
            kind: "wage_adjustment",
            effectiveDate: str(r.effectiveDate),
            newWage: String(num(r.newWage)),
            reason: str(r.reason),
          });
          await api.post(`/employee-movements/${mv.id}/apply`);
          raised++;
        });
      }
      log(`  ${code}: ${after.employees.size} karyawan, ${raised} SK kenaikan upah`);
    }
    api.company = null;
  });

  await stage("pengguna", async () => {
    const templates = await api.get<any>("/roles/templates").catch(() => []);
    const roles = await api.list("/roles");
    const roleFor = async (key: string) => {
      const map: Record<string, string[]> = {
        admin: ["admin"],
        dir: ["user"],
        fin: ["accountant", "cashier"],
        hr: ["hr_manager", "payroll"],
        sales: ["sales_manager"],
        wh: ["warehouse", "purchasing"],
        qc: ["quality_inspector"],
        ops: ["production_manager"],
      };
      const ids: string[] = [];
      for (const codeName of map[key] ?? ["user"]) {
        let role = roles.find((r) => r.code === codeName);
        const tpl = (Array.isArray(templates) ? templates : (templates.items ?? [])).find(
          (t: any) => t.code === codeName,
        );
        if (!role && tpl) {
          role = await attempt(`peran ${codeName}`, () =>
            api.post("/roles", {
              code: tpl.code,
              name: Array.isArray(tpl.name) ? tpl.name[0] : tpl.name,
              permissions: tpl.permissions,
            }),
          );
          if (role) roles.push(role);
        }
        if (role) ids.push(role.id);
      }
      return ids;
    };
    const users = await api.list("/users");
    const employeesOf = new Map<string, any[]>();
    for (const r of rows("Pengguna")) {
      const companyIds = str(r.company) === "*" ? Object.values(company) : [company[str(r.company)]!];
      const user =
        users.find((u) => u.email === str(r.email)) ??
        (await attempt(`pengguna ${r.email}`, async () =>
          api.post("/users", {
            name: str(r.name),
            email: str(r.email),
            password: str(r.password) || DEMO_PASSWORD,
            roleIds: await roleFor(str(r.role)),
            companyIds,
          }),
        ));
      // Akun kepala departemen ditautkan ke data karyawannya (sekali; tautan yang sudah ada tidak diubah).
      const number = str(r.employeeNumber);
      const companyId = company[str(r.company)];
      if (!user?.id || !number || !companyId) continue;
      if (!employeesOf.has(companyId))
        employeesOf.set(companyId, await api.list("/employees?active=all", companyId));
      const emp = employeesOf.get(companyId)!.find((e) => e.employeeNumber === number);
      if (!emp || emp.userId) continue;
      api.company = companyId;
      await attempt(`akun karyawan ${number}`, () => api.patch(`/employees/${emp.id}`, { userId: user.id }));
      emp.userId = user.id;
    }
    api.company = null;
  });

  await stage("saldo-awal", async () => {
    for (const code of codes) {
      const id = company[code]!;
      api.company = id;
      const c = await refresh(code);
      const stock = rows("Produk", code).filter(
        (r) => num(r.openingStock) > 0 && str(r.productType) !== "service",
      );
      // Saldo awal hanya sekali; bila sudah ada (409) stok awal juga dilewati agar stok berjalan tidak tertimpa.
      const posted = await api
        .post("/onboarding/opening-balance", {
          date: OPENING_DATE,
          lines: rows("Saldo Awal", code).map((r) => ({
            accountCode: str(r.accountCode),
            partnerId: str(r.partner) ? c.partners.get(str(r.partner)) : null,
            debit: String(num(r.debit)),
            credit: String(num(r.credit)),
            name: str(r.name),
          })),
        })
        .then(() => true)
        .catch((e) => {
          if (e instanceof ApiError && e.status === 409) return false;
          failures.push(`saldo awal ${code}: ${e.message}`);
          return false;
        });
      if (posted && stock.length)
        await attempt(`stok awal ${code}`, () =>
          api.post("/stock/adjustments", {
            locationId: c.warehouse.locationId,
            date: OPENING_DATE,
            reason: "Stok awal 1 Jan 2021",
            lines: stock.map((r) => ({
              productId: c.products.get(str(r.sku)),
              countedQty: String(num(r.openingStock)),
              unitCost: String(num(r.cost)),
            })),
          }),
        );
      const assets = await api.list("/assets");
      for (const r of rows("Aset Tetap", code)) {
        if (assets.some((a) => a.name === str(r.name))) continue;
        const a = await attempt(`aset ${r.name}`, () =>
          api.post("/assets", {
            name: str(r.name),
            acquisitionDate: str(r.acquisitionDate),
            firstDepreciationDate: str(r.firstDepreciationDate),
            cost: String(num(r.cost)),
            salvageValue: String(num(r.salvageValue)),
            usefulLifeMonths: num(r.usefulLifeMonths),
            assetAccountId: c.accounts.get(str(r.assetAccount)),
            depreciationAccountId: c.accounts.get(str(r.depreciationAccount)),
            expenseAccountId: c.accounts.get(str(r.expenseAccount)),
          }),
        );
        if (a) await attempt(`konfirmasi aset ${r.name}`, () => api.post(`/assets/${a.id}/confirm`));
      }
      for (const b of [...new Set(rows("Anggaran", code).map((r) => str(r.budget)))]) {
        const existing = await api.list("/budgets");
        if (existing.some((x) => x.name === b)) continue;
        const year = num(rows("Anggaran", code).find((r) => str(r.budget) === b)!.year) || 2026;
        await attempt(`anggaran ${b}`, () =>
          api.post("/budgets", {
            name: b,
            dateFrom: `${year}-01-01`,
            dateTo: `${year}-12-31`,
            lines: rows("Anggaran", code)
              .filter((r) => str(r.budget) === b)
              .map((r) => ({ accountId: c.accounts.get(str(r.accountCode)), amount: String(num(r.amount)) })),
          }),
        );
      }
    }
    api.company = null;
  });

  // Data master operasional yang dipakai transaksi: stasiun kerja & BOM (order produksi) serta titik kontrol mutu
  // (pemeriksaan dibuat otomatis saat barang diterima/diproduksi; tanpa karantina agar stok tetap tersedia).
  await stage("operasional", async () => {
    const categories = new Map((await api.list("/product-categories")).map((x) => [x.name, x.id]));
    for (const code of codes) {
      const a = api.as(company[code]!);
      const c = await refresh(code);
      const centers = await a.list("/work-centers");
      for (const [wc, name, rate] of WORK_CENTERS[code] ?? [])
        if (!centers.some((w) => w.code === wc)) {
          const w = await attempt(`stasiun kerja ${wc}`, () =>
            a.post("/work-centers", { code: wc, name, costPerHour: String(rate), capacityHoursPerDay: "16" }),
          );
          if (w) centers.push(w);
        }
      const centerId = new Map(centers.map((w) => [w.code, w.id]));
      const boms = await a.list("/boms");
      for (const b of BOMS[code] ?? []) {
        const productId = c.products.get(b.sku);
        if (!productId || boms.some((x) => x.productId === productId)) continue;
        await attempt(`BOM ${b.sku}`, () =>
          a.post("/boms", {
            productId,
            quantity: "100",
            lines: b.lines.map(([sku, qty]) => ({ productId: c.products.get(sku), quantity: String(qty) })),
            operations: b.ops.map(([wc, name, minutes]) => ({
              name,
              workCenterId: centerId.get(wc),
              minutes: String(minutes),
            })),
          }),
        );
      }
      const points = await a.list("/quality-points");
      for (const qp of QUALITY_POINTS[code] ?? [])
        if (!points.some((x) => x.name === qp.name))
          await attempt(`titik mutu ${qp.name}`, () =>
            a.post("/quality-points", {
              name: qp.name,
              trigger: qp.trigger,
              categoryId: categories.get(qp.category) ?? null,
              sampling: "all",
              items: qp.items.map((i) => ({
                label: i.label,
                kind: i.kind,
                min: i.min ?? null,
                max: i.max ?? null,
                unit: i.unit ?? null,
                photo: false,
              })),
              quarantine: false,
              active: true,
            }),
          );
    }
  });

  await stage("transaksi", async () => {
    // Pesanan yang sudah ada: dilewati bila tuntas, dilanjutkan bila terpotong (mis. pemuatan berhenti di tengah).
    const existing = new Map<string, { id: string; state: string; billed: string }>();
    for (const code of codes) {
      for (const o of await api.list("/sale-orders", company[code]))
        if (o.clientOrderRef)
          existing.set(o.clientOrderRef, { id: o.id, state: o.state, billed: o.invoiceStatus });
      for (const o of await api.list("/purchase-orders", company[code]))
        if (o.partnerRef) existing.set(o.partnerRef, { id: o.id, state: o.state, billed: o.billStatus });
      if (BOMS[code])
        for (const o of await api.list("/production-orders", company[code]))
          if (o.origin) existing.set(o.origin, { id: o.id, state: o.state, billed: "invoiced" });
      await refresh(code);
    }
    const pricelists: Record<string, Map<string, string>> = {};
    for (const code of codes)
      pricelists[code] = new Map((await api.list("/pricelists", company[code])).map((p) => [p.name, p.id]));
    const lines = (sheet: string) => {
      const m = new Map<string, Row[]>();
      for (const r of rows(sheet))
        m.set(`${r.company}|${r.orderNo}`, [...(m.get(`${r.company}|${r.orderNo}`) ?? []), r]);
      return m;
    };
    const soLines = lines("Penjualan - Baris");
    const poLines = lines("Pembelian - Baris");
    // Urutan per tanggal: penerimaan pembelian, lalu produksi, lalu penjualan (stok bahan & barang jadi tersedia).
    const rank = { PO: 0, MO: 1, SO: 2 } as const;
    const events = [
      ...rows("Penjualan").map((r) => ({ kind: "SO" as const, r })),
      ...rows("Pembelian").map((r) => ({ kind: "PO" as const, r })),
      ...rows("Produksi").map((r) => ({
        kind: "MO" as const,
        r: { ...r, dateOrder: r.date ?? null } as Row,
      })),
    ]
      .filter((e) => !UNTIL || str(e.r.dateOrder).slice(0, 7) <= UNTIL)
      .sort((a, b) => str(a.r.dateOrder).localeCompare(str(b.r.dateOrder)) || rank[a.kind] - rank[b.kind]);
    let n = 0;
    // Tiap perusahaan dimuat paralel; di dalam satu perusahaan berurutan menurut tanggal (stok & valuasi benar).
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const c = ctx[code]!;
        for (const { kind, r } of events.filter((e) => str(e.r.company) === code)) {
          const ref = str(r.orderNo);
          const found = existing.get(ref);
          if (kind === "MO") {
            if (found?.state === "done") continue;
            await attempt(ref, async () => {
              let mo: any = found
                ? await a.get(`/production-orders/${found.id}`)
                : await a.post("/production-orders", {
                    productId: c.products.get(str(r.sku)),
                    quantity: String(num(r.quantity)),
                    datePlanned: str(r.date),
                    origin: ref,
                    warehouseId: c.warehouse.id,
                  });
              if (mo.state === "draft") mo = await a.post(`/production-orders/${mo.id}/confirm`);
              for (const op of mo.operations ?? []) {
                if (op.state === "done") continue;
                if (op.state === "pending")
                  await a.post(`/production-orders/${mo.id}/operations/${op.id}`, { action: "start" });
                // Menit aktual ±10% dari rencana (deterministik dari nomor order).
                const jitter = 0.9 + ((ref.charCodeAt(ref.length - 1) + op.sequence) % 21) / 100;
                await a.post(`/production-orders/${mo.id}/operations/${op.id}`, {
                  action: "finish",
                  actualMinutes: (Number(op.plannedMinutes) * jitter).toFixed(2),
                });
              }
              await a.post(`/production-orders/${mo.id}/produce`, { date: str(r.date) });
            });
            continue;
          }
          const unfinished =
            found &&
            (["draft", "sent", "to_approve"].includes(found.state) ||
              (str(r.invoiceDate) && found.billed !== "invoiced"));
          if (found && !unfinished) continue;
          const partnerId = c.partners.get(str(r.partner));
          if (!partnerId) {
            failures.push(`${ref}: partner ${r.partner} tidak ditemukan`);
            continue;
          }
          await attempt(ref, async () => {
            const items = (kind === "SO" ? soLines : poLines).get(`${code}|${ref}`) ?? [];
            const orderLines = items.map((l) => ({
              productId: c.products.get(str(l.sku)),
              quantity: String(num(l.quantity)),
            }));
            let order: any;
            const path = kind === "SO" ? "sale-orders" : "purchase-orders";
            if (found) {
              order = await a.get(`/${path}/${found.id}`);
              if (order.state === "draft" || order.state === "sent")
                order = await a.post(`/${path}/${order.id}/confirm`);
              if (order.state === "to_approve") order = await a.post(`/${path}/${order.id}/approve`);
            } else if (kind === "SO") {
              order = await a.post("/sale-orders", {
                partnerId,
                dateOrder: str(r.dateOrder),
                clientOrderRef: ref,
                pricelistId: str(r.pricelist) ? pricelists[code]!.get(str(r.pricelist)) : null,
                warehouseId: c.warehouse.id,
                lines: orderLines,
              });
              order = await a.post(`/sale-orders/${order.id}/confirm`);
            } else {
              order = await a.post("/purchase-orders", {
                partnerId,
                partnerRef: ref,
                dateOrder: str(r.dateOrder),
                warehouseId: c.warehouse.id,
                lines: orderLines,
              });
              order = await a.post(`/purchase-orders/${order.id}/confirm`);
              if (order.state === "to_approve") order = await a.post(`/purchase-orders/${order.id}/approve`);
            }
            if (str(r.deliveryDate))
              for (const p of order.pickings ?? [])
                if (p.state !== "done" && p.state !== "cancel")
                  await a.post(`/pickings/${p.id}/validate`, { date: str(r.deliveryDate) });
            if (!str(r.invoiceDate)) return;
            const prior = (order.invoices ?? order.bills ?? []).find((m: any) => m.state !== "cancel");
            const moveId: string =
              prior?.id ??
              (kind === "SO"
                ? await a.post(`/sale-orders/${order.id}/invoice`, {
                    method: "regular",
                    date: str(r.invoiceDate),
                  })
                : await a.post(`/purchase-orders/${order.id}/bill`, { date: str(r.invoiceDate) })
              ).moveId;
            if (!prior || prior.state === "draft") await a.post(`/moves/${moveId}/post`);
            if (!str(r.paymentDate)) return;
            const move = await a.get(`/moves/${moveId}`);
            if (move.paymentState === "paid" || move.paymentState === "in_payment") return;
            await a.post("/payments", {
              paymentType: kind === "SO" ? "inbound" : "outbound",
              partnerId,
              journalId: c.journals.BNK1,
              amount: move.amountTotal,
              currencyCode: move.currencyCode,
              date: str(r.paymentDate),
              memo: ref,
              moveIds: [moveId],
            });
          });
          if (++n % 250 === 0) log(`  ${n} pesanan`);
        }
      }),
    );
    // Sisi pembeli transaksi antar-perusahaan.
    for (const r of rows("Tagihan Antar-Perusahaan")) {
      const code = str(r.company);
      const c = ctx[code]!;
      api.company = company[code]!;
      const partnerId = c.partners.get(str(r.vendor));
      const existing = await api.list(`/moves?moveType=in_invoice&q=${encodeURIComponent(str(r.ref))}`);
      if (existing.some((m) => m.ref === str(r.ref))) continue;
      await attempt(`tagihan IC ${r.ref}`, async () => {
        const move = await api.post("/moves", {
          moveType: "in_invoice",
          partnerId,
          date: str(r.date),
          ref: str(r.ref),
          lines: [
            {
              accountId: c.accounts.get(str(r.accountCode)),
              name: str(r.description).slice(0, 500),
              quantity: "1",
              priceUnit: String(num(r.amount)),
              taxIds: c.taxes.purchase ? [c.taxes.purchase] : [],
            },
          ],
        });
        await api.post(`/moves/${move.id}/post`);
        if (str(r.paymentDate)) {
          const full = await api.get(`/moves/${move.id}`);
          await api.post("/payments", {
            paymentType: "outbound",
            partnerId,
            journalId: c.journals.BNK1,
            amount: full.amountTotal,
            date: str(r.paymentDate),
            memo: str(r.ref),
            moveIds: [move.id],
          });
        }
      });
    }
    // Penyusutan aset tiap akhir bulan Jan 2021 – Okt 2026.
    await Promise.all(
      codes.map(async (code) => {
        for (const period of PERIODS)
          await attempt(`penyusutan ${code} ${period}`, () =>
            api.post("/assets/depreciate", { date: monthEnd(period) }, company[code]),
          );
      }),
    );
    api.company = null;
  });

  await stage("kehadiran", async () => {
    const leaveTypes = new Map((await api.list("/leave-types")).map((t) => [t.name, t.id]));
    // Tiap perusahaan dimuat paralel (data karyawan tidak saling bergantung antar-perusahaan).
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const c = await refresh(code);
        for (const year of YEARS) {
          const data = rows("Absensi", code).filter((r) => str(r.date).startsWith(String(year)));
          for (const part of chunk(data, 3000))
            await attempt(`absensi ${code} ${year}`, () =>
              a.post("/data-transfer/attendance/import", { csv: csv(hrColumns("Absensi"), part) }),
            );
        }
        const leaves = await a.list("/leaves");
        let n = 0;
        for (const r of rows("Pengajuan Cuti", code)) {
          const employeeId = c.employees.get(str(r.employeeNumber));
          const prior = leaves.find((l) => l.employeeId === employeeId && l.dateFrom === str(r.dateFrom));
          // Sudah ada: lanjutkan persetujuan bila belum diputuskan (mis. pemuatan sebelumnya terhenti).
          if (prior && (prior.state !== "confirm" || str(r.state) !== "Disetujui")) continue;
          await attempt(`cuti ${r.employeeNumber} ${r.dateFrom}`, async () => {
            const attachment = /sakit/i.test(str(r.leaveType))
              ? { name: "surat-keterangan-dokter.pdf", type: "application/pdf", data: DOCTOR_NOTE }
              : null;
            let leave =
              prior ??
              (await a.post("/leaves", {
                employeeId,
                leaveTypeId: leaveTypes.get(str(r.leaveType)),
                dateFrom: str(r.dateFrom),
                dateTo: str(r.dateTo),
                reason: str(r.reason),
                attachment,
              }));
            for (let i = 0; i < 4 && leave.state !== "approved" && str(r.state) === "Disetujui"; i++)
              leave = await a.post(`/leaves/${leave.id}/approve`, {});
          });
          if (++n % 500 === 0) log(`  ${code}: ${n} cuti`);
        }
        for (const part of chunk(rows("Lembur", code), 3000))
          await attempt(`lembur ${code}`, () =>
            a.post("/data-transfer/overtimes/import", { csv: csv(hrColumns("Lembur"), part) }),
          );
        for (const o of (await a.list("/overtimes")).filter((x) => x.state === "confirm"))
          await attempt(`setujui lembur ${o.id}`, async () => {
            for (let i = 0; i < 4; i++) {
              const r = await a.post(`/approvals/overtime/${o.id}/approve`, {});
              if ((r.state ?? r.overtime?.state) !== "confirm") break;
            }
          });
        const cats = new Map((await a.list("/expense-categories")).map((x) => [x.name, x.id]));
        const claims = await a.list("/expense-claims");
        for (const r of rows("Klaim Biaya", code)) {
          const employeeId = c.employees.get(str(r.employeeNumber));
          const prior = claims.find((x) => x.employeeId === employeeId && x.date === str(r.date));
          if (prior && prior.state !== "draft" && prior.state !== "confirm") continue;
          await attempt(`klaim ${r.employeeNumber} ${r.date}`, async () => {
            let claim =
              prior ??
              (await a.post("/expense-claims", {
                employeeId,
                date: str(r.date),
                description: str(r.description),
                payMethod: str(r.payMethod) || "payslip",
                lines: [
                  {
                    categoryId: cats.get(str(r.category)),
                    date: str(r.date),
                    amount: String(num(r.amount)),
                    note: str(r.description),
                  },
                ],
              }));
            if (claim.state === "draft") claim = await a.post(`/expense-claims/${claim.id}/submit`);
            for (let i = 0; i < 4 && claim.state !== "approved"; i++)
              claim = await a.post(`/expense-claims/${claim.id}/approve`, {});
          });
        }
        const loans = await a.list("/employee-loans");
        for (const r of rows("Pinjaman Karyawan", code)) {
          const employeeId = c.employees.get(str(r.employeeNumber));
          if (
            loans.some(
              (l) =>
                l.employeeId === employeeId && l.name === str(r.name) && l.startPeriod === str(r.startPeriod),
            )
          )
            continue;
          await attempt(`pinjaman ${r.employeeNumber} ${r.startPeriod}`, async () => {
            const loan = await a.post("/employee-loans", {
              employeeId,
              name: str(r.name),
              principal: String(num(r.principal)),
              installment: String(num(r.installment)),
              startPeriod: str(r.startPeriod),
            });
            await a.post(`/employee-loans/${loan.id}/disburse`, {
              journalId: c.journals.BNK1,
              date: str(r.disburseDate),
            });
          });
        }
        for (const year of YEARS) {
          const budget = rows("Anggaran Tenaga Kerja", code).filter((r) => num(r.year) === year);
          if (budget.length)
            await attempt(`anggaran tenaga kerja ${code} ${year}`, () =>
              a.post(`/manpower-budgets/import?year=${year}`, {
                csv: csv(
                  [
                    ["department", "Departemen"],
                    ["month", "Bulan"],
                    ["headcount", "Headcount"],
                    ["cost", "Biaya"],
                  ],
                  budget,
                ),
              }),
            );
        }
        log(`  ${code}: kehadiran, cuti, lembur, klaim & pinjaman selesai`);
      }),
    );
  });

  // Karyawan keluar diproses setelah cuti & klaimnya disetujui (pengajuan karyawan yang sudah keluar tidak bisa
  // diputuskan) dan sebelum payroll (gaji bulan terakhir dihitung prorata sampai tanggal keluar).
  await stage("karyawan-keluar", async () => {
    for (const code of codes) {
      const a = api.as(company[code]!);
      const c = await refresh(code);
      let n = 0;
      for (const r of rows("Karyawan Keluar", code)) {
        const employeeId = c.employees.get(str(r.employeeNumber));
        if (!employeeId) continue;
        const running = (await a.list(`/contracts?employeeId=${employeeId}`)).find(
          (x) => x.state === "running",
        );
        if (!running) continue;
        await attempt(`keluar ${r.employeeNumber}`, () =>
          a.post(`/contracts/${running.id}/close`, {
            dateEnd: str(r.resignDate),
            exit: true,
            resignReason: str(r.reason) || "resign",
            resignNote: str(r.note) || null,
            startChecklist: false,
          }),
        );
        n++;
      }
      log(`  ${code}: ${n} karyawan keluar`);
    }
  });

  await stage("payroll", async () => {
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const c = await refresh(code);
        const runs = await a.list("/payroll-runs");
        for (const r of rows("Payroll", code)) {
          if (
            runs.some(
              (x) =>
                String(x.periodStart ?? x.period ?? "").startsWith(str(r.period)) && x.kind !== "correction",
            )
          )
            continue;
          await attempt(`payroll ${code} ${r.period}`, async () => {
            const run = await a.post("/payroll-runs", {
              period: str(r.period),
              paymentDate: str(r.paymentDate),
              name: str(r.name),
            });
            await a.post(`/payroll-runs/${run.id}/compute`);
            // THR keagamaan dihitung di payroll terakhir sebelum hari raya, sebelum posting.
            const thr = rows("THR", code).find((x) => str(x.period) === str(r.period));
            if (thr)
              await a.post(`/payroll-runs/${run.id}/thr`, {
                holidayDate: str(thr.holidayDate),
                holiday: str(thr.holiday),
              });
            if (yes(r.post)) await a.post(`/payroll-runs/${run.id}/post`);
            if (yes(r.pay))
              await a.post(`/payroll-runs/${run.id}/pay`, {
                journalId: c.journals.BNK1,
                date: str(r.paymentDate),
              });
          });
          if (str(r.period).endsWith("-12")) log(`  ${code}: payroll s.d. ${r.period}`);
        }
        log(`  ${code}: payroll selesai`);
      }),
    );
  });

  await stage("crm-rekrutmen-armada", async () => {
    const stages = new Map((await api.list("/crm-stages")).map((s) => [s.name, s.id]));
    const models = new Map<string, string>();
    const makers = await api.list("/fleet-manufacturers").catch(() => [] as any[]);
    const fleetModels = await api.list("/fleet-models").catch(() => [] as any[]);
    for (const r of rows("Armada - Model")) {
      let maker = makers.find((x) => x.name === str(r.manufacturer));
      if (!maker) {
        maker = await attempt(`merek ${r.manufacturer}`, () =>
          api.post("/fleet-manufacturers", { name: str(r.manufacturer) }),
        );
        if (maker) makers.push(maker);
      }
      let model_ = fleetModels.find((x) => x.name === str(r.model));
      if (!model_ && maker)
        model_ = await attempt(`model ${r.model}`, () =>
          api.post("/fleet-models", {
            manufacturerId: maker.id,
            name: str(r.model),
            category: str(r.category),
          }),
        );
      if (model_) models.set(str(r.model), model_.id);
    }
    for (const code of codes) {
      const id = company[code]!;
      api.company = id;
      const c = await refresh(code);
      const leads = await api.list("/leads");
      for (const r of rows("Prospek CRM", code))
        if (!leads.some((l) => l.name === str(r.name)))
          await attempt(`lead ${r.name}`, async () => {
            const won = str(r.stage) === "Menang";
            const lost = str(r.stage) === "Kalah";
            const lead = await api.post("/leads", {
              leadType: "opportunity",
              name: str(r.name),
              partnerName: str(r.partnerName),
              contactName: str(r.contactName),
              email: str(r.email) || null,
              phone: str(r.phone),
              stageId: stages.get(won ? "Negosiasi" : lost ? "Proposal" : str(r.stage)),
              userId: null,
              expectedRevenue: String(num(r.expectedRevenue)),
              expectedClose: str(r.expectedClose),
              source: str(r.source) || null,
            });
            if (won) await api.post(`/leads/${lead.id}/won`, {});
            if (lost)
              await api.post(`/leads/${lead.id}/lost`, { lostNote: "Pelanggan memilih penawaran lain" });
          });
      const openings = await api.list("/job-openings");
      const jobs = new Map((await api.list("/job-positions")).map((j) => [j.name, j.id]));
      const depts = new Map((await api.list("/departments")).map((d) => [d.name, d.id]));
      for (const r of rows("Lowongan", code))
        if (!openings.some((o) => o.name === str(r.name))) {
          const o = await attempt(`lowongan ${r.name}`, () =>
            api.post("/job-openings", {
              name: str(r.name),
              jobId: jobs.get(str(r.job)),
              departmentId: depts.get(str(r.department)),
              quota: num(r.quota) || 1,
              dateOpen: str(r.dateOpen),
              targetDate: str(r.targetDate),
              wageMin: String(num(r.wageMin)),
              wageMax: String(num(r.wageMax)),
            }),
          );
          if (o) openings.push(o);
        }
      const applicants = await api.list("/applicants");
      for (const r of rows("Pelamar", code)) {
        const opening = openings.find((o) => o.name === str(r.opening));
        if (!opening || applicants.some((a) => a.name === str(r.name) && a.openingId === opening.id))
          continue;
        await attempt(`pelamar ${r.name}`, async () => {
          const a = await api.post("/applicants", {
            openingId: opening.id,
            name: str(r.name),
            email: str(r.email) || null,
            phone: str(r.phone),
            source: str(r.source) || "other",
            expectedWage: String(num(r.expectedWage)),
            consent: yes(r.consent),
            consentSource: "form",
          });
          for (const stage_ of ["screening", "interview", "offer"]) {
            if (stage_ === "screening" && str(r.stage) === "new") break;
            await api.post(`/applicants/${a.id}/stage`, { stage: stage_ });
            if (stage_ === str(r.stage)) break;
          }
        });
      }
      const vehicles = await api.list("/fleet-vehicles");
      for (const r of rows("Armada - Kendaraan", code))
        if (!vehicles.some((v) => v.licensePlate === str(r.licensePlate)))
          await attempt(`kendaraan ${r.licensePlate}`, () =>
            api.post("/fleet-vehicles", {
              licensePlate: str(r.licensePlate),
              modelId: models.get(str(r.model)),
              modelYear: num(r.modelYear),
              color: str(r.color),
              driverEmployeeId: c.employees.get(str(r.driver)) ?? null,
              purchaseValue: String(num(r.purchaseValue)),
              stnkExpiry: str(r.stnkExpiry),
              taxDueDate: str(r.taxDueDate),
              registrationDate: `${num(r.modelYear)}-03-01`,
            }),
          );
    }
    api.company = null;
  });

  // Pemeriksaan mutu yang dibuat saat penerimaan/produksi: hasil diisi & diputuskan. Sebagian kecil terima bersyarat
  // dengan NCR (nilai di luar batas). Deterministik dari nomor pemeriksaan.
  await stage("mutu", async () => {
    await Promise.all(
      codes
        .filter((code) => QUALITY_POINTS[code])
        .map(async (code) => {
          const a = api.as(company[code]!);
          let n = 0;
          for (const qc of await a.list("/quality-checks?state=pending")) {
            const seed = [...str(qc.name)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 1000, 7);
            const flawed = seed < 60;
            await attempt(`mutu ${qc.name}`, async () => {
              const detail = await a.get(`/quality-checks/${qc.id}`);
              const results = (detail.results ?? []).map((item: any, i: number) => {
                if (item.kind === "pass_fail")
                  return { value: flawed && i === 0 ? "fail" : "pass", note: null };
                const lo = Number(item.min ?? 0);
                const hi = Number(item.max ?? lo + 10);
                const ok = lo + ((hi - lo) * (20 + (seed % 60))) / 100;
                return { value: (flawed ? hi + 1.5 : ok).toFixed(1), note: flawed ? "Di luar batas" : null };
              });
              await a.put(`/quality-checks/${qc.id}/results`, { results });
              await a.post(`/quality-checks/${qc.id}/decide`, {
                decision: flawed ? "conditional" : "accept",
                note: flawed ? "Diterima bersyarat: dipakai setelah sortir ulang" : null,
              });
              if (flawed && seed % 3 === 0)
                await a.post("/quality-alerts", {
                  title: `Ketidaksesuaian ${detail.productName ?? ""} (${qc.name})`.slice(0, 200),
                  description: "Hasil pemeriksaan di luar batas spesifikasi.",
                  rootCause: "Pengeringan/penanganan pasca panen belum optimal di pemasok.",
                  correctiveAction: "Sortir ulang & umpan balik ke pemasok; pengawasan diperketat.",
                });
            });
            n++;
          }
          log(`  ${code}: ${n} pemeriksaan mutu diputuskan`);
        }),
    );
  });

  // Peralatan, tim & rencana perawatan; permintaan preventif sesuai jadwal & korektif, diselesaikan per tanggalnya.
  await stage("maintenance", async () => {
    await Promise.all(
      codes
        .filter((code) => EQUIPMENT[code]?.length)
        .map(async (code) => {
          const a = api.as(company[code]!);
          const teams = await a.list("/maintenance-teams");
          const team =
            teams.find((t) => t.name === "Tim Teknik & Perawatan") ??
            (await a.post("/maintenance-teams", { name: "Tim Teknik & Perawatan" }));
          const assets = new Map((await a.list("/assets")).map((x) => [x.name, x.id]));
          const centers = new Map((await a.list("/work-centers")).map((x) => [x.code, x.id]));
          const equipment = await a.list("/equipment");
          for (const eq of EQUIPMENT[code]!)
            if (!equipment.some((x) => x.code === eq.code)) {
              const created = await attempt(`peralatan ${eq.code}`, () =>
                a.post("/equipment", {
                  code: eq.code,
                  name: eq.name,
                  category: eq.category,
                  assetId: eq.asset ? (assets.get(eq.asset) ?? null) : null,
                  workCenterId: eq.workCenter ? (centers.get(eq.workCenter) ?? null) : null,
                  teamId: team.id,
                  criticality: eq.criticality,
                }),
              );
              if (!created) continue;
              equipment.push(created);
              await attempt(`rencana ${eq.code}`, () =>
                a.post("/maintenance-plans", {
                  equipmentId: created.id,
                  name: eq.plan.name,
                  intervalDays: eq.plan.intervalDays,
                  startDate: "2021-01-01",
                  tasks: eq.plan.tasks.map((label) => ({ label })),
                  durationHours: String(eq.plan.hours),
                  teamId: team.id,
                }),
              );
            }
          const equipmentId = new Map(equipment.map((x) => [x.code, x.id]));
          const tasks = new Map(EQUIPMENT[code]!.map((e) => [e.code, e.plan.tasks]));
          const done = new Set(
            (await a.list("/maintenance-requests")).map(
              (x) => `${x.equipmentId}|${x.scheduledDate}|${x.title}`,
            ),
          );
          let n = 0;
          for (const r of rows("Maintenance", code)) {
            const id = equipmentId.get(str(r.equipment));
            if (!id || done.has(`${id}|${str(r.scheduledDate)}|${str(r.title)}`)) continue;
            const preventive = str(r.kind) === "preventive";
            await attempt(`perawatan ${r.equipment} ${r.scheduledDate}`, async () => {
              const req = await a.post("/maintenance-requests", {
                equipmentId: id,
                kind: str(r.kind),
                title: str(r.title),
                priority: str(r.priority) || "normal",
                teamId: team.id,
                scheduledDate: str(r.scheduledDate),
                breakdownAt: str(r.breakdownAt) || null,
                vendorCost: String(num(r.cost)),
                laborHours: String(num(r.hours)),
                checklist: preventive
                  ? tasks.get(str(r.equipment))!.map((label) => ({ label, done: false }))
                  : [],
              });
              // Tanpa "mulai": waktu mulai = waktu selesai yang tercatat (tanggal historis).
              await a.post(`/maintenance-requests/${req.id}/done`, {
                finishedAt: str(r.finishedAt),
                resolution: str(r.resolution),
                laborHours: String(num(r.hours)),
                checklist: preventive
                  ? tasks.get(str(r.equipment))!.map((label) => ({ label, done: true }))
                  : undefined,
              });
            });
            n++;
          }
          log(`  ${code}: ${n} permintaan perawatan`);
        }),
    );
  });

  // Servis berkala/perbaikan & pembacaan odometer kendaraan, berurutan menurut tanggal per kendaraan.
  await stage("armada-servis", async () => {
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        // Jenis servis berlaku per perusahaan.
        const types = await a.list("/fleet-service-types");
        for (const [name] of FLEET_SERVICE_TYPES)
          if (!types.some((t) => t.name === name)) {
            const t = await attempt(`jenis servis ${code} ${name}`, () =>
              a.post("/fleet-service-types", { name, category: "service" }),
            );
            if (t) types.push(t);
          }
        const typeId = new Map(types.map((t) => [t.name, t.id]));
        const vehicles = new Map((await a.list("/fleet-vehicles")).map((v) => [v.licensePlate, v.id]));
        const existing = new Set(
          (await a.list("/fleet-services")).map((x) => `${x.vehicleId}|${x.date}|${x.serviceTypeId}`),
        );
        const events = [
          ...rows("Armada - Odometer", code).map((r) => ({ kind: "km" as const, r })),
          ...rows("Armada - Servis", code).map((r) => ({ kind: "servis" as const, r })),
        ].sort((x, y) => str(x.r.date).localeCompare(str(y.r.date)));
        const readings = new Map<string, Set<string>>();
        let n = 0;
        for (const { kind, r } of events) {
          const vehicleId = vehicles.get(str(r.licensePlate));
          if (!vehicleId) continue;
          if (!readings.has(vehicleId))
            readings.set(
              vehicleId,
              new Set((await a.list(`/fleet/vehicles/${vehicleId}/odometers`)).map((o) => o.date)),
            );
          if (kind === "km") {
            if (readings.get(vehicleId)!.has(str(r.date))) continue;
            await attempt(`odometer ${r.licensePlate} ${r.date}`, () =>
              a.post(`/fleet/vehicles/${vehicleId}/odometers`, { date: str(r.date), value: num(r.value) }),
            );
            continue;
          }
          const serviceTypeId = typeId.get(str(r.serviceType));
          if (existing.has(`${vehicleId}|${str(r.date)}|${serviceTypeId}`)) continue;
          await attempt(`servis ${r.licensePlate} ${r.date}`, () =>
            a.post("/fleet-services", {
              vehicleId,
              serviceTypeId,
              date: str(r.date),
              odometer: num(r.odometer),
              cost: String(num(r.cost)),
              description: str(r.description),
              state: "done",
            }),
          );
          n++;
        }
        log(`  ${code}: ${n} servis kendaraan`);
      }),
    );
  });

  // Tiket layanan pelanggan dengan waktu diterima, balasan & selesai sesuai tanggal aslinya.
  await stage("layanan", async () => {
    await Promise.all(
      codes
        .filter((code) => rows("Tiket Layanan", code).length)
        .map(async (code) => {
          const a = api.as(company[code]!);
          const c = await refresh(code);
          const existing = new Set(
            (await a.list("/support/tickets")).map(
              (t) => `${new Date(t.createdAt).toISOString()}|${t.subject}`,
            ),
          );
          let n = 0;
          for (const r of rows("Tiket Layanan", code)) {
            if (existing.has(`${str(r.receivedAt)}|${str(r.subject)}`)) continue;
            await attempt(`tiket ${code} ${r.receivedAt}`, async () => {
              const t = await a.post("/support/tickets", {
                subject: str(r.subject),
                partnerId: c.partners.get(str(r.partner)) ?? null,
                category: str(r.category),
                channel: str(r.channel) || "phone",
                priority: str(r.priority) || "normal",
                receivedAt: str(r.receivedAt),
              });
              await a.post(`/support/tickets/${t.id}/messages`, {
                kind: "public",
                body: str(r.reply),
                sentAt: str(r.repliedAt),
                status: str(r.resolvedAt) && str(r.resolvedAt) === str(r.repliedAt) ? "resolved" : "pending",
              });
              if (str(r.resolvedAt) && str(r.resolvedAt) !== str(r.repliedAt))
                await a.post(`/support/tickets/${t.id}/messages`, {
                  kind: "internal",
                  body: "Pelanggan mengonfirmasi masalah selesai.",
                  sentAt: str(r.resolvedAt),
                  status: "resolved",
                });
            });
            n++;
          }
          log(`  ${code}: ${n} tiket layanan`);
        }),
    );
  });

  // Faktur pajak keluaran tiap masa dari faktur penjualan; bukti potong PPh 21 bulanan (sejak 2025) & A1 tahunan.
  // Nomor faktur/bukti potong fiktif berurutan (seolah sudah disetujui di Coretax).
  await stage("pajak", async () => {
    // Partner anggota grup (dibuat otomatis untuk transaksi antar-perusahaan) dilengkapi alamat & NPWP dari data
    // perusahaan: faktur pajak mewajibkan alamat pembeli.
    const group = rows("Perusahaan");
    for (const code of codes) {
      const a = api.as(company[code]!);
      for (const p of await a.list("/partners")) {
        const co = group.find((g) => str(g.name) === p.name);
        if (!co || p.street) continue;
        await attempt(`alamat partner ${p.name}`, () =>
          a.patch(`/partners/${p.id}`, {
            street: str(co.street),
            city: str(co.city),
            province: str(co.province),
            postalCode: str(co.postalCode) || null,
            npwp: str(co.npwp) || p.npwp || null,
          }),
        );
      }
    }
    await Promise.all(
      codes.map(async (code, ci) => {
        const a = api.as(company[code]!);
        // Nomor fiktif dari id dokumen: unik & tetap sama bila tahap dijalankan ulang.
        const number = (prefix: string, period: string, id: string) =>
          `${prefix}${ci + 1}${period.slice(2, 4)}${id.replace(/-/g, "").slice(0, 10).toUpperCase()}`;
        let invoices = 0;
        let slips = 0;
        for (const period of PERIODS) {
          const [year, month] = period.split("-").map(Number) as [number, number];
          const res = await attempt(`faktur pajak ${code} ${period}`, () =>
            a.post("/tax-invoices/generate", { year, month }),
          );
          for (const id of res?.ids ?? [])
            if (
              await attempt(`setujui faktur ${code} ${period}`, () =>
                a.post(`/tax-invoices/${id}/approve`, { number: number("04002", period, id) }),
              )
            )
              invoices++;
          const kinds = [
            ...(period >= "2025-01" ? ["bpmp"] : []),
            ...(period.endsWith("-12") && period < "2026" ? ["bpa1"] : []),
          ];
          for (const kind of kinds) {
            const gen = await attempt(`bukti potong ${kind} ${code} ${period}`, () =>
              a.post("/withholding-slips/generate", { kind, year, month }),
            );
            for (const id of gen?.ids ?? [])
              if (
                await attempt(`setujui bukti potong ${code} ${period}`, () =>
                  a.post(`/withholding-slips/${id}/approve`, {
                    number: number(kind === "bpa1" ? "A1" : "BP", period, id),
                  }),
                )
              )
                slips++;
          }
        }
        log(`  ${code}: ${invoices} faktur pajak, ${slips} bukti potong`);
      }),
    );
  });

  // Rekening koran bulanan (biaya admin, bunga & pajak bunga) diimpor lalu direkonsiliasi ke akun beban/pendapatan.
  await stage("rekening-koran", async () => {
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const c = await refresh(code);
        const done = new Set((await a.list("/bank-statements")).map((x) => x.name));
        let n = 0;
        for (const period of PERIODS) {
          const name = `Rekening koran ${period}`;
          if (done.has(name)) continue;
          const lines = rows("Rekening Koran", code).filter((r) => str(r.period) === period);
          if (!lines.length) continue;
          await attempt(`rekening koran ${code} ${period}`, async () => {
            const statement = await a.post("/bank-statements/import", {
              journalId: c.journals.BNK1,
              name,
              csv: csv(
                [
                  ["date", "Tanggal"],
                  ["description", "Keterangan"],
                  ["amount", "Jumlah"],
                ],
                lines,
              ),
              mapping: {
                date: "Tanggal",
                description: "Keterangan",
                amount: "Jumlah",
                dateFormat: "YYYY-MM-DD",
                decimal: ".",
              },
            });
            for (const [i, line] of (statement.lines ?? []).entries()) {
              const kind = str(lines[i]?.kind);
              await a.post(`/bank-statement-lines/${line.id}/reconcile`, {
                accountId: c.accounts.get(kind === "interest" ? "4-9200" : "7-1000"),
                label: str(lines[i]?.description),
              });
            }
            n++;
          });
        }
        log(`  ${code}: ${n} rekening koran`);
      }),
    );
  });

  // Penilaian kinerja tahunan (dinilai HR → kalibrasi → siklus ditutup), sasaran departemen, pelatihan & peserta.
  await stage("kinerja", async () => {
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const c = await refresh(code);
        const templates = await a.list("/appraisal-templates");
        const template =
          templates.find((t) => t.name === "Penilaian Kinerja Umum") ??
          (await a.post("/appraisal-templates", {
            name: "Penilaian Kinerja Umum",
            items: [
              { name: "Pencapaian target kerja", weight: 40 },
              { name: "Kualitas & ketelitian kerja", weight: 25 },
              { name: "Kerja sama tim", weight: 20 },
              { name: "Kedisiplinan & kehadiran", weight: 15 },
            ],
          }));
        const cycles = await a.list("/appraisal-cycles");
        for (const year of [...new Set(rows("Penilaian Kinerja", code).map((r) => num(r.year)))]) {
          const name = `Penilaian Kinerja ${year}`;
          let cycle = cycles.find((x) => x.name === name);
          if (cycle?.state === "closed") continue;
          await attempt(`siklus ${code} ${year}`, async () => {
            const people = rows("Penilaian Kinerja", code).filter((r) => num(r.year) === year);
            cycle ??= await a.post("/appraisal-cycles", {
              name,
              dateStart: `${year}-01-01`,
              dateEnd: `${year}-12-31`,
            });
            const ids = people.map((r) => c.employees.get(str(r.employeeNumber))).filter(Boolean);
            if (cycle.state === "draft" || !cycle.state)
              await a.post(`/appraisal-cycles/${cycle.id}/start`, {
                employeeIds: ids,
                templateId: template.id,
              });
            const byEmployee = new Map(people.map((r) => [c.employees.get(str(r.employeeNumber)), r]));
            for (const ap of await a.list(`/appraisals?cycleId=${cycle.id}`)) {
              if (ap.state === "done") continue;
              const r = byEmployee.get(ap.employeeId);
              const score = r ? num(r.score) : 3;
              const detail = await a.get(`/appraisals/${ap.id}`);
              if (detail.state === "self" || detail.state === "manager")
                await a.put(`/appraisals/${ap.id}/manager`, {
                  lines: detail.lines.map((l: any, i: number) => ({
                    id: l.id,
                    score: Math.min(5, Math.max(1, Math.round(score + (i % 2 ? 0.4 : -0.4)))),
                  })),
                  comment: "Dinilai bersama atasan langsung",
                });
              await a.post(`/appraisals/${ap.id}/calibrate`, {
                finalScore: score,
                rating: r ? str(r.rating) : "C",
                raisePercent: r ? num(r.raisePercent) : 4,
              });
            }
            await a.post(`/appraisal-cycles/${cycle.id}/close`);
          });
        }
        const depts = new Map((await a.list("/departments")).map((d) => [d.name, d.id]));
        const goals = new Set((await a.list("/goals")).map((g) => g.title));
        for (const r of rows("Sasaran", code))
          if (!goals.has(str(r.title)))
            await attempt(`sasaran ${r.title}`, () =>
              a.post("/goals", {
                departmentId: depts.get(str(r.department)) ?? null,
                title: str(r.title),
                metric: str(r.metric),
                startValue: 0,
                targetValue: num(r.target),
                currentValue: num(r.achieved),
                unit: str(r.unit) || null,
                dueDate: `${num(r.year)}-12-31`,
                state: num(r.year) < 2026 ? "done" : "active",
              }),
            );
        const trainings = new Set((await a.list("/trainings")).map((t) => t.name));
        for (const r of rows("Pelatihan", code)) {
          if (trainings.has(str(r.name))) continue;
          await attempt(`pelatihan ${r.name}`, async () => {
            const t = await a.post("/trainings", {
              name: str(r.name),
              provider: str(r.provider) || null,
              dateStart: str(r.dateStart),
              dateEnd: str(r.dateEnd),
              cost: String(num(r.cost)),
              certificateValidMonths: num(r.certificateMonths) || null,
              state: yes(r.done) ? "done" : "planned",
            });
            const employeeIds = str(r.participants)
              .split(" ")
              .map((x) => c.employees.get(x))
              .filter(Boolean);
            const withPeople = await a.post(`/trainings/${t.id}/participants`, { employeeIds });
            if (yes(r.done))
              for (const p of withPeople.participants ?? [])
                await a.put(`/trainings/${t.id}/participants/${p.id}`, { state: "completed" });
          });
        }
        log(`  ${code}: kinerja, sasaran & pelatihan selesai`);
      }),
    );
  });

  // Aktivitas tindak lanjut pada peluang CRM; yang sudah lewat ditandai selesai.
  await stage("crm-aktivitas", async () => {
    await Promise.all(
      codes.map(async (code) => {
        const a = api.as(company[code]!);
        const leads = new Map((await a.list("/leads")).map((l) => [l.name, l.id]));
        // Aktivitas yang sudah ada dibaca per peluang (endpoint daftar per dokumen).
        const existing = new Map<string, Set<string>>();
        const seen = async (resId: string) => {
          if (!existing.has(resId))
            existing.set(
              resId,
              new Set(
                (await a.list(`/activities?resModel=crm_lead&resId=${resId}`)).map(
                  (x) => `${x.dueDate}|${x.summary}`,
                ),
              ),
            );
          return existing.get(resId)!;
        };
        let n = 0;
        for (const r of rows("Aktivitas CRM", code)) {
          const resId = leads.get(str(r.lead));
          if (!resId || (await seen(resId)).has(`${str(r.dueDate)}|${str(r.summary)}`)) continue;
          await attempt(`aktivitas ${r.lead}`, async () => {
            const act = await a.post("/activities", {
              resModel: "crm_lead",
              resId,
              activityType: str(r.activityType),
              summary: str(r.summary),
              dueDate: str(r.dueDate),
            });
            if (yes(r.done)) await a.post(`/activities/${act.id}/done`, {});
          });
          n++;
        }
        log(`  ${code}: ${n} aktivitas CRM`);
      }),
    );
  });

  // Modul Proyek: tiga proyek contoh (per jam, milestone, nilai tetap) di perusahaan pertama yang punya kepala
  // departemen ber-akun; anggota mencatat timesheet 4 minggu terakhir lewat akunnya sendiri, admin menyetujui,
  // lalu faktur proyek dibuat. Dilewati bila perusahaan sudah punya proyek.
  await stage("proyek", async () => {
    const code = codes.find((x) => rows("Pengguna", x).filter((r) => str(r.employeeNumber)).length >= 2);
    if (!code) return;
    const companyId = company[code]!;
    const a = api.as(companyId);
    if ((await a.list("/projects")).length) {
      log(`  ${code}: proyek sudah ada, dilewati`);
      return;
    }
    const c = await refresh(code);
    const heads = rows("Pengguna", code)
      .filter((r) => str(r.employeeNumber) && c.employees.get(str(r.employeeNumber)))
      .slice(0, 4)
      .map((r) => ({
        email: str(r.email),
        password: str(r.password) || DEMO_PASSWORD,
        employeeId: c.employees.get(str(r.employeeNumber))!,
      }));
    const users = await api.list("/users");
    const managerId = users.find((u) => u.email === heads[0]!.email)?.id ?? null;
    const partners = await a.list("/partners");
    const customer = partners.find((p) => p.isCustomer && (!p.companyId || p.companyId === companyId));
    const service = (await a.list("/products")).find(
      (p) => p.productType === "service" && (!p.companyId || p.companyId === companyId),
    );
    if (!customer || !service) {
      failures.push(`proyek ${code}: pelanggan/produk jasa tidak ditemukan`);
      return;
    }
    // Empat minggu kerja terakhir s.d. akhir data transaksi (Senin–Jumat).
    const end = new Date(`${TX_TO}T00:00:00Z`);
    const lastMonday = new Date(end);
    lastMonday.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 6) % 7));
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const weeks = [3, 2, 1, 0].map((back) => {
      const mon = new Date(lastMonday);
      mon.setUTCDate(mon.getUTCDate() - back * 7);
      const days = [0, 1, 2, 3, 4].map((i) => iso(new Date(mon.getTime() + i * 86400000)));
      return { from: days[0]!, to: iso(new Date(mon.getTime() + 6 * 86400000)), days };
    });
    const start = weeks[0]!.from;
    const members = { members: heads.map((h) => ({ employeeId: h.employeeId })) };
    const project = async (body: Record<string, unknown>) => {
      const p = await a.post("/projects", {
        partnerId: customer.id,
        managerId,
        productId: service.id,
        dateStart: start,
        ...body,
      });
      await a.put(`/projects/${p.id}/members`, members);
      return p;
    };
    const tm = await attempt("proyek per jam", () =>
      project({
        name: "Pendampingan Teknis Kebun Mitra",
        billingType: "time_material",
        billRate: "600000",
        budgetHours: "320",
        budgetCost: "45000000",
        dateEnd: "2026-12-31",
        description: "Pendampingan agronomi & pemupukan di kebun mitra, ditagih per jam.",
      }),
    );
    const ms = await attempt("proyek milestone", () =>
      project({
        name: "Sertifikasi Benih Musim Tanam 2027",
        billingType: "milestone",
        budgetHours: "200",
        budgetCost: "30000000",
        dateEnd: "2027-02-28",
        description: "Sertifikasi benih bertahap: sampel, uji laboratorium, sertifikat.",
      }),
    );
    const fx = await attempt("proyek nilai tetap", () =>
      project({
        name: "Pelatihan Petani Mitra 2026",
        billingType: "fixed",
        fixedPrice: "48000000",
        budgetHours: "160",
        budgetCost: "28000000",
        dateEnd: "2026-11-30",
        description: "Paket pelatihan budidaya untuk kelompok tani, nilai kontrak tetap.",
      }),
    );
    const projects = [tm, ms, fx].filter(Boolean) as any[];
    if (!projects.length) return;
    const stages = await a.list("/project-stages");
    const stage = (i: number) => stages[Math.min(i, stages.length - 1)]?.id ?? null;
    const doneStage = stages.find((x) => x.isDone)?.id ?? stage(3);
    const plan: [string, number, number][] = [
      ["Survei & rencana kerja", 3, -20],
      ["Pelaksanaan tahap 1", 3, -6],
      ["Pelaksanaan tahap 2", 1, 10],
      ["Laporan & evaluasi", 2, -2],
      ["Serah terima ke pelanggan", 0, 25],
    ];
    const tasks = new Map<string, any[]>();
    for (const p of projects) {
      const list: any[] = [];
      for (const [i, [name, st, deadline]] of plan.entries())
        await attempt(`tugas ${p.code} ${name}`, async () => {
          const due = new Date(end.getTime() + deadline * 86400000);
          list.push(
            await a.post("/project-tasks", {
              projectId: p.id,
              name,
              stageId: st >= 3 ? doneStage : stage(st),
              assigneeId: heads[i % heads.length]!.employeeId,
              priority: i === 2 ? "high" : "normal",
              dateDeadline: iso(due),
              estimateHours: String(16 + i * 8),
            }),
          );
        });
      tasks.set(p.id, list);
    }
    // Timesheet dicatat oleh tiap anggota lewat akunnya sendiri; 3 minggu pertama diajukan & disetujui, minggu
    // terakhir diajukan dan menunggu persetujuan.
    for (const [hi, h] of heads.entries()) {
      const me = new Api(API);
      const ok = await attempt(`login ${h.email}`, () => me.login(h.email, h.password, SLUG));
      if (ok === undefined && !me.token) continue;
      me.company = companyId;
      for (const [wi, w] of weeks.entries()) {
        for (const [di, day] of w.days.entries()) {
          const p = projects[(hi + di) % projects.length]!;
          const list = tasks.get(p.id) ?? [];
          const task = list[(wi + di) % Math.max(list.length, 1)];
          const hours = 2 + ((hi * 3 + di * 2 + wi) % 5);
          await attempt(`timesheet ${h.email} ${day}`, () =>
            me.post("/me/timesheets", {
              projectId: p.id,
              taskId: task?.id ?? null,
              date: day,
              hours,
              description: task ? `Mengerjakan ${task.name.toLowerCase()}` : "Pekerjaan proyek",
              billable: di !== 4,
            }),
          );
        }
        await attempt(`ajukan timesheet ${h.email} ${w.from}`, () =>
          me.post("/me/timesheets/submit", { from: w.from, to: w.to }),
        );
      }
    }
    const lastWeek = weeks[3]!.from;
    for (const p of projects) {
      const ids = ((await a.get(`/timesheets?projectId=${p.id}`)) as any[])
        .filter((t) => t.state === "submitted" && t.date < lastWeek)
        .map((t) => t.id);
      if (ids.length)
        await attempt(`setujui timesheet ${p.code}`, () => a.post("/timesheets/approve", { ids }));
    }
    // Faktur: per jam (terposting), milestone tercapai (draf), termin 40% nilai tetap (terposting).
    if (tm)
      await attempt("faktur proyek per jam", async () => {
        const inv = await a.post(`/projects/${tm.id}/invoice`, { to: weeks[1]!.to, date: TX_TO });
        await a.post(`/moves/${inv.moveId}/post`);
      });
    if (ms)
      await attempt("milestone proyek", async () => {
        const list = [
          await a.post(`/projects/${ms.id}/milestones`, {
            name: "Pengambilan sampel",
            amount: "15000000",
            sequence: 10,
          }),
          await a.post(`/projects/${ms.id}/milestones`, {
            name: "Uji laboratorium",
            amount: "20000000",
            sequence: 20,
          }),
          await a.post(`/projects/${ms.id}/milestones`, {
            name: "Sertifikat terbit",
            amount: "25000000",
            sequence: 30,
            dateDeadline: "2027-02-15",
          }),
        ];
        await a.post(`/project-milestones/${list[0].id}/reach`, { date: weeks[1]!.days[2] });
        await a.post(`/projects/${ms.id}/invoice`, { date: TX_TO });
      });
    if (fx)
      await attempt("faktur termin nilai tetap", async () => {
        const inv = await a.post(`/projects/${fx.id}/invoice`, { percent: 40, date: TX_TO });
        await a.post(`/moves/${inv.moveId}/post`);
      });
    log(`  ${code}: ${projects.length} proyek, ${heads.length} anggota, timesheet 4 minggu`);
  });

  // Kasir (POS): satu outlet di anak perusahaan pertama dengan dua sesi tertutup (penjualan tunai/QRIS/debit, kas
  // keluar, satu retur, selisih kas kecil). Dilewati bila perusahaan sudah punya kasir.
  await stage("kasir", async () => {
    const code = codes[1] ?? codes[0]!;
    const companyId = company[code]!;
    const a = api.as(companyId);
    if ((await a.list("/pos-configs")).length) {
      log(`  ${code}: kasir sudah ada, dilewati`);
      return;
    }
    const wh = (await a.list("/warehouses"))[0];
    const journals = await a.list("/journals");
    const j = (c: string) => journals.find((x) => x.code === c)?.id;
    if (!wh || !j("CSH1") || !j("BNK1")) {
      failures.push(`kasir ${code}: gudang/jurnal kas-bank tidak ditemukan`);
      return;
    }
    const config = await a.post("/pos-configs", {
      name: `Outlet ${code}`,
      warehouseId: wh.id,
      pricesIncludeTax: true,
      receiptHeader: "Outlet penjualan langsung",
      receiptFooter: "Terima kasih — barang yang sudah dibeli dapat ditukar 7 hari dengan struk",
    });
    const methods = (await a.put(`/pos-configs/${config.id}/payment-methods`, {
      methods: [
        { name: "Tunai", kind: "cash", journalId: j("CSH1"), sequence: 10 },
        { name: "QRIS", kind: "qris", journalId: j("BNK1"), sequence: 20 },
        { name: "Kartu debit", kind: "bank", journalId: j("BNK1"), sequence: 30 },
      ],
    })) as any[];
    const cat = await a.get(`/pos/configs/${config.id}/catalog`);
    const goods = (cat.products as any[])
      .filter(
        (p) => p.productType === "storable" && p.tracking === "none" && p.price > 0 && (p.stock ?? 0) >= 20,
      )
      .slice(0, 12);
    if (!goods.length) {
      failures.push(`kasir ${code}: tidak ada produk berstok untuk dijual`);
      return;
    }
    const round = (v: number, to: number) => Math.ceil(v / to) * to;
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 9301 + 49297) % 233280;
      return Math.floor((seed / 233280) * n);
    };
    let orders = 0;
    for (const [si, counted] of [
      [0, 0],
      [1, -2000],
    ] as const) {
      const session = await a.post("/pos/sessions", { configId: config.id, openingCash: 500000 });
      let refundable: any = null;
      for (let k = 0; k < 15; k++) {
        const lines = Array.from({ length: 1 + rnd(3) }, () => goods[rnd(goods.length)]!)
          .filter((p, i, arr) => arr.findIndex((x) => x.id === p.id) === i)
          .map((p) => ({ productId: p.id, quantity: 1 + rnd(3), price: p.price as number }));
        const total = lines.reduce((t, l) => t + l.quantity * l.price, 0);
        const method = methods[k % 3 === 0 ? 1 : k % 5 === 0 ? 2 : 0];
        const amount = method.kind === "cash" ? round(total, total > 100000 ? 50000 : 10000) : total;
        const order = await attempt(`transaksi kasir ${code}`, () =>
          a.post("/pos/orders", {
            sessionId: session.id,
            clientUid: `demo-${code}-${si}-${k}-${Date.now().toString(36)}`,
            lines: lines.map(({ productId, quantity }) => ({ productId, quantity })),
            payments: [{ methodId: method.id, amount }],
          }),
        );
        if (order) orders++;
        if (order && !refundable && method.kind === "cash") refundable = order;
      }
      if (si === 0)
        await attempt("kas keluar kasir", () =>
          a.post(`/pos/sessions/${session.id}/cash-moves`, {
            kind: "out",
            amount: 300000,
            reason: "Setor ke bank",
          }),
        );
      if (si === 1 && refundable)
        await attempt("retur kasir", () =>
          a.post(`/pos/orders/${refundable.id}/refund`, {
            sessionId: session.id,
            clientUid: `demo-${code}-ret-${Date.now().toString(36)}`,
            reason: "Kemasan rusak",
            lines: [{ lineId: refundable.lines[0].id, quantity: 1 }],
            payments: [{ methodId: methods[0].id }],
          }),
        );
      const summary = await a.get(`/pos/sessions/${session.id}`);
      await attempt(`tutup kasir ${code}`, () =>
        a.post(`/pos/sessions/${session.id}/close`, { countedCash: summary.expectedCash + counted }),
      );
    }
    log(`  ${code}: kasir ${config.name}, 2 sesi, ${orders} transaksi`);
  });

  // Dokumen (DMS): folder legal (terbatas), SOP, kontrak, sertifikat di perusahaan induk dengan PDF contoh, versi kedua,
  // masa berlaku (satu segera habis), tautan ke pemasok, dan satu SOP yang menunggu persetujuan. Dilewati bila sudah ada.
  await stage("dokumen", async () => {
    const code = codes[0]!;
    const companyId = company[code]!;
    const a = api.as(companyId);
    if ((await a.list("/dms/folders")).length) {
      log(`  ${code}: folder dokumen sudah ada, dilewati`);
      return;
    }
    const pdf = (title: string, lines: string[]) => {
      const esc = (t: string) => t.replace(/[\\()]/g, (c) => `\\${c}`);
      const body = [
        `BT /F1 16 Tf 40 760 Td (${esc(title)}) Tj ET`,
        ...lines.map((t, i) => `BT /F1 11 Tf 40 ${720 - i * 18} Td (${esc(t)}) Tj ET`),
      ].join("\n");
      const objs = [
        "<</Type/Catalog/Pages 2 0 R>>",
        "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
        `<</Length ${Buffer.byteLength(body)}>>\nstream\n${body}\nendstream`,
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      ];
      let out = "%PDF-1.4\n";
      const offsets: number[] = [];
      objs.forEach((o, i) => {
        offsets.push(Buffer.byteLength(out));
        out += `${i + 1} 0 obj${o}endobj\n`;
      });
      const xref = Buffer.byteLength(out);
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
      out += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
      return Buffer.from(out, "latin1");
    };
    const upload = (name: string, title: string, lines: string[]) =>
      api.upload(`/dms/upload?name=${encodeURIComponent(name)}`, pdf(title, lines), companyId);
    const folder = async (name: string) => (await a.post("/dms/folders", { name })).id as string;
    const legal = await folder("Legal & Perizinan");
    const sop = await folder("SOP");
    const contracts = await folder("Kontrak");
    const certs = await folder("Sertifikat");
    const shift = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    const supplier = (await a.list("/partners")).find(
      (p) => p.isSupplier && (!p.companyId || p.companyId === companyId),
    );
    const docs: [string, string, string, Record<string, unknown>][] = [
      [
        legal,
        "NIB PT Didin Putra Agro.pdf",
        "Nomor Induk Berusaha (NIB)",
        { kind: "permit", tags: ["nib", "oss"], issuedDate: "2021-03-15" },
      ],
      [legal, "NPWP Perusahaan.pdf", "NPWP Badan", { kind: "legal", tags: ["pajak"] }],
      [
        legal,
        "Izin Lingkungan.pdf",
        "Izin Lingkungan (UKL-UPL)",
        {
          kind: "permit",
          tags: ["lingkungan"],
          issuedDate: "2024-01-10",
          validUntil: shift(45),
          reviewDate: shift(15),
        },
      ],
      [legal, "Akta Pendirian.pdf", "Akta Pendirian & Perubahan Terakhir", { kind: "legal", tags: ["akta"] }],
      [
        certs,
        "Sertifikat ISO 9001.pdf",
        "Sertifikat ISO 9001:2015",
        { kind: "certificate", tags: ["iso", "mutu"], issuedDate: "2024-06-01", validUntil: shift(540) },
      ],
      [
        certs,
        "Sertifikat Halal.pdf",
        "Sertifikat Halal Produk Olahan",
        { kind: "certificate", tags: ["halal"], issuedDate: "2023-09-01", validUntil: shift(20) },
      ],
      [
        sop,
        "SOP Penerimaan Barang.pdf",
        "SOP Penerimaan Barang Gudang",
        { kind: "sop", tags: ["gudang"], reviewDate: shift(180) },
      ],
      [
        sop,
        "SOP Pengadaan.pdf",
        "SOP Pengadaan Barang & Jasa",
        { kind: "sop", tags: ["pembelian"], state: "draft" },
      ],
      [
        contracts,
        "Kontrak Pasokan Pupuk.pdf",
        "Kontrak Pasokan Pupuk 2026",
        {
          kind: "contract",
          tags: ["pemasok"],
          issuedDate: "2026-01-02",
          validUntil: "2026-12-31",
          ...(supplier ? { resModel: "partner", resId: supplier.id } : {}),
        },
      ],
    ];
    const ids: Record<string, string> = {};
    for (const [folderId, file, title, extra] of docs)
      await attempt(`dokumen ${title}`, async () => {
        const up = await upload(file, title, [
          `${title}`,
          "Dokumen contoh data simulasi.",
          `Dibuat ${new Date().toISOString().slice(0, 10)}`,
        ]);
        ids[title] = (await a.post("/dms/documents", { folderId, title, ...up, ...extra })).id;
      });
    // Versi kedua SOP penerimaan & pengajuan persetujuan SOP pengadaan.
    if (ids["SOP Penerimaan Barang Gudang"])
      await attempt("versi SOP", async () => {
        const up = await upload("SOP Penerimaan Barang rev1.pdf", "SOP Penerimaan Barang Gudang (rev. 1)", [
          "Revisi 1: tambah pemeriksaan mutu.",
        ]);
        await a.post(`/dms/documents/${ids["SOP Penerimaan Barang Gudang"]}/versions`, {
          ...up,
          note: "Tambah pemeriksaan mutu saat penerimaan",
        });
      });
    if (ids["SOP Pengadaan Barang & Jasa"])
      await attempt("ajukan SOP", () =>
        a.post(`/dms/documents/${ids["SOP Pengadaan Barang & Jasa"]}/submit`, {}),
      );
    // Legal hanya untuk pengelola dokumen + peran direksi/keuangan.
    await attempt("akses folder legal", async () => {
      const roles = await api.list("/roles");
      const rules = roles
        .filter((r) => ["user", "accountant"].includes(r.code))
        .map((r) => ({ roleId: r.id, level: r.code === "accountant" ? "write" : "read" }));
      await a.put(`/dms/folders/${legal}/access`, { access: "restricted", rules });
    });
    log(`  ${code}: 4 folder, ${Object.keys(ids).length} dokumen`);
  });

  await stage("konsolidasi", async () => {
    const root = company[codes[0]!]!;
    api.company = root;
    await attempt("bootstrap konsolidasi", () => api.post("/consolidation/bootstrap"));
    const runs = await api.list("/consolidation/runs");
    // Satu run per tahun (2026 s.d. Oktober), sebelum tutup buku agar laba rugi tahunan tetap terlihat.
    for (const year of YEARS) {
      const dateTo = year === 2026 ? TX_TO : `${year}-12-31`;
      if (runs.some((r) => r.dateTo === dateTo)) continue;
      const run = await attempt(`run konsolidasi ${year}`, () =>
        api.post("/consolidation/runs", {
          name: year === 2026 ? "Konsolidasi Jan–Okt 2026" : `Konsolidasi ${year}`,
          rootCompanyId: root,
          dateFrom: `${year}-01-01`,
          dateTo,
          rates: [],
        }),
      );
      if (run)
        await attempt(`hitung konsolidasi ${year}`, () =>
          api.post(`/consolidation/runs/${run.id}/compute`, {}),
        );
    }
    api.company = null;
  });

  await stage("tutup-buku", async () => {
    // Tahun yang sudah ditutup terkunci; jangan tutup bila ada yang gagal supaya masih bisa dilengkapi.
    if (failures.length) {
      log(
        "  tutup buku DILEWATI karena ada yang gagal: jalankan ulang tahap yang gagal (mis. --only transaksi), lalu --only tutup-buku",
      );
      return;
    }
    for (const r of rows("Tutup Buku")) {
      const id = company[str(r.company)]!;
      await api.post("/accounting/close-year", { fiscalYear: num(r.fiscalYear) }, id).catch((e) => {
        // Sudah ditutup (409) dilewati agar aman dijalankan ulang.
        if (!(e instanceof ApiError && e.status === 409))
          failures.push(`tutup buku ${r.company} ${r.fiscalYear}: ${e.message}`);
      });
    }
    log(`  tutup buku ${rows("Tutup Buku").length} perusahaan-tahun`);
  });

  log(`Selesai: ${api.calls} panggilan API, ${failures.length} gagal.`);
  if (failures.length) {
    // Dikelompokkan per jenis (kata pertama label, mis. "cuti", "SO-BUI-…" → "SO") agar semua jenis terlihat.
    const groups = new Map<string, string[]>();
    for (const f of failures) {
      const kind = f.split(/[\s:]/)[0]!.replace(/-.*/, "");
      groups.set(kind, [...(groups.get(kind) ?? []), f]);
    }
    console.log("\nYang gagal per jenis (maks. 10 contoh per jenis):");
    for (const [kind, list] of groups) {
      console.log(`\n${kind}: ${list.length}`);
      for (const f of list.slice(0, 10)) console.log(` - ${f}`);
    }
    process.exitCode = 1;
  }
  console.log(`\nLogin: tenant "${SLUG}", ${EMAIL} / ${PASSWORD}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
