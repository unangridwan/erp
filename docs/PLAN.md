# Rencana Pembangunan ERP (mirip Odoo) — SaaS Multi-tenant, Fokus Indonesia

> **Status (27 Nov 2026):**
>
> - Rencana awal ini sudah terlaksana: MVP, konsolidasi grup, dan banyak modul fase lanjut, sampai migrasi 0088
>   (PR #133).
> - Tambahan terbaru: **Laporan & Dashboard ala Power BI** (§3.11) dan **Pusat Kendali Bisnis** (§3.12).
> - Rincian per butir ada di bagian [Status](#status); cara memakai & endpoint ada di [README](../README.md).
> - Bagian _Context_ dan _Langkah Pertama_ di bawah dibiarkan sebagai catatan rencana awal.

## Context
Repository `unangridwan/erp` masih kosong (belum ada commit). Tujuannya membangun ERP lengkap seperti Odoo:
modular, terintegrasi (Sales → Inventory → Accounting → HR), dijual sebagai **SaaS multi-tenant**, dengan
**lokalisasi Indonesia** (PPN, e-Faktur/Coretax DJP, PPh 21 TER, BPJS, Rupiah, Bahasa Indonesia).
Keputusan yang sudah diambil:
- Stack: **TypeScript full-stack** — NestJS + PostgreSQL + Drizzle ORM (backend), Next.js + React (frontend).
- MVP mencakup 4 domain: **Sales+CRM, Purchase+Inventory, Accounting, HR+Payroll**.

Rencana ini menyusun arsitektur, struktur repo, desain data inti, roadmap per fase, dan langkah pertama
yang akan dikerjakan di branch `claude/friendly-hypatia-g289ty`.

---

## 1. Arsitektur

**Modular monolith** (bukan microservices di awal) — satu deployable, tapi setiap modul ERP
terisolasi dengan batas jelas (seperti addon Odoo). Bisa dipecah jadi service nanti bila perlu.

```
Browser (Next.js App Router, React, TanStack Query, shadcn/ui)
        │  REST + OpenAPI (typed client di-generate)
API Gateway / NestJS app ──► Modul: core, crm, sales, purchase, inventory, accounting, hr, payroll, l10n_id
        │                          │ komunikasi antar modul via Domain Events (in-process EventBus + Outbox)
        ├── PostgreSQL 16 (Row-Level Security per tenant)
        ├── Redis (cache, session, BullMQ job queue)
        ├── Object storage S3/MinIO (lampiran, PDF faktur)
        └── Worker (BullMQ): PDF, email, laporan berat, sinkronisasi Coretax, payroll run
```

### Multi-tenancy
- **Shared DB, shared schema + kolom `tenant_id`** di setiap tabel bisnis, ditegakkan dengan
  **PostgreSQL Row-Level Security** (`SET app.tenant_id` per request/transaksi). Murah, skalabel,
  dan aman dari bocor data walau ada bug query.
- Tenant di-resolve dari subdomain (`acme.erpku.id`) atau header JWT.
- Dalam satu tenant: **struktur grup** — holding → anak/cucu perusahaan (entitas legal, `company_id`)
  → unit bisnis → cabang. Detail di §3.10 (Konsolidasi Grup).
- Tabel global (non-tenant): `tenants`, `plans`, `subscriptions`, mata uang, wilayah Indonesia, master pajak.

### Prinsip lintas-modul (meniru kekuatan Odoo)
| Konsep Odoo | Implementasi |
|---|---|
| Addon/modul + dependency | Setiap modul = NestJS module + manifest (`depends`, `permissions`, `menus`, `migrations`); modul bisa diaktifkan per tenant (dasar paket langganan) |
| ORM `res.partner` dll. | Master bersama di `core`: Partner (customer/vendor/karyawan kontak), Product, UoM, Currency, Company |
| Workflow state (`draft→confirmed→done`) | State machine eksplisit per dokumen (XState-like kecil / tabel transisi) + audit |
| Chatter / mail.thread | `activity_log` + komentar + lampiran polymorphic (`res_model`, `res_id`) untuk semua dokumen |
| Sequence (`SO/2026/0001`) | Service `sequence` per company, per tipe dokumen, reset tahunan, gap-safe dengan row lock |
| Access rights & record rules | RBAC (role → permission) + record rules (mis. salesperson hanya lihat lead miliknya) |
| Multi-currency | Kurs harian (sumber kurs BI/Kemenkeu), selisih kurs realized/unrealized |
| Reports QWeb | Template PDF (React-PDF / Puppeteer HTML→PDF) |
| Studio (custom field) | Fase lanjut: custom fields via kolom `jsonb` + metadata |

### Integrasi antar modul (event-driven)
- Sales Order confirmed → `inventory` buat Delivery Order.
- Delivery done → `accounting` jurnal HPP (COGS) & persediaan; Invoice posted → jurnal Piutang/Pendapatan/PPN Keluaran.
- Goods Receipt → jurnal persediaan / GRNI; Vendor Bill → Hutang + PPN Masukan.
- Payroll run → jurnal beban gaji, utang PPh 21, utang BPJS.
- Pola **Transactional Outbox** agar event tidak hilang; handler idempotent.

---

## 2. Struktur Repository (monorepo pnpm + Turborepo)

```
erp/
├── apps/
│   ├── api/                # NestJS (HTTP API)
│   ├── worker/             # BullMQ worker (pakai modul yang sama)
│   └── web/                # Next.js (UI back-office)
├── packages/
│   ├── db/                 # Drizzle schema, migrasi, seed, RLS policies
│   ├── modules/            # logika domain per modul (dipakai api & worker)
│   │   ├── core/  crm/  sales/  purchase/  inventory/
│   │   ├── accounting/  hr/  payroll/  l10n-id/
│   ├── shared/             # tipe, zod schema, util money/decimal, error
│   ├── ui/                 # komponen shadcn/ui + komponen ERP (DataTable, Form builder, Kanban, Chatter)
│   └── api-client/         # client ter-generate dari OpenAPI
├── infra/                  # docker-compose (postgres, redis, minio, mailpit), Dockerfile, k8s/helm nanti
├── docs/                   # ADR, desain modul, panduan
└── .github/workflows/      # CI: lint, typecheck, test, build
```

Tooling: pnpm, Turborepo, ESLint + Prettier, Vitest (unit), Jest/Supertest atau Vitest (integrasi API dengan
Testcontainers Postgres), Playwright (E2E), Zod untuk validasi, `decimal.js` untuk uang (**jangan float**;
simpan `numeric(18,2)` / kuantitas `numeric(18,4)`).

---

## 3. Modul & Fitur

### 3.0 Core / Platform (fondasi, wajib dulu)
- Auth: email+password, JWT access + refresh, 2FA (TOTP), undangan user, SSO (fase lanjut).
- Tenant onboarding & billing langganan (paket = kumpulan modul + kuota user).
- Company, cabang, user, role & permission, record rules, audit log.
- Master: Partner, Product (+varian, kategori, UoM & konversi), Currency & kurs, wilayah Indonesia (provinsi→kelurahan), bank.
- Sequence, lampiran, chatter/aktivitas, notifikasi (in-app + email), import/export CSV/Excel.
- UI framework generik: list view (filter, group-by, pencarian), form view, kanban, pivot/graph sederhana.

### 3.1 CRM
Lead/opportunity, pipeline kanban per stage, aktivitas & reminder, sumber lead, tim sales, alasan kalah,
konversi lead → customer → quotation.

### 3.2 Sales
Quotation → Sales Order → Delivery → Invoice; pricelist, diskon, syarat pembayaran, PDF penawaran,
down payment, retur penjualan, komisi sales (lanjut), laporan penjualan.

### 3.3 Purchase
Purchase Request (opsional) → RFQ → PO (approval bertingkat) → Goods Receipt → Vendor Bill
(3-way matching PO/GR/Bill), harga pemasok, retur pembelian.

### 3.4 Inventory
Multi-gudang & lokasi (hierarki), stock move & stock quant (model double-entry seperti Odoo:
setiap move dari lokasi A → B), picking (receipt/delivery/internal transfer), lot/serial & tanggal kedaluwarsa,
stock opname/penyesuaian, reorder rule (min/max), valuasi **FIFO & Average** dengan layer valuasi,
laporan kartu stok.

### 3.5 Accounting
- COA standar Indonesia (template SAK EMKM / SAK ETAP), jurnal (Penjualan, Pembelian, Kas, Bank, Umum).
- Journal entry double-entry dengan validasi debit=kredit, periode & lock date, tutup buku.
- AR/AP: invoice, credit note, pembayaran, rekonsiliasi (parsial), aging report.
- Bank: impor mutasi (CSV / format bank BCA/Mandiri/BRI), rekonsiliasi bank.
- Aset tetap & penyusutan (garis lurus/saldo menurun), anggaran (lanjut).
- Laporan: Neraca, Laba Rugi, Arus Kas, Buku Besar, Neraca Saldo — dapat difilter per perusahaan,
  unit bisnis, cabang; laporan konsolidasi grup di §3.10.
- Setiap baris jurnal wajib membawa dimensi `company_id`, `business_unit_id`, `branch_id` (+ analytic
  opsional: proyek, departemen) agar laporan per segmen tidak perlu jurnal terpisah.

### 3.6 HR
Karyawan (data pribadi, NIK, NPWP, PTKP, BPJS), struktur organisasi & jabatan, kontrak (jenis kontrak master: PKWT/PKWTT/harian/magang/mitra/…),
absensi (clock-in web/mobile, geolokasi), shift, cuti & izin (saldo, approval), lembur.

_Cakupan aktual (Okt 2026):_ form karyawan ala Odoo + profil lengkap, dokumen & pengingat kedaluwarsa, mutasi, SP,
riwayat karier, struktur organisasi; absensi (geofence, kiosk badge/PIN, mesin via API, foto, koreksi, tukar shift,
validasi & kunci, auto-checkout, rekap bulanan); cuti (akrual, carry-over + kedaluwarsa, setengah hari, cuti bersama,
cuti pengganti, blok tanggal, ledger); lembur; rekrutmen (FPK, lowongan, pelamar, interview, penawaran, alasan tolak,
laporan); on/offboarding, exit interview, Full & Final; kinerja (template KPI, siklus, sasaran/KRA, 360, catatan);
pelatihan; pengumuman, Siapa yang Cuti, notifikasi; mesin persetujuan + aturan & batas wewenang; portal karyawan;
Man Power Planning, anggaran tenaga kerja, analitik SDM, pembuat laporan. Status per butir PRD: lihat bagian "Status
implementasi" di masing-masing `docs/PRD Modul SDM*.md`.

### 3.7 Payroll
Komponen gaji (tunjangan tetap/tidak tetap, potongan), struktur gaji, payroll run bulanan,
slip gaji PDF, **PPh 21 metode TER (PP 58/2023)** + perhitungan tahunan Desember, **BPJS Kesehatan &
Ketenagakerjaan (JHT, JKK, JKM, JP)** dengan batas upah, THR, export file transfer bank, jurnal otomatis.

_Cakupan aktual (Okt 2026):_ juga gross-up, rapel, payroll koreksi, penahanan gaji, peringatan payroll, skala upah,
format file bank, slip berpassword via email & portal, pinjaman karyawan, pesangon PP 35/2021, BPJS harian/borongan,
tunjangan per kehadiran, benefit (asuransi kesehatan natura, DPLK), siklus kenaikan gaji, total rewards, 1721-A1/e-Bupot.

### 3.8 Lokalisasi Indonesia (`l10n-id`)
- PPN 11%/12% (DPP nilai lain 11/12 sesuai aturan 2025), PPnBM, PPh 23/4(2) potong-pungut.
- **e-Faktur / Coretax DJP**: generate NSFP, export XML Coretax untuk Faktur Pajak Keluaran,
  impor Faktur Masukan; e-Bupot (PPh 21/23).
- Format angka & tanggal Indonesia, terbilang Rupiah di invoice, Bahasa Indonesia default (i18n `next-intl`, EN tersedia).
- Kalender libur nasional untuk absensi/payroll.

### 3.10 Konsolidasi Grup (Holding, Anak Perusahaan, Unit Bisnis, Cabang)

**a. Struktur organisasi grup (3 level berbeda sifatnya)**
| Level | Sifat | Pembukuan | Konsolidasi |
|---|---|---|---|
| **Perusahaan / entitas legal** (holding, anak, cucu, asosiasi, JV) | Badan hukum sendiri, NPWP sendiri, COA & periode fiskal sendiri, bisa beda mata uang | Buku besar terpisah per `company_id` | Dikonsolidasi dengan eliminasi + kepemilikan |
| **Unit bisnis / divisi** | Segmen dalam satu atau lintas perusahaan | Dimensi pada baris jurnal | Agregasi (laporan segmen, PSAK 5) |
| **Cabang** | Lokasi operasional; opsional NPWP cabang/NITKU untuk faktur | Dimensi pada baris jurnal, atau "akun RK (Rekening Koran) Pusat–Cabang" bila cabang pembukuan mandiri | Gabung ke perusahaan induknya + eliminasi RK pusat-cabang |

- Pohon grup fleksibel (`group_structure`): node bisa holding, sub-holding, anak, cabang; mendukung
  kepemilikan bertingkat & tidak langsung (holding 80% A, A 60% B → efektif 48%).
- Riwayat kepemilikan bertanggal (`ownership_history`): akuisisi, divestasi, perubahan % di tengah periode.
- User bisa diberi akses ke satu/banyak perusahaan; switcher perusahaan di UI; dashboard grup untuk eksekutif holding.

**b. Metode konsolidasi per entitas (berdasarkan pengendalian, PSAK 65/66/15)**
- **Penuh (full)** — anak dikendalikan (>50% atau kendali de facto): 100% aset/liabilitas/laba digabung,
  porsi pihak lain dicatat sebagai **Kepentingan Non-Pengendali (KNP/NCI)**.
- **Proporsional** — operasi bersama (joint operation): digabung sesuai %.
- **Ekuitas (equity method)** — asosiasi/ventura bersama (20–50%): hanya baris "Investasi pada entitas asosiasi"
  dan "Bagian laba asosiasi".
- **Tidak dikonsolidasi** — investasi <20% (nilai wajar).

**c. Transaksi antar perusahaan (intercompany) — diotomasi di sumbernya**
- Partner otomatis untuk setiap perusahaan grup (flag `is_intercompany`, `ic_company_id`).
- **Aturan intercompany** (mirip Odoo): SO di perusahaan A ke perusahaan B otomatis membuat PO di B;
  invoice A otomatis membuat vendor bill di B; transfer stok antar perusahaan; pinjaman & dividen antar perusahaan;
  alokasi biaya / management fee holding ke anak.
- Akun intercompany khusus (piutang/hutang IC, pendapatan/beban IC) + **mitra IC wajib** pada baris jurnal (`ic_partner_company_id`).
- **Rekonsiliasi intercompany**: laporan pencocokan saldo A↔B per akun/periode, deteksi selisih
  (beda kurs, beda timing, belum dicatat), workflow konfirmasi saldo antar entitas sebelum tutup buku.

**d. Proses konsolidasi (per periode, dijalankan di worker)**
1. **Lock** periode di semua entitas (cek tutup buku & rekonsiliasi IC selesai).
2. **Mapping COA**: COA lokal tiap entitas → **COA grup** (`consolidation_account_map`), sehingga anak boleh punya COA berbeda.
3. **Translasi mata uang** (PSAK 10): aset & liabilitas kurs penutupan, L/R kurs rata-rata, ekuitas kurs historis;
   selisih ke "Selisih kurs penjabaran" di OCI.
4. **Penyesuaian** kebijakan akuntansi (bila beda) — jurnal penyesuaian konsolidasi.
5. **Eliminasi otomatis**:
   - Investasi induk vs ekuitas anak (+ goodwill / keuntungan pembelian dari PPA saat akuisisi).
   - Piutang ↔ hutang IC, pendapatan ↔ beban IC, dividen IC.
   - **Laba belum terealisasi** atas persediaan/aset tetap yang masih ada di entitas pembeli (unrealized profit, pakai margin per transaksi).
   - RK Pusat ↔ RK Cabang.
6. **Hitung KNP** atas ekuitas & laba anak (kepemilikan efektif bertingkat).
7. **Jurnal konsolidasi manual** (top-side adjustment) dengan approval dan audit trail.
8. Simpan **snapshot hasil** (`consolidation_run` versi, bisa dijalankan ulang/draft vs final).

Jurnal eliminasi & penyesuaian disimpan di **"entitas konsolidasi" virtual** (buku terpisah), sehingga
buku besar entitas legal tidak pernah tersentuh.

**e. Laporan konsolidasi**
- Neraca, Laba Rugi & OCI, Arus Kas, Perubahan Ekuitas — konsolidasian.
- **Kertas kerja konsolidasi (worksheet)**: kolom per entitas → total gabungan → eliminasi → konsolidasi, drill-down sampai jurnal sumber.
- Laporan per sub-grup (konsolidasi parsial: misal sub-holding saja), per unit bisnis, per cabang, laporan segmen.
- Perbandingan periode, budget vs aktual grup, ekspor Excel/PDF.
- Konsolidasi non-keuangan: stok grup, penjualan grup, headcount & biaya gaji grup (dashboard).

**f. Fase pengerjaan**
- Fase 0: model `companies` hierarkis + dimensi unit bisnis/cabang + akses multi-company (fondasi wajib sejak awal).
- Fase 1: dimensi pada jurnal, laporan per entitas/unit/cabang, akun & partner intercompany.
- Fase 2–3: aturan intercompany otomatis (SO↔PO, invoice↔bill, transfer stok).
- **Fase 5b (baru, 5–6 minggu)**: mesin konsolidasi (mapping COA, translasi, eliminasi, KNP, equity method,
  worksheet, laporan konsolidasian, rekonsiliasi IC).

### 3.9 Fase lanjut (setelah MVP, menuju "selengkap Odoo")
POS (offline-capable), Manufacturing/MRP (BoM, work order), Project & Timesheet, Helpdesk, Website/e-commerce,
Marketing/email, Fleet, Maintenance, Document management, Approval engine generik, Studio (custom field/form),
mobile app (React Native/Expo), integrasi marketplace (Tokopedia/Shopee), payment gateway (Midtrans/Xendit),
BI dashboard, public REST API + webhook untuk partner.

_Sudah dibuat dari daftar ini:_

- Manufaktur & MRP (BOM, stasiun kerja, order produksi, MRP).
- Helpdesk (aplikasi Layanan: tiket, SLA, portal, email masuk).
- Marketing/email (kampanye, email massal, formulir web).
- Fleet (Armada), Maintenance, dan inspeksi mutu.
- Approval engine generik.
- Studio: field kustom & aturan otomatis tanpa kode.
- BI dashboard: Laporan & Dashboard, lalu editor ala Power BI (§3.11).
- Public REST API (akun layanan `client_credentials`) + webhook + login OIDC untuk aplikasi partner.
- Payment gateway Xendit, untuk tagihan langganan SaaS saja.
- Dokumen/DMS ✅ (F1a inti — 0100; F1b persetujuan, tautan berbagi, pengingat, BI, data demo).
- Kasir/POS ✅ (E1a kasir inti — 0099; E1b offline, retur, BI/KPI, peringatan, data demo).
- Project & Timesheet ✅ (D1a proyek, tugas, timesheet — 0097; D1b biaya, penagihan & profitabilitas — 0098; D1c BI,
  KPI, peringatan, Pekerjaan Saya & data demo).

_Belum:_

- Website/e-commerce.
- Aplikasi mobile.
- Integrasi marketplace.
- Payment gateway untuk transaksi pelanggan.

### 3.11 Laporan & Dashboard (BI)

Laporan & Dashboard (`/bi`, migrasi 0074) diperluas menjadi editor ala Power BI (BI v2, migrasi 0085).

- **Mesin**: dashboard disimpan sebagai dokumen BI (`dashboards.document`: halaman → visual → ukuran, filter, tata
  letak).
  - Dokumen dijalankan oleh `runVisual` di `packages/shared/src/bi.ts` atas dataset BI
    (`apps/api/src/reports/datasets-business.ts` + dataset SDM/Payroll).
  - Dashboard lama berbasis widget dibaca lewat `legacyToDocument`.
  - Hak baca dataset & kolom data pribadi dicek setiap kali dijalankan.
- **Visual**:
  - kartu, KPI, pengukur, kolom/batang/garis/area, kolom + garis, pai/donat, corong, treemap, sebar;
  - tabel, matriks, slicer, teks.
- **Ukuran**:
  - agregat + filter khusus per ukuran;
  - ukuran terhitung dengan rumus (`packages/shared/src/bi-formula.ts`, tanpa `eval`);
  - "tampilkan sebagai" (% total, total berjalan, vs sebelumnya, tahun lalu, YoY, vs periode lalu);
  - format bersyarat.
- **Interaktif**:
  - kanvas grid 12 kolom (seret & ubah ukuran) dengan banyak halaman;
  - filter silang, slicer halaman/semua halaman, drill level tanggal & kelompok, mode fokus;
  - lihat data sampai dokumen sumber, state di URL.
- **API**: `POST /bi/query` (jalankan visual dashboard bawaan/tersimpan/dokumen) dan `POST /bi/drill` (baris
  penyusun).

### 3.12 Pusat Kendali Bisnis

**Tujuan:**

- Memperlihatkan alur bisnis dari input → proses → output → outcome: bagaimana uang mengalir, orang bekerja, dan rantai
  pasok berjalan.
- Setiap orang bisa melihat, memantau, dan mengevaluasi kerjanya sesuai jobdesk.
- Manajemen terbantu mengambil keputusan, dan hubungan antar departemen terlihat (serah terima, keterlambatan).

**Prinsip:**

1. Diturunkan dari data yang sudah ada (status, tanggal, relasi, pelunasan, log aktivitas), tanpa isian baru selain
   target, ambang, dan SLA.
2. Atribusi orang/departemen lewat user → karyawan → departemen.
3. KPI adalah ukuran BI, sehingga angkanya sama dengan dashboard.
4. Setiap angka bisa diklik sampai ke dokumennya.
5. Hak akses mengikuti permission modul & perusahaan.

| Komponen                          | Isi                                                                                                                                  | Berkas kunci                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Peta alur & jejak dokumen         | Order-to-Cash, Procure-to-Pay, Plan-to-Produce, Hire-to-Pay; tahap, umur vs SLA, kohort, siklus, penghambat; jejak satu dokumen      | `shared/flow.ts`, `api/flow/`, migrasi 0086 (`flow_stage_settings`) |
| Kolaborasi antar departemen       | Komentar & @mention di dokumen; papan serah terima per departemen + pengingat                                                        | `shared/discussion.ts`, `api/activity/`, `api/flow/handoffs.ts`      |
| Pekerjaan Saya & KPI pribadi      | Antrean lintas modul; KPI otomatis per pemilik (tren, rekan, rincian); jejak kerja                                                    | `shared/kpi.ts`, `api/work/`                                         |
| Target berjenjang & scorecard     | Sasaran ber-KPI otomatis, turunkan target, status laju RAG, scorecard perusahaan/departemen/saya                                      | `shared/scorecard.ts`, `api/work/scorecard.ts`, migrasi 0087         |
| Arus uang & rantai pasok          | Sumber & penggunaan kas, DSO/DIO/DPO/CCC, proyeksi 13 minggu, anggaran per departemen; OTIF, kinerja pemasok, umur & perputaran stok | `api/flow/money.ts`, `api/flow/supply.ts`, dataset `cash_flows`/`deliveries` |
| Peringatan dini                   | 8 aturan harian dengan ambang & penerima, satu ringkasan per orang per aturan per hari                                               | `shared/alerts.ts`, `api/alerts/`, migrasi 0088 (`alert_rules`, `alert_events`) |

---

## 4. Desain Data Inti (contoh tabel kunci)
Semua tabel bisnis: `id uuid`, `tenant_id`, `company_id`, `created_at/by`, `updated_at/by`, `deleted_at` (soft delete untuk master).

- `core`: tenants, companies, users, roles, permissions, user_roles, partners, partner_addresses, products, product_variants, uom, currencies, currency_rates, sequences, attachments, activity_logs, outbox_events
- `crm`: crm_stages, crm_leads, crm_activities
- `sales`: pricelists, sale_orders, sale_order_lines
- `purchase`: purchase_orders, purchase_order_lines
- `inventory`: warehouses, stock_locations, stock_pickings, stock_moves, stock_quants, stock_lots, stock_valuation_layers
- `accounting`: accounts, journals, account_moves, account_move_lines, taxes, payments, reconciliations, fiscal_periods
- `hr/payroll`: employees, departments, jobs, contracts, attendances, leaves, leave_allocations, salary_rules, payslips, payslip_lines
- `l10n_id`: tax_invoices (faktur pajak), nsfp_ranges, withholding_slips (bupot)
- `group/consolidation`: companies (`parent_id`, `entity_type`: holding/subsidiary/associate/jv, `currency_id`, `fiscal_year_start`),
  business_units, branches (`company_id`, `nitku`), ownership_history (`parent_company_id`, `child_company_id`, `pct`, `valid_from/to`, `method`),
  intercompany_rules, group_accounts (COA grup), consolidation_account_map, consolidation_runs, consolidation_entries
  (eliminasi/penyesuaian), consolidation_balances (snapshot per entitas per akun grup), ic_reconciliations, acquisitions (goodwill/PPA)
- `account_move_lines` membawa: `company_id`, `business_unit_id`, `branch_id`, `ic_partner_company_id`, `analytic_distribution jsonb`

Aturan penting: dokumen yang sudah *posted* immutable (koreksi lewat reversal/credit note), semua angka uang pakai decimal.

---

## Status
- [x] Scaffold monorepo, CI, RLS multi-tenant, struktur grup (tenant, perusahaan, kepemilikan, unit bisnis, cabang)
- [x] Fase 0 (inti): auth JWT, RBAC + akses per perusahaan, master Partner/Product/UoM/Currency, partner intercompany
  otomatis, sequence dokumen, log aktivitas, UI list/form generik
- [x] Fase 0 (lanjutan): refresh token berotasi, 2FA TOTP (secret terenkripsi AES-GCM), rate limit login,
  undangan user via email, impor/ekspor CSV, UI dua bahasa (ID/EN), kurs harian + konversi, FK komposit
  `(tenant_id, id)`, data wilayah Indonesia (Kepmendagri 2025)
- [x] Fase 1 (Akuntansi inti): bagan akun standar Indonesia otomatis per perusahaan, jurnal, pajak (PPN 12% DPP 11/12,
  PPN barang mewah, PPh 23 dipotong), faktur & tagihan multi mata uang, jurnal umum, posting bernomor per jurnal,
  jurnal balik / nota kredit, pembayaran & rekonsiliasi parsial, lock date, akun piutang/utang antar perusahaan,
  dimensi cabang & unit bisnis, laporan (neraca saldo, buku besar, neraca, laba rugi, umur piutang/utang)
- [x] Fase 1 (lanjutan): selisih kurs otomatis saat pelunasan valas, rekonsiliasi bank (impor CSV mutasi dengan pemetaan
  kolom, saran pencocokan, biaya bank, pembatalan), aset tetap & penyusutan (garis lurus / saldo menurun, preset kelompok
  fiskal), tutup buku akhir tahun, anggaran vs realisasi, ekspor Excel & cetak/PDF laporan
- [x] Fase 2 (CRM + Penjualan): lead & peluang dengan pipeline kanban (seret antar tahap), konversi lead → pelanggan,
  tandai menang/kalah (alasan kalah), aktivitas terjadwal (telepon/rapat/email/to-do) + "Aktivitas Saya", tim penjualan,
  aturan rekaman (penjual hanya melihat data miliknya tanpa `crm.all`/`sales.all`), analisis pipeline tertimbang;
  penawaran → pesanan (nomor `SO/2026/0001`), daftar harga (produk/kategori/semua, min. kuantitas, promo bertanggal,
  valas), termin pembayaran, pajak bawaan PPN, PDF penawaran & kirim email berlampiran, konfirmasi menandai peluang
  menang, faktur dari pesanan (sisa kuantitas, uang muka persentase/tetap ke akun Uang Muka Pelanggan, potongan DP di
  faktur akhir), status penagihan dihitung dari faktur/nota kredit, analisis penjualan
- [x] Fase 3 (Pembelian + Persediaan): gudang & lokasi hierarkis (lokasi virtual pemasok/pelanggan/penyesuaian),
  transfer penerimaan/pengiriman/internal dengan backorder & retur, lot/serial (+ kedaluwarsa), quant per lokasi,
  valuasi perpetual FIFO & rata-rata tertimbang dengan jurnal otomatis (Persediaan ↔ Barang Diterima Belum Ditagih / HPP /
  Selisih Persediaan), stock opname, kartu stok, valuasi per tanggal, aturan pemesanan ulang min/max → RFQ otomatis;
  harga pemasok bertingkat, RFQ → PO dengan batas persetujuan, penerimaan otomatis dari PO, tagihan dari PO sebatas barang
  diterima (3-way matching), analisis pembelian; SO kini membuat pengiriman dan ditagih sesuai kuantitas terkirim
- [x] Fase 4 (SDM + Payroll): departemen, jabatan, karyawan (NIK/NPWP/rekening terenkripsi AES-256-GCM, tersamar tanpa
  `hr.manage`), kontrak PKWT/PKWTT dengan tunjangan tetap/tidak tetap, absensi masuk/pulang (dengan lokasi), hari libur,
  jenis/jatah/pengajuan cuti dengan saldo & persetujuan, lembur (PP 35/2021), portal karyawan (absen, cuti, slip gaji);
  payroll bulanan dengan PPh 21 metode TER (PP 58/2023) dan perhitungan setahun di masa pajak terakhir (PMK 168/2023,
  termasuk pengembalian kelebihan potong), BPJS Kesehatan/JHT/JKK/JKM/JP dengan batas upah, THR/bonus/potongan per slip,
  prorata karyawan baru/keluar, jurnal gaji per cabang/unit bisnis, pembayaran, file transfer bank, rekap PPh 21 & BPJS,
  slip gaji PDF
- [x] Fase 5 (Lokalisasi pajak & go-live): profil pajak perusahaan (PKP, NPWP 16 digit, ID TKU) & identitas pajak
  pembeli (NPWP/NIK/paspor, kode tempat usaha, kode transaksi); faktur pajak keluaran dari faktur penjualan dengan DPP
  nilai lain 11/12, kode barang/jasa & satuan Coretax, kode 07/08 dengan cap fasilitas, ekspor XML `TaxInvoiceBulk`,
  pencatatan/impor nomor faktur; impor faktur masukan Coretax dengan pencocokan otomatis ke tagihan & pengkreditan
  maks. 3 masa; bukti potong unifikasi (PPh 23/4(2)/22) dari tagihan & BPMP PPh 21 dari payroll dengan ekspor XML;
  rekap SPT Masa PPN; billing SaaS (paket Starter/Bisnis/Enterprise, uji coba, batas pengguna/perusahaan & modul,
  baca-saja saat berakhir, tagihan + PPN, Xendit/transfer manual, perpanjangan otomatis, konsol admin platform);
  panduan awal (profil, saldo awal, checklist); hardening (header keamanan, ID korelasi request, log JSON, metrik
  Prometheus, readiness, daftar & pencabutan sesi, validasi secret produksi), Dockerfile produksi, compose produksi,
  backup harian + restore
- [x] Fase 5b (Konsolidasi grup): bagan akun grup dengan akun peran khusus, pemetaan akun per perusahaan (otomatis
  berdasarkan kode), struktur grup bertingkat dari riwayat kepemilikan (kepemilikan efektif), metode penuh/proporsional/
  ekuitas, translasi kurs (penutupan/rata-rata/historis, selisih ke OCI), eliminasi investasi dengan goodwill & keuntungan
  pembelian murah, KNP atas ekuitas & laba, eliminasi saldo & transaksi antar perusahaan (selisih ke akun selisih IC
  dengan peringatan), jurnal penyesuaian manual, kertas kerja (CSV), neraca & laba rugi konsolidasian dengan atribusi
  pemilik/KNP, rekonsiliasi IC, proses draft/final
- [x] Fase 5b (lanjutan): laba belum terealisasi atas persediaan antar perusahaan otomatis dari lapisan valuasi (FIFO
  stok akhir, termasuk realisasi saldo awal & bagian KNP untuk penjualan upstream) dan eliminasi penjualan barang
  antar perusahaan ke HPP; ekuitas dijabarkan dengan kurs per tanggal transaksi (atau kurs historis manual); entitas
  diakuisisi di tengah periode (laba rugi sejak tanggal pengendalian), akuisisi bertahap & penjualan sebagian tanpa
  kehilangan pengendalian (selisih ke ekuitas, KNP ditimbang per tahap), pelepasan entitas anak/asosiasi di tengah
  periode (laba rugi sampai tanggal lepas, penyesuaian laba pelepasan grup); dividen antar perusahaan & dari asosiasi
  dieliminasi otomatis; selisih IC akibat kurs ke selisih kurs penjabaran; saldo awal dari proses final periode
  sebelumnya atau dihitung ulang; laporan perubahan ekuitas & arus kas (tidak langsung) konsolidasian; ekspor Excel
  multi-lembar & cetak/PDF; akun & laporan RK pusat–cabang dengan peringatan di konsolidasi
- [x] Fase 5b (tunda): reklasifikasi selisih kurs penjabaran kumulatif ke laba rugi saat entitas asing dilepas (akun
  reklasifikasi terpisah + baris reklasifikasi di laporan perubahan ekuitas), pengukuran ulang nilai wajar kepemilikan
  sebelumnya pada akuisisi bertahap (kenaikan ke goodwill, laba pengukuran ulang dikurangi bagian laba ekuitas yang
  sudah diakui), goodwill entitas asing dijabarkan kurs penutupan (selisih ke selisih kurs penjabaran induk), laba
  belum terealisasi atas persediaan dengan asosiasi (downstream & upstream, bagian investor), laporan segmen per
  perusahaan/unit bisnis/cabang dengan rekonsiliasi eliminasi; konsolidasi sub-grup dengan memilih sub-holding sebagai
  induk; bagian investor atas selisih kurs penjabaran asosiasi asing (metode ekuitas) ke investasi & OCI, direklasifikasi
  saat pengaruh signifikan hilang
- [x] Operasional (tunda, selesai): laporan error browser ke Sentry (error render & tak tertangani, token di URL
  disaring)
- [x] Fase 5 (tunda, selesai sebagian): bukti potong A1 (XML `A1Bulk` dari slip masa terakhir); faktur uang muka &
  pelunasan (potongan uang muka mengurangi DPP); PPnBM per produk (tarif di produk, pajak PPnBM + PPN barang mewah
  otomatis di baris penjualan, STLG di faktur); pemeriksaan isi XML faktur sebelum ekspor sesuai aturan template
  (pengganti XSD — DJP tidak menerbitkan XSD); faktur pengganti (draft menunjuk faktur lama, status "diganti"); nota
  retur pajak masukan dari nota debit (mengurangi PPN masukan di rekap); e-Faktur 3.x: rentang NSFP dan CSV FK/OF/RM
- [x] Fase 5 (tunda, operasional): PITR — arsip WAL terkompresi terus-menerus, base backup fisik berkala dengan retensi
  & pembersihan WAL, skrip pemulihan ke titik waktu (diuji putar ulang WAL sampai target); tracing OpenTelemetry
  (HTTP, Express, Nest, Postgres, Redis via OTLP, `traceId` di log); laporan error Sentry untuk 5xx & job latar
- [ ] Fase 5 ditunda: bukti potong A2 (khusus ASN/bendahara instansi pemerintah); XML Coretax untuk faktur pengganti &
  retur (impor XML Coretax hanya menerima faktur normal; skema retur pajak masukan belum bisa diverifikasi dari sini)
- [x] Fase 4 (tunda, selesai): jadwal kerja & penugasan shift dengan toleransi dan potongan keterlambatan per menit/
  kejadian (zona waktu perusahaan, hari libur dikecualikan) yang masuk slip; persetujuan berjenjang cuti & lembur
  (atasan → atasan dari atasan → HR, riwayat & kotak persetujuan); pinjaman karyawan (pencairan via kas/bank ke piutang
  karyawan, cicilan otomatis di slip sampai lunas); hak akhir PP 35/2021 (pesangon, UPMK, UPH, uang pisah, kompensasi
  PKWT) dengan PPh 21 final PP 68/2009 dan jurnal; kontrak harian lepas & borongan (upah dari absensi/hasil kerja, PPh 21
  harian PMK 168/2023, BPJS JKK & JKM saja di bulan-bulan awal)
- [x] Fase 2–3 (tunda, selesai sebagian): aturan antar perusahaan — SO → draft RFQ, PO → draft penawaran, faktur/nota
  kredit → draft tagihan/nota debit terhubung baris PO (transfer stok antar perusahaan lewat pasangan SO/PO); draft nota
  kredit/debit otomatis dari retur barang yang sudah ditagih; selisih harga tagihan vs PO ke akun 5-1100; aturan komisi
  (per penjual/tim/bawaan, dasar faktur atau lunas) dan laporan komisi + Excel
- [x] Fase 3 (tunda, selesai): satuan beli/jual dengan konversi (baris SO/PO/faktur dalam satuan sekategori, stok &
  valuasi dalam satuan produk), reservasi stok untuk transfer keluar (urut jadwal, cek ketersediaan, lepas cadangan,
  stok tercadang tidak bisa dipakai transfer lain), dropship SO → RFQ pemasok utama → transfer pemasok → pelanggan
  (HPP langsung sebesar harga beli)
- [x] Fase 2–3 (tunda, selesai): varian produk (atribut & nilai, kombinasi otomatis dengan SKU/nama/tambahan harga,
  produk induk tidak bisa dipakai langsung di dokumen) dan portal pelanggan (undangan email, login terpisah, lihat &
  setujui penawaran, pesanan, faktur & nota kredit, unduh PDF, sisa tagihan)
- [x] Fase 1 (tunda, selesai): pelepasan aset tetap — dijual (faktur pelanggan + jurnal pelepasan, laba/rugi ke akun
  4-9500, penyusutan sampai bulan sebelum pelepasan) atau dihapusbukukan; penjualan ke perusahaan grup membuat draf aset di
  buku pembeli dan laba belum terealisasinya dieliminasi di konsolidasi (berkurang seiring penyusutan pembeli); revaluasi
  selisih kurs akhir bulan atas piutang/utang valas terbuka & rekening valas ke akun belum terealisasi (4-9110/7-1110)
  dengan jurnal balik otomatis
- [ ] Fase 1 ditunda: koneksi API bank langsung (butuh kerja sama/kredensial bank; impor CSV mutasi sudah tersedia)
- [x] Platform (tunda, selesai): rate limiter berbasis Redis (multi-instance, fallback memori), SSO OpenID Connect per
  tenant (PKCE, verifikasi JWKS, domain, user otomatis, SSO wajib), impor/ekspor Excel (.xlsx) untuk resource master,
  sumber kurs otomatis (kurs referensi ECB lewat Frankfurter, manual/harian), pesan error API dua bahasa
  (`Accept-Language`)
- [x] Platform (tunda, selesai): SSO SAML 2.0 per tenant (metadata SP, assertion bertanda tangan, InResponseTo lewat
  RelayState terenkripsi, pengikat cookie peramban); terjemahan Inggris seluruh pesan error API dengan tes cakupan
- [ ] Ditunda: kurs KMK (pajak) & JISDOR BI otomatis (tidak ada API resmi); SAML Single Logout & AuthnRequest bertanda
  tangan; assertion terenkripsi
- [x] HR & Payroll (1/4) Payroll lanjutan: THR otomatis (Permenaker 6/2016, prorata masa kerja, rata-rata upah harian/
  borongan), rapel kenaikan upah berlaku mundur dari payroll terposting, struktur & skala upah (PP 36/2021, golongan di
  jabatan, peringatan kontrak & laporan), file transfer gaji massal BCA/Mandiri/BRI/BNI + CSV umum, unggah BPJS e-Dabu &
  SIPP, laporan biaya tenaga kerja per departemen/cabang/bulan, slip gaji via email (PDF berkata sandi)
- [x] HR & Payroll (2/4) Reimbursement & portal: kategori klaim (akun beban, plafon tahunan, objek PPh 21), klaim
  dengan bukti, persetujuan berjenjang, pembayaran via slip gaji atau kas/bank; portal: ajukan lembur & klaim, pinjaman,
  bukti potong A1, pengajuan perubahan data pribadi (disetujui HR, rekening terenkripsi)
- [x] HR & Payroll (3/4) Rekrutmen & dokumen: lowongan, kanban pelamar, wawancara, terima menjadi karyawan (kontrak
  draft + onboarding); dokumen karyawan/pelamar dengan masa berlaku; pengingat HR (halaman + email harian); checklist
  onboarding/offboarding dengan template, tenggat relatif, tugas portal, dan penonaktifan akun
- [x] HR & Payroll (4/4) Kinerja & analitik: template KPI berbobot per jabatan, siklus penilaian (diri → atasan →
  kalibrasi HR, predikat & usulan kenaikan upah), pelatihan & sertifikat berkedaluwarsa, riwayat karir otomatis, struktur
  organisasi, dashboard SDM (headcount, masuk/keluar, turnover, cuti, biaya tenaga kerja, sebaran predikat)
- [x] HR: profil karyawan lengkap — foto, biodata (tempat lahir, agama, status nikah, golongan darah & rhesus,
  kewarganegaraan, tinggi/berat, kontak pribadi, alamat domisili, no. KK terenkripsi, golongan), galeri kartu identitas
  (KTP, KK, NPWP, BPJS, SIM, paspor, buku tabungan) dengan nomor & pratinjau, data keluarga (tanggungan PTKP, saran
  status PTKP), riwayat pendidikan & pengalaman kerja, promosi/demosi/mutasi berbasis SK (kontrak upah baru otomatis),
  surat peringatan SP1–SP3, kelengkapan profil, foto di kanban/org chart/portal
- [x] HR & Payroll: impor & ekspor Excel/CSV — template berpetunjuk & daftar rujukan, rujukan per nama/kode/No.
  Karyawan, pratinjau impor (semua baris diperiksa, satu gagal = batal), ekspor dengan kolom & urutan pilihan user,
  filter, profil ekspor pribadi/bersama; dataset karyawan, kontrak (+tunjangan per komponen), keluarga, pendidikan,
  absensi mesin (zona waktu), jatah cuti, lembur, cuti, input variabel slip, rekap slip; data master HR/Payroll juga
  bisa diekspor dengan pemilih kolom
- [x] HR & Payroll: BPJS Kesehatan & BPJS Ketenagakerjaan selalu terpisah — kepesertaan per program di data karyawan
  (Kesehatan: no. kartu, kelas, faskes, tanggal; Ketenagakerjaan: KPJ, tanggal, ikut JP), iuran & dasar upah per program
  di slip/total run/PDF, akun beban & utang per program di jurnal gaji, laporan biaya, dashboard SDM, rekap e-Dabu/SIPP,
  dan ekspor Excel
- [x] HR: mesin persetujuan generik (gap PRD Persetujuan) — kategori permintaan dengan field wajib/opsional (8 kategori
  bawaan: FPK, perjalanan dinas, uang muka, lembur terencana, peminjaman aset/kendaraan, kontrak, permohonan pembayaran,
  umum), penomoran per kategori, penyetuju berurutan/paralel dengan minimum persetujuan, matriks otorisasi berdasarkan
  nominal (DoA), atasan langsung sebagai tahap pertama, fallback HR, larangan menyetujui sendiri, delegasi penyetuju
  bertanggal (berlaku juga untuk cuti, lembur, klaim), pengajuan karyawan yang sudah resign tidak bisa diputuskan,
  kotak persetujuan gabungan, portal "Permintaan Saya"
- [x] HR: cuti lanjutan (gap PRD Cuti) — aturan per jenis cuti (setengah hari, maks. hari per pengajuan, saldo minus
  berbatas, wajib lampiran, hari kalender, khusus HR), buku besar saldo FIFO per jatah dengan kedaluwarsa, rencana akrual
  bulanan/tahunan (mulai setelah N bulan masa kerja, saldo maksimum, otomatis tiap jam) dan carry-over berbatas yang
  hangus setelah N bulan, tanggal blok cuti per departemen, cuti massal/cuti bersama, cuti pengganti dari lembur hari
  libur (tidak dibayar lagi di payroll), delegasi tugas, laporan saldo & ledger, jenis cuti bawaan (menikah,
  paternitas, duka, pengganti)
- [x] HR: absensi lanjutan (gap PRD Absensi) — lokasi kerja dengan geofence (radius, wajib/tidak), IP/user-agent/foto
  saat check-in, validasi absensi oleh HR (payroll & keterlambatan hanya membaca yang tervalidasi), tanggal kunci absensi
  (maju otomatis saat payroll diposting), koreksi absensi (lupa absen/dinas luar/WFH, lampiran) dan tukar shift lewat
  persetujuan berjenjang, mode kiosk (badge/No. karyawan + PIN, kamera opsional), API push mesin absensi dengan kunci
  per mesin (idempoten), auto-checkout absensi terbuka, dashboard hari ini dan rekap bulanan per status
- [x] Payroll lanjutan (gap PRD Payroll) — gross-up PPh 21 per kontrak (tunjangan PPh 21 sebesar pajaknya, dilaporkan
  di BPA1), payroll koreksi off-cycle untuk bulan yang sudah diposting (selisih saja, PPh 21 atas bruto gabungan masa,
  jurnal & pembayaran sendiri), penahanan gaji per slip (keluar dari transfer & pembayaran, dilepas dengan pembayaran
  terpisah), dashboard peringatan payroll (rekening/NPWP/BPJS kosong, gaji ≤ 0 atau berubah tajam, absensi belum
  divalidasi, pengajuan tertunda, kontrak berakhir), saldo cuti di slip & PDF
- [x] HR: rekrutmen hulu & offboarding (gap PRD Rekrutmen/Offboarding) — FPK yang disetujui menjadi lowongan (kuota,
  target, rentang gaji), master alasan penolakan (wajib saat menolak, tahap terakhir dicatat), template & surat
  penawaran kerja (placeholder, nomor otomatis, kirim/terima/tolak, kedaluwarsa, PDF; hire memakai nilai penawaran),
  laporan time-to-fill/time-to-hire, funnel, sumber & alasan tolak; offboarding dengan alasan keluar + checklist,
  exit interview (skor per aspek), Full & Final Statement (gaji belum dibayar/ditahan, pesangon, klaim, sisa pinjaman)
  + PDF, laporan alasan keluar
- [x] HR: kinerja lanjutan & layanan mandiri (gap PRD Kinerja/ESS) — sasaran & KRA bertingkat dengan progres berbobot
  dan check-in, feedback 360 (permintaan ke banyak penilai, ringkasan anonim per kompetensi & relasi), catatan atasan/HR
  privat, pengumuman (audiens departemen, pin, kedaluwarsa, tanda dibaca), Siapa yang Cuti, notifikasi in-app di navbar
- [x] Armada (PRD SDM §7) — kendaraan dengan status siklus, model/produsen, nilai aset, dokumen STNK/pajak tahunan/BPKB/KIR,
  satu pengemudi aktif + riwayat, odometer (tidak boleh mundur, input pengemudi dari portal), kontrak sewa/asuransi
  (biaya awal + berulang, kedaluwarsa otomatis, perpanjangan), servis → tagihan vendor draft dibebankan ke cabang/unit
  bisnis kendaraan, laporan biaya & tren odometer, pengingat dokumen/kontrak harian lewat notifikasi in-app
- [x] RBAC lengkap (H1) — peran kustom dengan matriks modul → fitur → aksi (lihat/ekspor/ubah/hapus/kelola) + templat,
  peran per perusahaan, tambah/cabut hak per akun, hak efektif & sumbernya, admin terdelegasi (anti eskalasi), admin
  terakhir terlindungi, nonaktif/aktifkan & reset 2FA, riwayat akses + notifikasi; menu & tombol mengikuti hak fitur
- [x] RBAC H2 — batas wewenang & aturan persetujuan per jenis dokumen: alur tahap (atasan, atasan ke-2, kepala
  departemen, pengguna, peran, admin) dengan batas nilai (nominal/hari/jam) untuk cuti, lembur, klaim, koreksi absensi,
  tukar shift & PO; batas wewenang per pengguna/peran (pengguna > peran terbesar > default) untuk PO, klaim, dan
  permintaan generik per kategori; penyetuju kategori berupa peran; simulasi; tab Persetujuan di pengguna & peran
- [x] Platform SaaS — CRUD paket langganan di `/platform` (harga, batas pengguna/perusahaan, modul, publik/aktif) dan
  tenant gratis dari admin platform (paket apa pun, tanpa batas waktu atau sampai tanggal, tagihan terbuka dibatalkan,
  perpanjangan tidak ditagih)
- [x] Form karyawan ala Odoo — foto profil (juga saat membuat karyawan baru), nama besar inline, ikon kontak, tag,
  tombol statistik, undang ke portal + status akun, tab Kerja/Pribadi/Penggajian/Dokumen & Riwayat/Kinerja/Pengaturan,
  simpan/buang perubahan, mode baca untuk `hr.read`
- [x] Aplikasi terhubung (K1) — ERP sebagai penyedia login OpenID Connect (authorization code + PKCE, refresh token
  berotasi, logout), akun layanan API (`client_credentials`, hak = peran), webhook keluar bertanda tangan HMAC untuk
  karyawan & departemen (outbox + coba ulang), sinkron `/integrations/*`, Pengaturan › Aplikasi Terhubung
- [x] ~~Aplikasi terhubung (K2) — proyek, task, timesheet dari aplikasi proyek~~ — dihapus (menu SDM › Proyek, tab
  Proyek karyawan, portal "Proyek saya", API `/integrations/projects|tasks|timesheets`, tabel di-drop migrasi 0052)
- [x] Kompensasi & benefit (L1) — tunjangan per hari hadir & premi kehadiran, paket benefit (asuransi kesehatan swasta
  sebagai natura PPh 21, DPLK pengurang PPh 21, fasilitas), kepesertaan + tanggungan, jurnal utang premi, laporan premi
  per penyedia (Excel), plafon klaim per golongan, tab Benefit di form karyawan & portal "Benefit saya"
- [x] Siklus kenaikan gaji & total rewards (L2) — usulan dari rating appraisal, anggaran & simulasi biaya tahunan,
  usulan atasan di portal, persetujuan lewat mesin persetujuan, penerapan ke kontrak baru + rapel, total rewards
  (web, portal, PDF)
- [x] Pembuat laporan kustom & terjadwal (L3) — dataset HR/Payroll, kolom/syarat/kelompok/agregasi/urutan, grafik
  batang/garis/donat, laporan pribadi/dibagikan, ekspor Excel/CSV/PDF, jadwal email harian/mingguan/bulanan dengan
  hak pemilik & riwayat pengiriman
- [x] Anggaran tenaga kerja vs aktual & analitik SDM (L4) — anggaran headcount/biaya per departemen/bulan + impor Excel,
  laporan rencana vs aktual (slip terposting, lowongan), turnover & retensi, demografi, kesetaraan gaji & compa-ratio
- [x] Man Power Planning (M) — rencana posisi per departemen/tahun, persetujuan MPP, mengisi anggaran tenaga kerja &
  anggaran akuntansi "Anggaran SDM" (baca saja di Akuntansi), lowongan dari posisi & realisasi, portal kepala departemen
- [x] Cari, filter per kolom, sort & paginasi di semua daftar tanpa memanggil API lagi — data dimuat sekali s.d. 5.000
      baris (lebih dari itu: keterangan + pencarian teks ke server), status/kategori jadi filter di browser, sort &
      ukuran halaman diingat per daftar (tanpa migrasi); termasuk tabel pengaturan kecil (delegasi, mesin absensi,
      template, alasan tolak, siklus penilaian, skala upah, NSFP, revaluasi kurs, konsolidasi, benefit, tagihan, Platform)
- [x] Komponen gaji lain di kontrak (tunjangan tetap/tidak tetap per hari hadir/premi, potongan, komponen otomatis) —
      diisi saat menambah karyawan & di halaman kontrak, tampil di ringkasan penggajian & dokumen kontrak
- [x] Tanggal masuk & keluar hanya diinput di kontrak kerja — tanggal masuk = mulai kontrak pertama, tanggal keluar =
      Akhiri kontrak → karyawan keluar + alasan (ubah/batal keluar), form karyawan tanpa input tanggal (migrasi 0051)
- [x] Template & tanda tangan kontrak — kontrak dibuat dari form karyawan baru (langsung berlaku), template berplaceholder,
      PDF cetak / e-sign layanan luar / bertanda tangan digital + jejak audit & kode verifikasi publik (migrasi 0050)
- [x] Alur penambahan karyawan — MPP → FPK (dari baris MPP / di luar MPP) → persetujuan → lowongan → penawaran wajib
      → calon karyawan + kontrak → aktif saat kontrak dimulai → onboarding (migrasi 0049)
- [x] Lembur dari absensi — dihitung dari absen pulang vs jadwal, divalidasi & disetujui/ditolak atasan (migrasi 0048)
- [x] Kalender kerja — hari cuti/payroll mengikuti jadwal kerja karyawan, libur per perusahaan & jenisnya, impor libur
      nasional (migrasi 0047)
- [x] Nomor dokumen per tahun — penghitung per urutan × tahun (migrasi 0046) sehingga dokumen bertanggal bolak-balik
  antar tahun (tanggal masuk karyawan, jurnal/kontrak mundur) tidak lagi mendapat nomor ganda; diisi dari nomor yang ada
- [x] Perbaikan UI menyeluruh — audit otomatis 210 halaman × 4 lebar layar × tema terang/gelap: kontras warna WCAG AA,
  navbar beralih ke ☰ saat menu tidak muat, form tidak terpotong di ponsel, tabel bisa digulir, halaman 404 bertema
- [x] Jenis kontrak sebagai master data (migrasi 0053) — PKWT, PKWTT, harian lepas, magang, mitra + jenis baru; aturan
  wajib tanggal berakhir & batas masa kontrak dari master (kontrak, karyawan baru, FPK, penawaran, proses kontrak),
  judul dokumen per jenis, template kontrak umum, SDM › Konfigurasi › Jenis Kontrak
- [x] Aturan penggajian per jenis kontrak (migrasi 0054) — ikut payroll, BPJS per program (Kes/JKK/JKM/JHT/JP) sebagai
  batas kepesertaan, kategori PPh 21 (tetap/tidak tetap/bukan pegawai/tidak dipotong), THR, pesangon/kompensasi; hak lembur per karyawan (0055)
- [x] Usia pensiun per perusahaan (migrasi 0056) — usia bawaan, aturan tanggal, pengingat, pengecualian per
  jabatan/golongan/departemen & usia khusus karyawan; daftar akan pensiun, pengingat HR, batas kontrak, pintasan offboarding
- [x] UI lebih interaktif — toast & dialog konfirmasi aplikasi, skeleton, palet perintah Ctrl+K (menu, buat baru, cari
  data), form (belum disimpan, Buang, Ctrl+S, penjaga navigasi, validasi & fokus error), daftar (klik baris, aksi massal,
  pilih kolom, empty state), beranda (perlu tindakan, favorit & terakhir dibuka, buat cepat), fokus keyboard
- [x] Gaji pokok standar per golongan (migrasi 0057) — terisi otomatis di kontrak dari golongan karyawan/jabatan, tetap
  bisa diubah (penanda "Disesuaikan" + Pakai standar), terapkan gaji pokok baru ke kontrak berjalan
- [x] Parameter payroll per tanggal & BP21 (migrasi 0058) — batas upah BPJS Kes/JP & tarif JKK berlaku mulai tanggal
  tertentu (hitung ulang periode lama tetap), bukti potong BP21 pegawai tidak tetap & bukan pegawai + XML Coretax
- [x] Email notifikasi & persetujuan dokumen (migrasi 0059) — notifikasi juga dikirim lewat email (outbox, preferensi
  per pengguna), persetujuan opsional payroll run / mutasi / penawaran kerja lewat mesin persetujuan generik
- [x] Data simulasi grup PT Didin Putra Agro (`packages/demo-data`): workbook Excel + file siap impor + `pnpm demo:load`
  (395 karyawan, transaksi Agt–Okt 2026, payroll, konsolidasi); validasi transfer stok kini bisa diberi tanggal
- [x] Masa percobaan, UU PDP & PIN slip (migrasi 0060) — masa percobaan ≤ 3 bulan khusus PKWTT (pengingat, evaluasi
  lulus/tidak lulus, surat pengangkatan), persetujuan data pelamar + retensi & anonimisasi otomatis, log akses data
  pribadi (NIK/NPWP/rekening/gaji), PIN 6 digit wajib sebelum membuka slip di portal (kunci 15 menit setelah 5 kali salah)
- [x] P1 kontrol keuangan, bagian 1 — batas kredit & dunning (migrasi 0062): batas kredit per pelanggan per perusahaan
  (peringatan di SO, tidak memblokir), penagihan bertingkat dengan email + PDF surat teguran, kirim manual atau otomatis
  harian. Berikutnya: akrual/deferral & jurnal berulang, lalu laporan arus kas per perusahaan
- [x] P1 kontrol keuangan, bagian 2 — penangguhan & jurnal berulang (migrasi 0063): pendapatan/biaya ditangguhkan
  per baris faktur (prorata hari, diposting otomatis per akhir bulan), jurnal akrual dengan pembalik otomatis, jurnal
  berulang (posting otomatis atau draft per template). Berikutnya: laporan arus kas per perusahaan
- [x] P1 kontrol keuangan, bagian 3 — laporan arus kas per perusahaan (migrasi 0064): metode tidak langsung,
  kelompok per akun bisa ditimpa, pembanding tahun lalu, filter cabang/unit, ekspor Excel. P1 selesai
- [x] P1 controlling dasar, bagian 1 — cost center & profit center (migrasi 0065): master berjenjang per perusahaan,
  dimensi di baris jurnal, isi otomatis (default akun, departemen/karyawan untuk payroll & klaim, aset, kendaraan, PO,
  SO), opsi wajib cost center untuk akun beban, anggaran per cost center, laporan biaya per cost center vs anggaran
  dan laba rugi per profit center, filter di laporan keuangan. Berikutnya: alokasi biaya periodik
- [x] P1 controlling dasar, bagian 2 — alokasi biaya periodik (migrasi 0066): siklus berurutan (bertingkat), persen
  tetap atau kunci statistik (jumlah karyawan otomatis / nilai manual per bulan), pratinjau, jurnal alokasi per akun
  asal bertanggal akhir bulan, sekali per bulan, pembalikan & jalankan ulang. P1 controlling dasar selesai
- [x] P2 payment run (migrasi 0067): rekening bank pemasok (banyak per kontak), usulan otomatis tagihan jatuh tempo,
  persetujuan (kategori PAYRUN, batas wewenang), eksekusi menjadi pembayaran per pemasok (sebagian terpisah), file
  transfer massal BCA/Mandiri/BRI/BNI/CSV, transfer gagal → pembayaran dibalik
- [x] P2 pembelian & gudang lanjutan, bagian 1 — landed cost (migrasi 0068): pembagian per baris biaya
  (nilai/kuantitas/berat/volume/rata), porsi barang terjual ke HPP, naik ke lapisan FIFO & biaya rata-rata, dari
  tagihan jasa, pembatalan. Berikutnya: kontrak pembelian, lalu stock opname + barcode + lacak serial
- [x] P2 pembelian & gudang lanjutan, bagian 2 — kontrak pembelian / blanket order (migrasi 0069): harga tetap,
  komitmen kuantitas per produk + plafon nilai, persetujuan kontrak, PO dari kontrak & harga kontrak otomatis,
  realisasi, PO melebihi sisa/plafon/masa kontrak wajib disetujui. Berikutnya: stock opname + barcode + lacak serial
- [x] P2 pembelian & gudang lanjutan, bagian 3 — stock opname + barcode + lacak serial (migrasi 0070): sesi hitung
  (penuh/cycle count per kategori) dengan snapshot, hitung manual/scan/impor Excel, persetujuan selisih, posting
  penyesuaian; scan barcode di transfer; label Code 128; riwayat lot/serial. Paket P2 selesai
- [x] P3 manufaktur ringan, bagian 1 — BOM, stasiun kerja, order produksi (migrasi 0071): BOM multi-level dengan kit
  phantom & operasi, order produksi dengan konsumsi bahan aktual + biaya konversi (menit × tarif) lewat akun WIP,
  lot/serial hasil, laporan biaya produksi. Berikutnya: MRP sederhana (usulan MO & PO dari kebutuhan)
- [x] P3 manufaktur ringan, bagian 2 — MRP sederhana (migrasi 0072): kebutuhan bersih per level BOM dari pengiriman,
  bahan order produksi & stok minimum, lead time produksi/pembelian, usulan order produksi & RFQ per pemasok yang
  dikonfirmasi/diabaikan. Paket P3 selesai
- [x] P4 platform, bagian 1 — field kustom (migrasi 0073): definisi per model (master + dokumen utama) dengan 11 tipe,
  wajib/bawaan/bagian/per perusahaan, tampil di form & kolom daftar, ekspor/impor CSV/Excel, PDF pesanan, ubah nilai
  di dokumen terkunci. Berikutnya: pembuat laporan semua modul + dashboard BI, lalu aturan otomatis (workflow)
- [x] P4 platform, bagian 2 — laporan & dashboard (migrasi 0074): dataset laporan semua modul (penjualan, CRM,
  faktur, jurnal, pembelian, stok, produksi, biaya gaji; kolom bulan & field kustom), aplikasi Laporan & Dashboard,
  4 dashboard bawaan, dashboard kustom (KPI + pembanding periode, grafik, tabel, berbagi, duplikat, sematan Beranda).
- [x] P4 platform, bagian 3 — aturan otomatis (migrasi 0075): pemicu data dibuat/diubah (hanya saat berubah),
  berdasarkan tanggal (± hari, sekali per data), terjadwal; syarat per kolom termasuk field kustom; aksi notifikasi,
  email, ubah field, aktivitas, permintaan persetujuan, webhook ber-HMAC; outbox trigger DB + job 30 detik, hak pemilik
  aturan, savepoint per aksi, batas rantai 3 tingkat, uji coba & log eksekusi. Paket P4 selesai
- [x] P5 bagian 1 — maintenance aset (migrasi 0076): peralatan + meter, rencana preventif per hari/meter (job harian,
  sekali per siklus), permintaan preventif/korektif + laporan kerusakan dari portal, suku cadang dari stok (jurnal beban
  + cost center), tagihan jasa vendor, laporan MTBF/MTTR/ketersediaan/kepatuhan/biaya
- [x] P5 bagian 2 — inspeksi mutu (migrasi 0077): titik kontrol penerimaan/produksi per produk/kategori/pemasok,
  sampling, butir lulus-gagal/ukur min–maks/wajib foto, karantina otomatis, keputusan terima/bersyarat/retur/scrap,
  NCR, laporan tingkat cacat per pemasok & produk. Paket P5 selesai
- [x] CRM bagian 1 — Sales Cloud inti (migrasi 0078): status & profil lead, deteksi duplikat + gabung, konversi lead →
  akun + kontak + peluang, produk per peluang (nilai otomatis, penawaran sekali klik), peran kontak, riwayat tahap,
  akun/kontak 360°, laporan corong & kecepatan pipeline
- [x] CRM bagian 2 — forecast, kuota & wilayah (migrasi 0079): kategori forecast per tahap/peluang, kuota bulanan per
  salesperson & tim, forecast bulan/kuartal vs kuota + forecast manajer, pencapaian setahun, wilayah penjualan dengan
  aturan provinsi/kota/industri dan penugasan lead bergiliran
- [x] CRM bagian 3 — marketing (migrasi 0080): kampanye + anggota + ROI, email massal dengan berhenti langganan,
  formulir web-to-lead publik (halaman & cuplikan HTML, honeypot, batas laju), skor lead dari aturan, aturan
  penugasan lead bergiliran, corong per kampanye
- [x] CRM bagian 4 — layanan pelanggan (migrasi 0081): tiket, antrean & pembagian bergiliran, kebijakan SLA + eskalasi
  terjadwal + tutup otomatis, balasan email & catatan internal, tiket dari portal & email masuk, penilaian kepuasan,
  basis pengetahuan di portal, laporan layanan, tiket di Akun 360°. Modul CRM sekelas Salesforce (4 bagian) selesai

- [x] Data terhubung & drilldown (migrasi 0082; PR #98, #99, #101):
  - panel **Dokumen terkait** lintas modul (`GET /links/:model/:id`, view `account_move_sources` dokumen sumber tiap
    jurnal);
  - drilldown angka laporan keuangan, PPN & konsolidasi sampai item jurnal;
  - drilldown laporan modul & BI sampai baris data dan dokumennya (`POST /reports/drill`);
  - dataset BI `quality_checks`, `maintenance_requests`, `fleet_costs`.
- [x] UI/UX & perapian fitur (PR #102–#108, #117–#119):
  - daftar & form lebih mudah dipakai: tombol "+ Baru", menu "Lainnya", tampilan tabel/kartu, bilah form menempel;
  - beranda dengan angka bisnis, breadcrumb dokumen, sidebar bisa diciutkan (`Ctrl+\`);
  - tabel jadi kartu di ponsel, aksesibilitas, peringatan perubahan belum disimpan;
  - satu menu kontak pelanggan/pemasok, satu halaman Dashboard & Analitik SDM, satu menu Stock Opname, satu halaman
    konfigurasi persetujuan;
  - **satu jalur perubahan upah** lewat SK Penyesuaian upah (migrasi 0083).
- [x] Keamanan & kebenaran data (PR #113–#116, #120):
  - hak `*` tidak lagi membuka perusahaan lain;
  - delegasi admin per perusahaan sasaran, scope token aplikasi, perbaikan login/SSO;
  - pembalikan pembayaran membuka kembali faktur, pelunasan valas campuran, akun lawan nota kredit, GRNI retur
    pemasok;
  - sesi lintas tab, angka format Indonesia, satu sumber tanggal bisnis (`businessToday()`);
  - indeks `payslip_lines` untuk pinjaman/klaim/benefit (migrasi 0084).
- [x] Perbaikan BI & alat (PR #121–#123): kunci grafik unik, perbaikan dashboard BI (rentang kustom, pembanding YTD vs
  YTD, galat muat), plugin ESLint Next.js.
- [x] BI v2 — Laporan & Dashboard ala Power BI (migrasi 0085; PR #124–#126):
  - mesin `runVisual`, `POST /bi/query` & `/bi/drill`;
  - editor kanvas terpadu dengan banyak halaman, 18 jenis visual, matriks & slicer;
  - filter silang, drill, mode fokus, state di URL;
  - ukuran terhitung (rumus) & kecerdasan waktu (YoY, total berjalan, vs periode lalu), format bersyarat. Detail
    di §3.11.
- [x] Pusat Kendali fase 1 — peta alur bisnis & jejak dokumen (migrasi 0086; PR #127):
  - 4 proses end-to-end dengan SLA & departemen per tahap (dicocokkan otomatis dari nama departemen);
  - umur, terlambat/berisiko, penghambat, kohort, siklus median/P90, pemegang & departemen;
  - jejak satu dokumen dari SO/PO/pengiriman/faktur/MO/karyawan.
- [x] Pusat Kendali fase 2 — kolaborasi (PR #128):
  - komentar dengan @mention di panel Aktivitas (hanya orang yang berhak melihat), notifikasi ke yang disebut,
    pemilik & peserta;
  - papan Serah Terima per departemen dengan hubungan antar departemen & tombol Ingatkan.
- [x] Pusat Kendali fase 3 — Pekerjaan Saya & KPI pribadi (PR #129):
  - antrean lintas modul;
  - 12 KPI otomatis sebagai ukuran BI per pemilik (periode lalu, tren 6 bulan, peringkat rekan, rincian);
  - jejak kerja; ringkasan di Beranda;
  - kolom PO/MO tepat waktu di dataset.
- [x] Pusat Kendali fase 4 — target berjenjang & scorecard (migrasi 0087; PR #130):
  - sasaran dengan KPI otomatis + periode untuk karyawan, departemen, atau perusahaan;
  - turunkan target rata/proporsional, status laju RAG;
  - scorecard perusahaan/departemen/saya & scorecard departemen berdampingan; evaluasi diri.
- [x] Pusat Kendali fase 5 — arus uang & rantai pasok (PR #131):
  - sankey sumber & penggunaan kas (seimbang dengan arus kas), DSO/DIO/DPO/CCC, proyeksi kas 13 minggu, anggaran per
    departemen;
  - OTIF, kinerja pemasok, umur & perputaran stok;
  - dataset `cash_flows` & `deliveries`.
- [x] Pusat Kendali fase 6 — peringatan dini (migrasi 0088; PR #132):
  - 8 aturan dengan ambang & penerima;
  - penjadwal harian dengan hak pemilik pengaturan, satu ringkasan per orang per aturan per hari (`ALERT_SCHEDULER`);
  - pratinjau & jalankan sekarang; tampil di Pekerjaan Saya & Beranda.
- [x] README diperbarui untuk BI v2 & Pusat Kendali Bisnis (PR #133).
- [x] Pusat Kendali lanjutan A1 — dataset BI `supplier_performance` (penerimaan: tepat waktu vs rencana PO, tepat
  jumlah, lead time, hasil mutu) & `stock_aging` (sisa persediaan per lapisan & kelompok umur), dashboard bawaan
  **Arus Uang** & **Rantai Pasok** (OTIF dengan rumus, kinerja pemasok, umur persediaan); angkanya sama dengan halaman
  Rantai Pasok
- [x] Pusat Kendali lanjutan A2 — KPI otomatis baru:
  - gudang: pengiriman tepat waktu, transfer diselesaikan (pemilik = pembuat transfer);
  - keuangan: hari sampai faktur lunas (kolom `paidDate`/`paidDays` di dataset faktur);
  - SDM: kehadiran tepat waktu (dataset `attendance_punctuality` dari jadwal kerja; swalayan untuk karyawan sendiri).
  - Panel **Bukti kinerja otomatis** di form penilaian (`/scorecard?scope=employee`, akses HR/penilai/atasan/diri
    sendiri).
- [x] Pusat Kendali lanjutan A3 (migrasi 0089):
  - peringatan seketika per dokumen: "lewat SLA" & "PO tertahan" diperiksa saat dokumen berubah, lewat outbox
    `automation_events`; `alert_events.res_id` memastikan satu notifikasi per orang per dokumen per hari;
  - aturan **Pengingat diabaikan (eskalasi)**: diteruskan ke atasan manajer departemen sekali per pengingat dan
    tercatat di riwayat dokumen;
  - data demo: akun kepala departemen yang tertaut ke karyawan.
- [x] SDM & Payroll lanjutan C1 (migrasi 0090):
  - master tarif lembur: preset PP 35/2021 pola 5/6 hari kerja atau tarif sendiri, dipakai perhitungan slip;
  - kasbon (uang muka karyawan): ajukan (portal/HR) → persetujuan kategori sistem KASBON → cairkan → klaim
    pertanggungjawaban → selesaikan (selisih dibayar, sisa dikembalikan/dipotong gaji lewat baris slip `ADV`);
  - kategori klaim **bukti wajib**.
- [x] SDM & Payroll lanjutan C2a (migrasi 0091):
  - persetujuan offboarding (pengaturan payroll): keluar diajukan dengan cuplikan F&F dan diproses setelah disetujui;
    Akhiri kontrak → keluar diarahkan ke pengajuan;
  - persetujuan Full & Final Statement setelah keluar (status tercetak di PDF);
  - OTP email untuk membuka slip gaji di portal.
- [x] SDM & Payroll lanjutan C2b (migrasi 0092): notifikasi push web (VAPID + service worker) untuk persetujuan,
  sebutan, pengingat serah terima, dan peringatan; preferensi kelompok per pengguna, kirim uji, outbox push.
- [x] SDM & Payroll lanjutan C3 (migrasi 0093): penugasan shift massal & pola rotasi (pratinjau, geser per karyawan,
  ganti penugasan lama); pinjaman berbunga flat/anuitas dengan jadwal angsuran (slip `LOAN` + `LOANINT`, bunga ke akun
  pendapatan bunga); aset yang dipegang karyawan (serah terima/kembali/hilang, tugas checklist `return_assets`, F&F,
  portal).
- [x] SDM & Payroll lanjutan C4 (migrasi 0094): matriks kompetensi (katalog tingkat 1–5, kebutuhan per jabatan,
  penilaian karyawan, matriks gap & % kecocokan, pelatihan menaikkan tingkat peserta lulus dan menyarankan peserta
  ber-gap, kartu "Kompetensi saya" di portal); PWA portal karyawan (manifest, ikon, tombol pasang, service worker
  dengan cangkang offline tanpa menyimpan data API). Rangkaian C (SDM & Payroll) selesai.
- [x] SDM lanjutan C5 (migrasi 0095): kalender perusahaan (acara per perusahaan/departemen dikelola HR, agenda gabungan
  karyawan: acara, libur, cuti rekan, pelatihan, ulang tahun & masa kerja; kartu agenda di portal); pengingat ulang
  tahun & masa kerja di Pengingat HR + ucapan otomatis hari H ke karyawan & atasan (notifikasi/push, bisa dimatikan;
  ulang tahun tanpa usia); laporan SDM grup (`/hr/analytics/group`: per perusahaan + total grup, tren headcount,
  biaya tenaga kerja hanya dengan hak payroll, ekspor Excel).

- [x] SDM lanjutan C6 (migrasi 0096): jenis karyawan (tetap/kontrak/percobaan/harian lepas/magang/alih daya/mitra; lulus
  percobaan → tetap; distribusi di analitik); riwayat perubahan nomor karyawan (NPP) & jenis karyawan; template surat
  per perusahaan (pengangkatan, SK mutasi/promosi, keterangan kerja) dengan placeholder, pratinjau & PDF; mutasi antar
  perusahaan grup (rekaman lama diakhiri `group_transfer` — bukan turnover, rekaman baru + NPP baru + draf kontrak,
  akun login ikut pindah). Daftar rekomendasi SDM selesai.

- [x] Modul baru D1a — Proyek & Timesheet (migrasi 0097): proyek (kode otomatis, pelanggan, manajer, anggaran jam &
  biaya, cara penagihan), anggota dengan tarif biaya/tagih, kanban tugas (tahap per perusahaan), timesheet mingguan di
  portal (anggota saja, maks. 24 jam/hari), pengajuan → persetujuan manajer proyek (bukan milik sendiri) dengan biaya
  per jam dibekukan (tarif anggota atau upah ÷ 173/÷ 7), ringkasan proyek; hak `project.*` & peran Manajer Proyek.

- [x] Modul Proyek D1b (migrasi 0098): dimensi proyek pada baris jurnal, SO, PO, dan klaim biaya (faktur/tagihan
  mewarisi; klaim tunai, payroll, dan kasbon membebani proyek); milestone; draf faktur pelanggan per jam / milestone /
  termin % (penanda per faktur, aman terhadap draf diubah, dihapus, atau dibalik); profitabilitas per proyek & laporan
  semua proyek (pendapatan, biaya tenaga kerja & langsung, margin, WIP).

- [x] Modul Proyek D1c (tanpa migrasi) — modul Proyek selesai: dataset BI `timesheets`, `projects`, `project_tasks`
  dan dashboard bawaan Proyek; KPI pribadi jam proyek, utilisasi, tugas tepat waktu (swalayan untuk karyawan);
  peringatan dini anggaran proyek, tugas lewat tenggat, timesheet belum diajukan; tab Proyek di Pekerjaan Saya; data
  demo tiga proyek dengan timesheet, persetujuan, dan faktur.

- [x] Modul baru E1a — Kasir/POS (migrasi 0099): pengaturan kasir & metode bayar, sesi kasir (saldo awal, kas
  masuk/keluar, tutup dengan kas dihitung), layar kasir (cari/pindai, kategori, keranjang, bayar multi-metode,
  kembalian, struk 58/80 mm), harga termasuk PPN, stok keluar per transaksi, faktur opsional, jurnal ringkasan per
  sesi (kas/bank, pendapatan, PPN, selisih kas); hak `pos.*` & peran Kasir Toko/Kepala Toko.

- [x] Modul Kasir E1b (tanpa migrasi) — modul Kasir selesai: mode offline (katalog & antrean transaksi di IndexedDB,
  sinkron otomatis idempoten), retur dari struk (stok kembali, dana & jurnal sesi dibalik), dataset BI & dashboard
  Kasir, KPI kasir swalayan, peringatan selisih kas & sesi lupa ditutup, data demo outlet.

- [x] Kesiapan produksi G1 — suite E2E Playwright (`apps/e2e`) atas build produksi: login, order-to-cash,
  procure-to-pay, kasir, dokumen + tautan berbagi publik, payroll, tampilan ponsel; job CI `e2e` dengan artefak trace
  saat gagal.

- [x] Kesiapan produksi G2 (migrasi 0101) — indeks untuk kolom relasi `/links` & pencarian umum (dijaga test audit
  indeks), pool Postgres yang bisa diatur + `statement_timeout` (503 & metrik), `/health/ready` memeriksa migrasi
  tertunda & Redis, layanan Redis di compose produksi, kebijakan kata sandi (≥ 10 karakter, bukan sandi umum, tanpa
  email/tenant), validasi zona waktu & parameter SQL, test audit rute (`@Public`, rate limit, `@RequirePermission`);
  CSP nonce didokumentasikan (belum dipakai karena memaksa render dinamis).

- [x] Kesiapan produksi G3 (migrasi 0102) — rangkaian kesiapan produksi selesai: file DMS bisa disimpan di bucket
  S3-compatible (`STORAGE_DRIVER=s3`, mode campuran, unduhan tetap lewat API, hapus objek setelah commit, readiness
  bucket), `pnpm storage:migrate` (DB ⇄ S3, dry-run, idempoten), backup luar server `infra/backup/offsite.sh` (rclone,
  enkripsi age opsional, retensi, penanda `last-offsite-ok`, layanan compose `offsite`), panduan uji pemulihan berkala.

- [x] Navigasi H1 (tanpa migrasi): sidebar dua tingkat. Rel ikon berisi beranda, aplikasi yang disematkan atau
  paling sering dibuka, peluncur "Semua aplikasi" per area (cari, sematkan) dan pengaturan. Panel kanannya hanya berisi
  menu aplikasi aktif: saring menu, menu disematkan, grup Laporan & Konfigurasi di bawah dan tertutup. Breadcrumb di
  bilah atas, mode ringkas dengan panel melayang. Aplikasi Karyawan (61 menu) dipecah menjadi Karyawan, Kehadiran &
  Cuti, dan Talenta.

- [x] Proyek kelas ClickUp/Notion P1 — tugas & tampilan (migrasi 0103): ruang kerja tugas dengan view Daftar,
  Papan, Kalender, Gantt, Tabel; filter/grup/urut & view tersimpan (pribadi/dibagikan); aksi massal; banyak penanggung
  jawab, tag, tanggal mulai, field kustom per proyek, checklist, dependensi (cek siklus, blokir selesai); status khusus
  proyek (warna & kategori, `is_done` tetap sinkron); panel detail tugas & halaman `/projects/tasks/:id`; E2E
  `project-work.spec.ts`. Berikutnya: P2 Docs/Wiki (Tiptap), P3 produktivitas, P4 ruang kerja & akses.

- [x] Proyek kelas ClickUp/Notion P2 — Docs/Wiki (migrasi 0104): halaman bertingkat per perusahaan/proyek dengan
  editor blok Tiptap (perintah `/`, menu format, tabel, checklist, callout, gambar, @mention orang/tugas/halaman,
  sematan daftar tugas proyek, sub-halaman), simpan otomatis dengan deteksi konflik (409), pohon seret, favorit,
  template, kunci, arsip/pulihkan, riwayat versi, pencarian & Ctrl K, diskusi; validasi isi daftar putih di server;
  deskripsi tugas memakai editor yang sama; E2E `docs.spec.ts`. 
- [x] Proyek kelas ClickUp/Notion P3 — Produktivitas (migrasi 0105): **Tugas Saya** `/me/tasks` lintas proyek
  (Terlambat/Hari ini/7 hari/Nanti/Tanpa tanggal, centang selesai, checklist milik saya, tambah cepat); **timer**
  (satu per orang, widget bilah atas, tombol ▶ di tugas, berhenti → timesheet draf dibulatkan 0,25 jam, > 12 jam wajib
  isi jam); **tugas berulang** harian/mingguan/bulanan (kejadian berikutnya saat selesai, checklist direset, batas
  tanggal/jumlah); **pengikut tugas** (pembuat, penanggung jawab & pengomentar otomatis; notifikasi status, komentar,
  tenggat besok); **otomasi proyek** "Ketika … maka …" (pemicu dibuat/status/penanggung jawab/checklist selesai/
  tenggat mendekat/lewat tenggat; aksi status, tugaskan, prioritas, tag, pengikut, tenggat, notifikasi); **template
  proyek** (3 bawaan + proyek yang ditandai template; tanggal digeser ke tanggal mulai baru). E2E
  `project-productivity.spec.ts`.
- [x] Proyek kelas ClickUp/Notion P4 — Ruang kerja & akses (migrasi 0106): Ruang › Folder › Proyek di menu kiri, proyek
  favorit, ruang & proyek privat, peran pemilik/editor/lihat per ruang dan per proyek (satu fungsi SQL `project_role`
  untuk semua pintu, tanpa akses = 404), Docs milik ruang, tamu portal pelanggan (tugas bertanda, milestone tanpa nilai,
  percakapan terpisah dari komentar internal), dan Beban Kerja per orang × minggu. BI/KPI/peringatan tetap menghitung
  semua proyek. Test `project-access.test.ts` dan E2E `project-access.spec.ts`. Rangkaian P1–P4 selesai.
- [x] Perbaikan audit bug (migrasi 0108): membalik jurnal payroll/penyusutan/pembayaran valas ikut memulihkan dokumen
  asalnya, aksi bersamaan tidak lagi ganda, uang muka kumulatif, laporan valas dalam mata uang perusahaan, tanggal
  bisnis WIB (`bug-audit-fixes.test.ts`)
- [x] Tugas Saya: tampilan kalender bulan/minggu (komponen yang sama dengan kalender proyek), geser tanggal dengan seret
  atau lewat daftar hari, hak ubah per tugas (`canEdit` di `GET /me/tasks`).

- [x] Modul baru F1a — Dokumen/DMS (migrasi 0100): folder bertingkat dengan hak akses terbatas (pengguna/peran/
  departemen, diwariskan), unggah mentah tarik & lepas dengan cek tipe isi (magic bytes) & dedupe sha256, dokumen
  bernomor dengan jenis/tag/masa berlaku, versi (unduh/pulihkan), pratinjau PDF/gambar, pencarian & Ctrl K, tempat
  sampah, tautan ke dokumen bisnis + panel Dokumen di kontak/proyek/kendaraan/peralatan, diskusi mengikuti hak folder.

- [x] Modul Dokumen F1b (tanpa migrasi) — modul Dokumen selesai: persetujuan dokumen (kategori DOKUMEN, terkunci
  saat menunggu, versi disetujui), tautan berbagi publik (kedaluwarsa, kata sandi, batas unduhan, cabut, tercatat),
  pengingat masa berlaku & tinjauan + peringatan `dms_expiring`, kartu ringkasan & dataset BI, data demo.

## Rekomendasi berikutnya — SDM & Payroll

Dari audit ketiga PRD SDM (Okt 2026), diurutkan menurut dampak bisnis:

1. ✅ **Hari cuti mengikuti jadwal kerja** (bukan Sen–Jum) + **hari libur per perusahaan** + impor libur nasional & cuti
   bersama (migrasi 0047): `WorkCalendarService` dipakai cuti, payroll (hari kerja & potongan tanpa upah per
   karyawan), absensi, keterlambatan, dan pesangon (upah harian 1/25 atau 1/21); halaman SDM › Hari Libur dan
   pratinjau hari cuti di form pengajuan.
2. 🟡 **Lembur otomatis dari absensi vs jadwal** (migrasi 0048): ✅ dihitung dari absen pulang (dan masuk lebih awal bila
   diatur) terhadap jadwal, hari istirahat/libur seluruh jam; minimal, pembulatan & batas per hari di Pengaturan
   Payroll; selalu menunggu atasan, yang boleh mengurangi jam lalu menyetujui/menolak. ✅ Master tarif lembur
   (0090): preset PP 35/2021 pola 5/6 hari kerja atau tarif sendiri (pembagi & tingkat pengali per jenis hari).
3. ✅ **Kasbon / uang muka karyawan** (0090): persetujuan kategori KASBON, pencairan, penyelesaian dengan klaim, sisa
   dikembalikan atau dipotong gaji; bukti wajib per kategori klaim.
4. ✅ **Notifikasi email & push** untuk pengajuan & keputusan persetujuan — email (0059), push web per perangkat dengan
   pilihan kelompok notifikasi (0092).
5. ✅ **Persetujuan berjenjang** untuk payroll run, mutasi/promosi, penawaran kerja (0059), offboarding & Full and
   Final (0091, kategori OFFBOARD).
6. ✅ **Parameter payroll berlaku per tanggal** (batas BPJS, JKK) agar perhitungan periode lama tetap (0058).
7. ✅ **Keamanan slip gaji**: PIN slip ditentukan karyawan, reset oleh HR (0060); OTP email sebagai cara kedua (0091).
8. ✅ **UU PDP**: persetujuan pelamar, retensi & anonimisasi, log akses data pribadi (0060).
9. ✅ **Kontrak & surat**: template kontrak + tanda tangan digital/basah/e-sign luar (0050); masa percobaan + surat
   pengangkatan (0060); jenis karyawan, template surat pengangkatan/SK/keterangan kerja, mutasi antar perusahaan grup,
   riwayat perubahan NPP (0096).
10. ✅ **Shift massal & rotasi** (✅ 0093: penugasan massal per departemen/jabatan dengan pola rotasi & geser per
    karyawan), ✅ kalender perusahaan & pengingat/ucapan ulang tahun & masa kerja (0095).
11. ✅ **Pinjaman berbunga & jadwal** (flat/anuitas, bunga ke pendapatan bunga) & **aset yang dipegang karyawan**
    (terhubung aset tetap, wajib kembali di checklist offboarding & F&F) — 0093.
12. ✅ **Kompetensi/skill matrix** & **PWA portal karyawan** (0094), **laporan SDM konsolidasi grup** (0095).

## Rekomendasi berikutnya — Pusat Kendali Bisnis

Sisa dari rancangan Pusat Kendali yang belum dikerjakan, diurutkan menurut dampak:

1. ✅ **Dashboard bawaan BI "Arus Uang" & "Rantai Pasok"** — selesai (lihat Status).
2. ✅ **KPI tambahan** — selesai (gudang, keuangan, kehadiran SDM; lihat Status).
3. ✅ **Dataset `supplier_performance` & `stock_aging`** — selesai (lihat Status).
4. ✅ **Nilai KPI otomatis sebagai bukti di form penilaian kinerja** — selesai (lihat Status).
5. ✅ **Peringatan per dokumen saat data berubah** — selesai (A3, lihat Status).
6. 🟡 **Aturan otomatis dipicu peringatan** — ✅ eskalasi ke atasan bila pengingat diabaikan (A3); belum: aksi bebas
   (buat aktivitas, webhook) dari peringatan.

## 5. Roadmap Bertahap

| Fase | Durasi (tim 3–5 dev) | Hasil |
|---|---|---|
| **0. Fondasi** | 4–6 minggu | Monorepo, CI, docker-compose, DB + RLS, auth, tenant & company, RBAC, master Partner/Product/UoM, sequence, chatter, UI shell (menu, list/form generik), i18n |
| **1. Accounting inti** | 6–8 minggu | COA, jurnal, journal entry, pajak, invoice/bill manual, pembayaran, rekonsiliasi, laporan dasar (GL, TB, Neraca, L/R) — jadi "tulang punggung" semua modul lain |
| **2. Sales + CRM** | 5–6 minggu | Lead/pipeline, quotation→SO→invoice otomatis, PDF, pricelist |
| **3. Purchase + Inventory** | 8–10 minggu | PO→GR→Bill, gudang/lokasi, stock move, delivery dari SO, valuasi FIFO/Average, jurnal otomatis persediaan & HPP |
| **4. HR + Payroll** | 6–8 minggu | Karyawan, absensi, cuti, payroll run, PPh 21 TER, BPJS, slip, jurnal gaji |
| **5. Lokalisasi pajak & go-live MVP** | 4–6 minggu | e-Faktur/Coretax XML, e-Bupot, billing SaaS, onboarding wizard, hardening keamanan, backup, monitoring → **beta pelanggan** |
| **5b. Konsolidasi grup** | 5–6 minggu | Mapping COA grup, translasi kurs, eliminasi IC & laba belum terealisasi, KNP, equity method, worksheet & laporan konsolidasian, rekonsiliasi IC (fondasi struktur grup & dimensi sudah dibangun sejak Fase 0–3) |
| **6. BI v2 & Pusat Kendali Bisnis** | selesai Nov 2026 | Editor dashboard ala Power BI; alur bisnis end-to-end, Pekerjaan Saya & KPI pribadi, target berjenjang & scorecard, arus uang & rantai pasok, kolaborasi antar departemen, peringatan dini |
| **7+. Ekspansi** | berkelanjutan | Modul fase lanjut yang belum ada (POS, Project & Timesheet, e-commerce, mobile, dll.) |

Total MVP termasuk konsolidasi ±9–12 bulan. Setiap fase diakhiri demo alur end-to-end.

---

## 6. Non-fungsional
- **Keamanan**: RLS + guard tenant di aplikasi, OWASP ASVS, rate limiting, enkripsi data sensitif (NIK, NPWP, rekening) di level kolom, audit trail, kepatuhan **UU PDP**.
- **Performa**: index `(tenant_id, company_id, …)`, pagination cursor, laporan berat di worker + materialized view.
- **Observability**: logging terstruktur (pino), OpenTelemetry, Sentry, health check.
- **DevOps**: Docker, staging & production, migrasi DB otomatis di CI/CD, backup PITR, hosting di region Indonesia (data residency).
- **Kualitas**: unit test untuk logika perhitungan (pajak, payroll, valuasi stok wajib coverage tinggi), integration test per alur dokumen, E2E Playwright untuk alur utama.

---

## 7. Langkah Pertama yang Akan Dikerjakan (setelah rencana disetujui)
Di branch `claude/friendly-hypatia-g289ty`:
1. `docs/`: simpan rencana ini sebagai `docs/PLAN.md` + ADR awal (`docs/adr/0001-modular-monolith.md`, `0002-multitenancy-rls.md`).
2. Scaffold monorepo: `package.json` root, `pnpm-workspace.yaml`, `turbo.json`, tsconfig base, ESLint/Prettier.
3. `apps/api` (NestJS) dengan health endpoint, `apps/web` (Next.js) shell, `packages/db` (Drizzle + migrasi awal tabel `tenants`, `companies` hierarkis (`parent_id`, `entity_type`),
   `business_units`, `branches`, `users`, `user_companies`) beserta policy RLS.
4. `infra/docker-compose.yml`: postgres, redis, minio, mailpit.
5. CI GitHub Actions: lint, typecheck, test, build.
6. README berisi cara menjalankan lokal.
7. Commit & push ke `claude/friendly-hypatia-g289ty`.

## 8. Verifikasi (untuk langkah pertama)
- `pnpm install && pnpm -w lint && pnpm -w typecheck && pnpm -w test` lulus.
- `docker compose -f infra/docker-compose.yml up -d` lalu `pnpm --filter db migrate` sukses.
- `pnpm --filter api dev` → `GET /health` mengembalikan 200; `pnpm --filter web dev` → halaman login/shell tampil.
- Test integrasi RLS: query dengan `app.tenant_id` tenant A tidak bisa membaca baris tenant B.
- (Saat Fase 5b) test konsolidasi dengan skenario grup contoh: holding 100% anak A, 80% anak B (beda mata uang USD),
  30% asosiasi C, penjualan IC A→B dengan stok tersisa — cocokkan worksheet dengan hitungan manual
  (eliminasi IC = 0 selisih, KNP 20% benar, neraca konsolidasi balance).
