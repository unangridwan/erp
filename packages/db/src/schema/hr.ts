import {
  boolean,
  customType,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

// FK di database berbentuk komposit (tenant_id, id); di sini cukup dideklarasikan kolomnya.

export const RESIGN_REASONS = [
  "resign",
  "end_contract",
  "termination",
  "retirement",
  "death",
  "other",
  /** Mutasi ke perusahaan lain dalam grup (bukan turnover). */
  "group_transfer",
] as const;

/** Jenis karyawan (status kepegawaian), terpisah dari jenis kontrak. */
export const EMPLOYMENT_TYPES = [
  "permanent",
  "contract",
  "probation",
  "daily",
  "intern",
  "outsourced",
  "partner",
] as const;

export const PTKP_STATUSES = ["TK/0", "TK/1", "TK/2", "TK/3", "K/0", "K/1", "K/2", "K/3"] as const;

export const RELIGIONS = [
  "islam",
  "protestant",
  "catholic",
  "hindu",
  "buddha",
  "confucian",
  "other",
] as const;
export const MARITAL_STATUSES = ["single", "married", "divorced", "widowed"] as const;

export const departments = pgTable("departments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  parentId: uuid("parent_id"),
  managerId: uuid("manager_id"),
  costCenterId: uuid("cost_center_id"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

/** Golongan upah (struktur & skala upah PP 36/2021). */
export const salaryGrades = pgTable("salary_grades", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  /** Skala upah (opsional): batas bawah & atas gaji pokok golongan. */
  minWage: numeric("min_wage", { precision: 20, scale: 2 }),
  maxWage: numeric("max_wage", { precision: 20, scale: 2 }),
  /** Gaji pokok standar golongan (wajib): terisi otomatis di kontrak. */
  baseWage: numeric("base_wage", { precision: 20, scale: 2 }).notNull(),
  sequence: integer("sequence").notNull().default(0),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const jobPositions = pgTable("job_positions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  name: text("name").notNull(),
  gradeId: uuid("grade_id"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const employees = pgTable("employees", {
  custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeNumber: text("employee_number").notNull(),
  name: text("name").notNull(),
  departmentId: uuid("department_id"),
  jobId: uuid("job_id"),
  managerId: uuid("manager_id"),
  userId: uuid("user_id"),
  workEmail: text("work_email"),
  workPhone: text("work_phone"),
  branchId: uuid("branch_id"),
  businessUnitId: uuid("business_unit_id"),
  costCenterId: uuid("cost_center_id"),
  nikEnc: text("nik_enc"),
  npwpEnc: text("npwp_enc"),
  bankAccountEnc: text("bank_account_enc"),
  birthDate: date("birth_date"),
  gender: text("gender", { enum: ["male", "female"] }),
  ptkpStatus: text("ptkp_status", { enum: PTKP_STATUSES }).notNull().default("TK/0"),
  bpjsKesNo: text("bpjs_kes_no"),
  bpjsTkNo: text("bpjs_tk_no"),
  // Kepesertaan per program — BPJS Kesehatan dan Ketenagakerjaan tidak digabung.
  bpjsKesEnrolled: boolean("bpjs_kes_enrolled").notNull().default(true),
  bpjsKesDate: date("bpjs_kes_date"),
  bpjsKesClass: smallint("bpjs_kes_class"),
  bpjsKesFacility: text("bpjs_kes_facility"),
  bpjsTkEnrolled: boolean("bpjs_tk_enrolled").notNull().default(true),
  bpjsTkDate: date("bpjs_tk_date"),
  bpjsJpEnrolled: boolean("bpjs_jp_enrolled").notNull().default(true),
  /** Berhak upah lembur (0055): bila tidak, lembur ditolak & tidak dibayar. */
  overtimeEligible: boolean("overtime_eligible").notNull().default(true),
  /** Usia pensiun khusus karyawan (0056); kosong = ikut kebijakan perusahaan. */
  retirementAge: smallint("retirement_age"),
  bankName: text("bank_name"),
  bankAccountName: text("bank_account_name"),
  joinDate: date("join_date").notNull(),
  resignDate: date("resign_date"),
  resignReason: text("resign_reason", { enum: RESIGN_REASONS }),
  resignNote: text("resign_note"),
  address: text("address"),
  emergencyContact: text("emergency_contact"),
  emergencyPhone: text("emergency_phone"),
  birthPlace: text("birth_place"),
  religion: text("religion", { enum: RELIGIONS }),
  maritalStatus: text("marital_status", { enum: MARITAL_STATUSES }),
  bloodType: text("blood_type", { enum: ["A", "B", "AB", "O"] }),
  rhesus: text("rhesus", { enum: ["+", "-"] }),
  nationality: text("nationality").notNull().default("WNI"),
  heightCm: smallint("height_cm"),
  weightKg: smallint("weight_kg"),
  personalEmail: text("personal_email"),
  personalPhone: text("personal_phone"),
  /** Alamat domisili bila berbeda dengan alamat KTP (`address`). */
  domicileAddress: text("domicile_address"),
  kkNoEnc: text("kk_no_enc"),
  gradeId: uuid("grade_id"),
  /** Jadwal kerja bawaan (dapat diganti per rentang tanggal lewat penugasan shift). */
  scheduleId: uuid("schedule_id"),
  /** Lokasi kerja untuk geofence absensi. */
  workLocationId: uuid("work_location_id"),
  /** Kode kartu/badge untuk kiosk & mesin absensi. */
  badgeCode: text("badge_code"),
  attendancePinHash: text("attendance_pin_hash"),
  /** PIN slip gaji (hash), percobaan gagal, kunci sementara, dan sesi buka slip. */
  payslipPinHash: text("payslip_pin_hash"),
  payslipPinFailed: smallint("payslip_pin_failed").notNull().default(0),
  payslipPinLockedUntil: timestamp("payslip_pin_locked_until", { withTimezone: true }),
  payslipUnlockedUntil: timestamp("payslip_unlocked_until", { withTimezone: true }),
  /** OTP email pembuka slip (hash), kedaluwarsa & waktu kirim terakhir. */
  payslipOtpHash: text("payslip_otp_hash"),
  payslipOtpExpires: timestamp("payslip_otp_expires", { withTimezone: true }),
  payslipOtpSentAt: timestamp("payslip_otp_sent_at", { withTimezone: true }),
  /** Tag bebas (mis. "Remote", "Gedung B"). */
  tags: text("tags").array().notNull().default([]),
  active: boolean("active").notNull().default(true),
  /** Calon karyawan dari rekrutmen: belum aktif sampai kontraknya dimulai. */
  pendingStart: boolean("pending_start").notNull().default(false),
  employmentType: text("employment_type", { enum: EMPLOYMENT_TYPES }),
  /** Rekaman asal di perusahaan grup lain (mutasi antar perusahaan). */
  transferredFromId: uuid("transferred_from_id"),
  applicantId: uuid("applicant_id"),
  ...audit,
});

export const salaryComponents = pgTable("salary_components", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["allowance", "deduction"] }).notNull(),
  fixed: boolean("fixed").notNull().default(false),
  taxable: boolean("taxable").notNull().default(true),
  accountId: uuid("account_id"),
  active: boolean("active").notNull().default(true),
  /** fixed_amount = nilai tetap; per_attendance_day = tarif × hari hadir; attendance_premium = premi kehadiran. */
  calc: text("calc", { enum: ["fixed_amount", "per_attendance_day", "attendance_premium"] })
    .notNull()
    .default("fixed_amount"),
  /** Nilai bawaan (tarif per hari / premi) bila tidak diisi di kontrak. */
  rate: numeric("rate", { precision: 20, scale: 2 }),
  /** Berlaku untuk semua karyawan tanpa ditambahkan ke kontrak. */
  autoAssign: boolean("auto_assign").notNull().default(false),
  premiumMaxLate: integer("premium_max_late"),
  premiumMaxAbsent: integer("premium_max_absent"),
  ...audit,
});

/** Kebijakan usia pensiun per perusahaan (0056). */
export const retirementPolicies = pgTable("retirement_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  retirementAge: smallint("retirement_age").notNull().default(56),
  dateRule: text("date_rule", { enum: ["birthday", "end_of_month", "next_month_start"] })
    .notNull()
    .default("end_of_month"),
  reminderMonths: smallint("reminder_months").notNull().default(6),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Pengecualian usia pensiun per jabatan / golongan / departemen (0056). */
export const retirementRules = pgTable("retirement_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  kind: text("kind", { enum: ["job", "grade", "department"] }).notNull(),
  refId: uuid("ref_id").notNull(),
  retirementAge: smallint("retirement_age").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Jenis kontrak kerja (master): PKWT, PKWTT, harian lepas, magang, kemitraan, dst. Dokumen menyimpan `code`. */
export const contractTypes = pgTable("contract_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  legalBasis: text("legal_basis"),
  /** Wajib tanggal berakhir (waktu tertentu); ikut pengingat kontrak berakhir. */
  fixedTerm: boolean("fixed_term").notNull().default(false),
  /** Batas masa satu kontrak dalam bulan; null = tanpa batas. */
  maxMonths: integer("max_months"),
  documentTitle: text("document_title"),
  sequence: integer("sequence").notNull().default(10),
  isSystem: boolean("is_system").notNull().default(false),
  active: boolean("active").notNull().default(true),
  /** Penggajian (0054): ikut payroll, BPJS per program, kategori PPh 21, THR, lembur, pesangon. */
  inPayroll: boolean("in_payroll").notNull().default(true),
  bpjsKes: boolean("bpjs_kes").notNull().default(true),
  bpjsJkk: boolean("bpjs_jkk").notNull().default(true),
  bpjsJkm: boolean("bpjs_jkm").notNull().default(true),
  bpjsJht: boolean("bpjs_jht").notNull().default(true),
  bpjsJp: boolean("bpjs_jp").notNull().default(true),
  pph21Category: text("pph21_category", {
    enum: ["auto", "permanent", "non_permanent", "non_employee", "none"],
  })
    .notNull()
    .default("auto"),
  thr: boolean("thr").notNull().default(true),
  severance: text("severance", { enum: ["pesangon", "compensation", "none"] })
    .notNull()
    .default("pesangon"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contracts = pgTable("contracts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  name: text("name").notNull(),
  contractType: text("contract_type").notNull().default("pkwtt"),
  dateStart: date("date_start").notNull(),
  dateEnd: date("date_end"),
  wage: numeric("wage", { precision: 20, scale: 2 }).notNull(),
  /** Golongan upah & gaji pokok standarnya saat kontrak dibuat (mengikuti standar bila wage = gradeBaseWage). */
  gradeId: uuid("grade_id"),
  gradeBaseWage: numeric("grade_base_wage", { precision: 20, scale: 2 }),
  /** Masa percobaan PKWTT (bulan) & hasil evaluasinya. */
  probationMonths: smallint("probation_months"),
  probationEnd: date("probation_end"),
  probationResult: text("probation_result", { enum: ["passed", "failed"] }),
  probationNote: text("probation_note"),
  probationDecidedAt: timestamp("probation_decided_at", { withTimezone: true }),
  probationDecidedBy: uuid("probation_decided_by"),
  /** monthly = gaji bulanan; daily = upah per hari kerja; piece = tarif per satuan hasil kerja (borongan). */
  wageType: text("wage_type", { enum: ["monthly", "daily", "piece"] })
    .notNull()
    .default("monthly"),
  state: text("state", { enum: ["draft", "running", "closed", "cancel"] })
    .notNull()
    .default("draft"),
  note: text("note"),
  /** gross = PPh 21 dipotong dari gaji; gross_up = ditanggung perusahaan lewat tunjangan PPh 21. */
  taxMethod: text("tax_method", { enum: ["gross", "gross_up"] })
    .notNull()
    .default("gross"),
  /** Dokumen kontrak dari template (isi terkunci setelah ada tanda tangan). */
  templateId: uuid("template_id"),
  body: text("body"),
  bodyCustom: boolean("body_custom").notNull().default(false),
  documentTitle: text("document_title"),
  signerName: text("signer_name"),
  signerTitle: text("signer_title"),
  signCity: text("sign_city"),
  signState: text("sign_state", { enum: ["unsigned", "pending", "partial", "signed"] })
    .notNull()
    .default("unsigned"),
  signMethod: text("sign_method", { enum: ["digital", "manual", "external"] }),
  signRequestedAt: timestamp("sign_requested_at", { withTimezone: true }),
  documentHash: text("document_hash"),
  verifyCode: text("verify_code"),
  signedFileName: text("signed_file_name"),
  signedFileType: text("signed_file_type"),
  signedUploadedAt: timestamp("signed_uploaded_at", { withTimezone: true }),
  signedUploadedBy: uuid("signed_uploaded_by"),
  /** Diisi saat kontrak diakhiri karena karyawan keluar (sumber tanggal & alasan keluar karyawan). */
  endReason: text("end_reason", {
    enum: ["resign", "end_contract", "termination", "retirement", "death", "other", "group_transfer"],
  }),
  endNote: text("end_note"),
  preExitState: text("pre_exit_state", { enum: ["running", "closed"] }),
  preExitDateEnd: date("pre_exit_date_end"),
  ...audit,
});

/** Template dokumen kontrak kerja dengan placeholder `{kunci}` yang diisi dari data karyawan & kontrak. */
export const contractTemplates = pgTable("contract_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  contractType: text("contract_type"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  signerName: text("signer_name"),
  signerTitle: text("signer_title"),
  city: text("city"),
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  ...audit,
});

/** Template surat SDM: pengangkatan, SK mutasi/promosi, keterangan kerja. */
export const letterTemplates = pgTable("letter_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  kind: text("kind", { enum: ["appointment", "decree", "reference"] }).notNull(),
  name: text("name").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  signerName: text("signer_name"),
  signerTitle: text("signer_title"),
  city: text("city"),
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const contractSignatures = pgTable("contract_signatures", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  contractId: uuid("contract_id").notNull(),
  role: text("role", { enum: ["company", "employee"] }).notNull(),
  signerName: text("signer_name").notNull(),
  signerTitle: text("signer_title"),
  signerUserId: uuid("signer_user_id"),
  image: bytea("image").notNull(),
  inPerson: boolean("in_person").notNull().default(false),
  ip: text("ip"),
  userAgent: text("user_agent"),
  documentHash: text("document_hash").notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Berkas kontrak bertanda tangan (dipisah dari `contracts` agar tidak ikut termuat). */
export const contractSignedFiles = pgTable("contract_signed_files", {
  contractId: uuid("contract_id").primaryKey(),
  tenantId: tenantId(),
  data: bytea("data").notNull(),
});

export const contractAllowances = pgTable("contract_allowances", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  contractId: uuid("contract_id").notNull(),
  componentId: uuid("component_id").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
});

/** Hari libur; `companyId` null = berlaku untuk semua perusahaan tenant. */
export const publicHolidays = pgTable("public_holidays", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id"),
  date: date("date").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["national", "collective", "company"] })
    .notNull()
    .default("national"),
  source: text("source", { enum: ["manual", "import"] })
    .notNull()
    .default("manual"),
  ...audit,
});

export const leaveTypes = pgTable("leave_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  name: text("name").notNull(),
  paid: boolean("paid").notNull().default(true),
  requiresAllocation: boolean("requires_allocation").notNull().default(true),
  active: boolean("active").notNull().default(true),
  code: text("code"),
  allowHalfDay: boolean("allow_half_day").notNull().default(true),
  maxConsecutiveDays: numeric("max_consecutive_days", { precision: 6, scale: 2 }),
  allowNegative: boolean("allow_negative").notNull().default(false),
  negativeLimit: numeric("negative_limit", { precision: 6, scale: 2 }).notNull().default("0"),
  requiresAttachment: boolean("requires_attachment").notNull().default(false),
  /** true = durasi hari kalender (mis. cuti melahirkan), false = hari kerja. */
  countCalendarDays: boolean("count_calendar_days").notNull().default(false),
  employeeRequestable: boolean("employee_requestable").notNull().default(true),
  ...audit,
});

export const LEAVE_ALLOCATION_SOURCES = ["manual", "accrual", "carry_over", "compensatory"] as const;

export const leaveAllocations = pgTable("leave_allocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  leaveTypeId: uuid("leave_type_id").notNull(),
  days: numeric("days", { precision: 6, scale: 2 }).notNull(),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  note: text("note"),
  source: text("source", { enum: LEAVE_ALLOCATION_SOURCES }).notNull().default("manual"),
  accrualPlanId: uuid("accrual_plan_id"),
  /** Periode akrual/carry-over (YYYY atau YYYY-MM). */
  period: text("period"),
  overtimeId: uuid("overtime_id"),
  ...audit,
});

export const leaveRequests = pgTable("leave_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  leaveTypeId: uuid("leave_type_id").notNull(),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  days: numeric("days", { precision: 6, scale: 2 }).notNull(),
  reason: text("reason"),
  state: text("state", { enum: ["confirm", "approved", "refused", "cancel"] })
    .notNull()
    .default("confirm"),
  approvedBy: uuid("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvalStep: smallint("approval_step").notNull().default(1),
  approvalLevels: smallint("approval_levels").notNull().default(1),
  halfDay: text("half_day", { enum: ["am", "pm"] }),
  attachment: bytea("attachment"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
  delegateEmployeeId: uuid("delegate_employee_id"),
  delegateNote: text("delegate_note"),
  bulkId: uuid("bulk_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const leaveAccrualPlans = pgTable("leave_accrual_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  leaveTypeId: uuid("leave_type_id").notNull(),
  name: text("name").notNull(),
  frequency: text("frequency", { enum: ["monthly", "yearly"] })
    .notNull()
    .default("yearly"),
  daysPerPeriod: numeric("days_per_period", { precision: 6, scale: 2 }).notNull(),
  startAfterMonths: integer("start_after_months").notNull().default(0),
  maxBalance: numeric("max_balance", { precision: 6, scale: 2 }),
  carryOver: text("carry_over", { enum: ["none", "all", "limited"] })
    .notNull()
    .default("none"),
  carryOverMax: numeric("carry_over_max", { precision: 6, scale: 2 }),
  carryOverExpiryMonths: integer("carry_over_expiry_months"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const leaveAccrualAssignments = pgTable("leave_accrual_assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  planId: uuid("plan_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  dateFrom: date("date_from").notNull(),
});

export const leaveBlockDates = pgTable("leave_block_dates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  departmentId: uuid("department_id"),
  reason: text("reason").notNull(),
  ...audit,
});

export const attendances = pgTable("attendances", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  checkIn: timestamp("check_in", { withTimezone: true }).notNull(),
  checkOut: timestamp("check_out", { withTimezone: true }),
  latitude: numeric("latitude", { precision: 9, scale: 6 }),
  longitude: numeric("longitude", { precision: 9, scale: 6 }),
  source: text("source", { enum: ["web", "manual", "import", "kiosk", "device", "request"] })
    .notNull()
    .default("web"),
  state: text("state", { enum: ["draft", "validated", "refused"] })
    .notNull()
    .default("validated"),
  checkOutLatitude: numeric("check_out_latitude", { precision: 9, scale: 6 }),
  checkOutLongitude: numeric("check_out_longitude", { precision: 9, scale: 6 }),
  ip: text("ip"),
  userAgent: text("user_agent"),
  photo: bytea("photo"),
  photoType: text("photo_type"),
  workLocationId: uuid("work_location_id"),
  distanceM: integer("distance_m"),
  autoCheckout: boolean("auto_checkout").notNull().default(false),
  note: text("note"),
  validatedBy: uuid("validated_by"),
  validatedAt: timestamp("validated_at", { withTimezone: true }),
  deviceId: uuid("device_id"),
  createdAt: audit.createdAt,
});

export const workLocations = pgTable("work_locations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  branchId: uuid("branch_id"),
  latitude: numeric("latitude", { precision: 9, scale: 6 }).notNull(),
  longitude: numeric("longitude", { precision: 9, scale: 6 }).notNull(),
  radiusM: integer("radius_m").notNull().default(100),
  enforceGeofence: boolean("enforce_geofence").notNull().default(false),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const attendanceDevices = pgTable("attendance_devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  serial: text("serial"),
  workLocationId: uuid("work_location_id"),
  keyHash: text("key_hash").notNull(),
  active: boolean("active").notNull().default(true),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  ...audit,
});

export const REQUEST_STATES = ["confirm", "approved", "refused", "cancel"] as const;

export const attendanceRequests = pgTable("attendance_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  kind: text("kind", { enum: ["correction", "business_trip", "wfh"] })
    .notNull()
    .default("correction"),
  date: date("date").notNull(),
  checkIn: timestamp("check_in", { withTimezone: true }).notNull(),
  checkOut: timestamp("check_out", { withTimezone: true }),
  reason: text("reason").notNull(),
  attachment: bytea("attachment"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
  state: text("state", { enum: REQUEST_STATES }).notNull().default("confirm"),
  approvalStep: smallint("approval_step").notNull().default(1),
  approvalLevels: smallint("approval_levels").notNull().default(1),
  attendanceId: uuid("attendance_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const shiftRequests = pgTable("shift_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  scheduleId: uuid("schedule_id").notNull(),
  /** Jadwal karyawan saat diajukan (deteksi perubahan jadwal sebelum disetujui). */
  currentScheduleId: uuid("current_schedule_id"),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  reason: text("reason"),
  state: text("state", { enum: REQUEST_STATES }).notNull().default("confirm"),
  approvalStep: smallint("approval_step").notNull().default(1),
  approvalLevels: smallint("approval_levels").notNull().default(1),
  assignmentId: uuid("assignment_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const overtimes = pgTable("overtimes", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  date: date("date").notNull(),
  hours: numeric("hours", { precision: 5, scale: 2 }).notNull(),
  dayType: text("day_type", { enum: ["workday", "rest_day"] })
    .notNull()
    .default("workday"),
  description: text("description"),
  payslipId: uuid("payslip_id"),
  state: text("state", { enum: ["confirm", "approved", "refused"] })
    .notNull()
    .default("approved"),
  approvalStep: smallint("approval_step").notNull().default(1),
  approvalLevels: smallint("approval_levels").notNull().default(0),
  /** Dijadikan cuti pengganti: tidak dibayar di payroll. */
  compensated: boolean("compensated").notNull().default(false),
  source: text("source", { enum: ["manual", "attendance"] })
    .notNull()
    .default("manual"),
  attendanceId: uuid("attendance_id"),
  /** Jam hasil hitung absensi; `hours` = jam diajukan/disetujui (atasan boleh mengurangi). */
  computedHours: numeric("computed_hours", { precision: 5, scale: 2 }),
  ...audit,
});

/** Batas upah BPJS & tarif JKK yang berlaku mulai tanggal tertentu (run memakai nilai pada awal periodenya). */
export const payrollParameters = pgTable("payroll_parameters", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  effectiveFrom: date("effective_from").notNull(),
  kesWageCap: numeric("kes_wage_cap", { precision: 20, scale: 2 }).notNull(),
  jpWageCap: numeric("jp_wage_cap", { precision: 20, scale: 2 }).notNull(),
  jkkRate: numeric("jkk_rate", { precision: 5, scale: 2 }).notNull(),
  note: text("note"),
  ...audit,
});

export const payrollSettings = pgTable("payroll_settings", {
  companyId: uuid("company_id").primaryKey(),
  tenantId: tenantId(),
  jkkRate: numeric("jkk_rate", { precision: 5, scale: 2 }).notNull().default("0.24"),
  kesWageCap: numeric("kes_wage_cap", { precision: 20, scale: 2 }).notNull().default("12000000"),
  jpWageCap: numeric("jp_wage_cap", { precision: 20, scale: 2 }).notNull().default("10547400"),
  /** Kode objek pajak bawaan BP21: pegawai tidak tetap & bukan pegawai (kosong = diisi per bukti potong). */
  bp21NonPermanentCode: text("bp21_non_permanent_code"),
  bp21NonEmployeeCode: text("bp21_non_employee_code"),
  /** Persetujuan sebelum payroll run diposting, mutasi diterapkan, penawaran kerja dikirim. */
  payrollRunApproval: boolean("payroll_run_approval").notNull().default(false),
  movementApproval: boolean("movement_approval").notNull().default(false),
  /** Karyawan keluar (offboarding) wajib disetujui lewat mesin persetujuan (kategori OFFBOARD). */
  offboardingApproval: boolean("offboarding_approval").notNull().default(false),
  jobOfferApproval: boolean("job_offer_approval").notNull().default(false),
  applicantRetentionMonths: smallint("applicant_retention_months"),
  payslipPinRequired: boolean("payslip_pin_required").notNull().default(false),
  /** Ulang tahun (tanggal & bulan) & masa kerja tampil di kalender karyawan. */
  celebrationsVisible: boolean("celebrations_visible").notNull().default(true),
  /** Ucapan ulang tahun & masa kerja otomatis ke karyawan & atasan pada hari H. */
  celebrationNotify: boolean("celebration_notify").notNull().default(true),
  salaryExpenseAccountId: uuid("salary_expense_account_id").notNull(),
  bpjsKesExpenseAccountId: uuid("bpjs_kes_expense_account_id").notNull(),
  bpjsTkExpenseAccountId: uuid("bpjs_tk_expense_account_id").notNull(),
  salaryPayableAccountId: uuid("salary_payable_account_id").notNull(),
  pph21PayableAccountId: uuid("pph21_payable_account_id").notNull(),
  bpjsKesPayableAccountId: uuid("bpjs_kes_payable_account_id").notNull(),
  bpjsTkPayableAccountId: uuid("bpjs_tk_payable_account_id").notNull(),
  journalId: uuid("journal_id").notNull(),
  timezone: text("timezone").notNull().default("Asia/Jakarta"),
  employeeLoanAccountId: uuid("employee_loan_account_id"),
  /** Akun pendapatan bunga pinjaman karyawan. */
  loanInterestAccountId: uuid("loan_interest_account_id"),
  /** Akun Uang Muka Karyawan (kasbon); kosong = akun piutang karyawan. */
  employeeAdvanceAccountId: uuid("employee_advance_account_id"),
  /** Master tarif lembur (`OvertimeRates`); kosong = PP 35/2021 pola 5 hari kerja. */
  overtimeRates: jsonb("overtime_rates").$type<{
    divisor: number;
    workday: { upToHour: number | null; multiplier: number }[];
    rest_day: { upToHour: number | null; multiplier: number }[];
  } | null>(),
  leaveApprovalLevels: smallint("leave_approval_levels").notNull().default(1),
  overtimeApprovalLevels: smallint("overtime_approval_levels").notNull().default(0),
  casualFullBpjsMonths: smallint("casual_full_bpjs_months").notNull().default(3),
  expenseApprovalLevels: smallint("expense_approval_levels").notNull().default(1),
  thrComponentId: uuid("thr_component_id"),
  retroComponentId: uuid("retro_component_id"),
  /** Rekening perusahaan yang didebet untuk transfer gaji (file unggah bank). */
  transferSourceAccount: text("transfer_source_account"),
  /** Kode perusahaan/corporate ID di internet banking bisnis. */
  transferCompanyCode: text("transfer_company_code"),
  /** Absensi baru berstatus draft sampai divalidasi; payroll hanya membaca yang tervalidasi. */
  attendanceValidation: boolean("attendance_validation").notNull().default(false),
  overtimeFromAttendance: boolean("overtime_from_attendance").notNull().default(false),
  overtimeMinMinutes: integer("overtime_min_minutes").notNull().default(30),
  overtimeRoundMinutes: integer("overtime_round_minutes").notNull().default(30),
  overtimeMaxHours: integer("overtime_max_hours").notNull().default(4),
  overtimeCountEarly: boolean("overtime_count_early").notNull().default(false),
  /** Absensi s.d. tanggal ini terkunci. */
  attendanceLockDate: date("attendance_lock_date"),
  autoCheckoutHours: smallint("auto_checkout_hours"),
  attendanceApprovalLevels: smallint("attendance_approval_levels").notNull().default(1),
  updatedAt: audit.updatedAt,
});

export const payrollRuns = pgTable("payroll_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  paymentDate: date("payment_date").notNull(),
  state: text("state", { enum: ["draft", "done", "paid", "cancel"] })
    .notNull()
    .default("draft"),
  accountMoveId: uuid("account_move_id"),
  paymentMoveId: uuid("payment_move_id"),
  createdBy: uuid("created_by"),
  /** correction = payroll koreksi (off-cycle) atas payroll reguler `correctsRunId` yang sudah diposting. */
  kind: text("kind", { enum: ["regular", "correction"] })
    .notNull()
    .default("regular"),
  correctsRunId: uuid("corrects_run_id"),
  ...audit,
  approvalRequestId: uuid("approval_request_id"),
});

export const payslips = pgTable("payslips", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  runId: uuid("run_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  contractId: uuid("contract_id").notNull(),
  ptkpStatus: text("ptkp_status", { enum: PTKP_STATUSES }).notNull(),
  hasNpwp: boolean("has_npwp").notNull(),
  terCategory: text("ter_category").notNull(),
  terRate: numeric("ter_rate", { precision: 5, scale: 2 }),
  isFinal: boolean("is_final").notNull().default(false),
  /** Kategori PPh 21 (0054): bukti potong A1/BPMP hanya untuk pegawai tetap. */
  taxCategory: text("tax_category", { enum: ["permanent", "non_permanent", "non_employee", "none"] })
    .notNull()
    .default("permanent"),
  workingDays: integer("working_days").notNull().default(0),
  unpaidDays: numeric("unpaid_days", { precision: 6, scale: 2 }).notNull().default("0"),
  earnings: numeric("earnings", { precision: 20, scale: 2 }).notNull().default("0"),
  gross: numeric("gross", { precision: 20, scale: 2 }).notNull().default("0"),
  pph21: numeric("pph21", { precision: 20, scale: 2 }).notNull().default("0"),
  employeeBpjs: numeric("employee_bpjs", { precision: 20, scale: 2 }).notNull().default("0"),
  employerBpjs: numeric("employer_bpjs", { precision: 20, scale: 2 }).notNull().default("0"),
  employeePension: numeric("employee_pension", { precision: 20, scale: 2 }).notNull().default("0"),
  deductions: numeric("deductions", { precision: 20, scale: 2 }).notNull().default("0"),
  net: numeric("net", { precision: 20, scale: 2 }).notNull().default("0"),
  annual: jsonb("annual"),
  branchId: uuid("branch_id"),
  businessUnitId: uuid("business_unit_id"),
  /** Dasar upah iuran BPJS bulan ini (upah sebelum batas per program). */
  bpjsWage: numeric("bpjs_wage", { precision: 20, scale: 2 }).notNull().default("0"),
  /** Iuran & dasar upah per program: BPJS Kesehatan dan BPJS Ketenagakerjaan (JHT, JKK, JKM, JP). */
  kesEmployee: numeric("kes_employee", { precision: 20, scale: 2 }).notNull().default("0"),
  kesEmployer: numeric("kes_employer", { precision: 20, scale: 2 }).notNull().default("0"),
  tkEmployee: numeric("tk_employee", { precision: 20, scale: 2 }).notNull().default("0"),
  tkEmployer: numeric("tk_employer", { precision: 20, scale: 2 }).notNull().default("0"),
  bpjsKesWage: numeric("bpjs_kes_wage", { precision: 20, scale: 2 }).notNull().default("0"),
  bpjsTkWage: numeric("bpjs_tk_wage", { precision: 20, scale: 2 }).notNull().default("0"),
  emailedAt: timestamp("emailed_at", { withTimezone: true }),
  emailError: text("email_error"),
  /** Gaji ditahan: tidak ikut transfer & pembayaran payroll sampai dilepas (dibayar terpisah). */
  holdReason: text("hold_reason"),
  heldAt: timestamp("held_at", { withTimezone: true }),
  heldBy: uuid("held_by"),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  releaseMoveId: uuid("release_move_id"),
  ...audit,
});

export const payslipLines = pgTable("payslip_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  payslipId: uuid("payslip_id").notNull(),
  sequence: integer("sequence").notNull().default(0),
  code: text("code").notNull(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  componentId: uuid("component_id"),
  loanId: uuid("loan_id"),
  /** Baris bunga pinjaman (bukan pokok). */
  loanInterest: boolean("loan_interest").notNull().default(false),
  expenseClaimId: uuid("expense_claim_id"),
  advanceId: uuid("advance_id"),
  benefitPlanId: uuid("benefit_plan_id"),
});

export const payslipInputs = pgTable("payslip_inputs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  payslipId: uuid("payslip_id").notNull(),
  componentId: uuid("component_id").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  description: text("description"),
  /** manual = diisi pengguna; thr/retro = dihitung otomatis (rincian di detail). */
  source: text("source", { enum: ["manual", "thr", "retro"] })
    .notNull()
    .default("manual"),
  detail: jsonb("detail"),
});

export const workSchedules = pgTable("work_schedules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  toleranceMinutes: integer("tolerance_minutes").notNull().default(0),
  penaltyPerMinute: numeric("penalty_per_minute", { precision: 18, scale: 2 }).notNull().default("0"),
  penaltyPerOccurrence: numeric("penalty_per_occurrence", { precision: 18, scale: 2 }).notNull().default("0"),
  workDays: smallint("work_days").array().notNull().default([1, 2, 3, 4, 5]),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const shiftAssignments = pgTable("shift_assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  scheduleId: uuid("schedule_id").notNull(),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  ...audit,
});

/** Jejak persetujuan berjenjang (cuti & lembur). */
export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  resModel: text("res_model", {
    enum: ["leave_request", "overtime", "expense_claim", "attendance_request", "shift_request"],
  }).notNull(),
  resId: uuid("res_id").notNull(),
  step: smallint("step").notNull(),
  userId: uuid("user_id"),
  decision: text("decision", { enum: ["approved", "refused"] }).notNull(),
  note: text("note"),
  createdAt: audit.createdAt,
});

export const employeeLoans = pgTable("employee_loans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  name: text("name").notNull(),
  principal: numeric("principal", { precision: 20, scale: 2 }).notNull(),
  installment: numeric("installment", { precision: 20, scale: 2 }).notNull(),
  startPeriod: text("start_period").notNull(),
  state: text("state", { enum: ["draft", "running", "done", "cancel"] })
    .notNull()
    .default("draft"),
  disbursementDate: date("disbursement_date"),
  disbursementMoveId: uuid("disbursement_move_id"),
  note: text("note"),
  /** Bunga: tanpa bunga, flat, atau anuitas (% per tahun, tenor bulan). */
  interestMethod: text("interest_method", { enum: ["none", "flat", "annuity"] })
    .notNull()
    .default("none"),
  interestRate: numeric("interest_rate", { precision: 6, scale: 3 }).notNull().default("0"),
  tenorMonths: smallint("tenor_months"),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Aset perusahaan yang dipegang karyawan (serah terima & pengembalian; wajib kembali saat offboarding). */
export const employeeAssets = pgTable("employee_assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  assetId: uuid("asset_id"),
  name: text("name").notNull(),
  code: text("code"),
  issuedDate: date("issued_date").notNull(),
  conditionOut: text("condition_out"),
  returnedDate: date("returned_date"),
  conditionIn: text("condition_in"),
  state: text("state", { enum: ["held", "returned", "lost"] })
    .notNull()
    .default("held"),
  note: text("note"),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Pengajuan keluar (`exit`) atau persetujuan Full & Final (`settlement`) dengan cuplikan F&F saat diajukan. */
export const offboardingRequests = pgTable("offboarding_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  kind: text("kind", { enum: ["exit", "settlement"] }).notNull(),
  state: text("state", { enum: ["pending", "approved", "refused", "cancel"] })
    .notNull()
    .default("pending"),
  payload: jsonb("payload").$type<Record<string, unknown> | null>(),
  settlement: jsonb("settlement").$type<Record<string, unknown>>().notNull(),
  net: numeric("net", { precision: 20, scale: 2 }).notNull().default("0"),
  approvalRequestId: uuid("approval_request_id"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Kasbon (uang muka karyawan): ajukan → setujui → cairkan → pertanggungjawabkan dengan klaim → selesai. */
export const employeeAdvances = pgTable("employee_advances", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  name: text("name").notNull(),
  date: date("date").notNull(),
  purpose: text("purpose").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  settleBy: date("settle_by").notNull(),
  state: text("state", {
    enum: ["draft", "confirm", "approved", "refused", "paid", "settled", "cancel"],
  })
    .notNull()
    .default("draft"),
  approvalRequestId: uuid("approval_request_id"),
  disbursementDate: date("disbursement_date"),
  disbursementMoveId: uuid("disbursement_move_id"),
  settlementDate: date("settlement_date"),
  settlementMoveId: uuid("settlement_move_id"),
  remainderMethod: text("remainder_method", { enum: ["return", "payslip"] }),
  remainder: numeric("remainder", { precision: 20, scale: 2 }).notNull().default("0"),
  payslipId: uuid("payslip_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Hasil kerja borongan (satuan) per tanggal. */
export const workEntries = pgTable("work_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  date: date("date").notNull(),
  quantity: numeric("quantity", { precision: 18, scale: 4 }).notNull(),
  description: text("description"),
  payslipId: uuid("payslip_id"),
  ...audit,
});

export const severances = pgTable("severances", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  reason: text("reason").notNull(),
  endDate: date("end_date").notNull(),
  monthlyWage: numeric("monthly_wage", { precision: 20, scale: 2 }).notNull(),
  unusedLeaveDays: numeric("unused_leave_days", { precision: 6, scale: 2 }).notNull().default("0"),
  otherRights: numeric("other_rights", { precision: 20, scale: 2 }).notNull().default("0"),
  separationPay: numeric("separation_pay", { precision: 20, scale: 2 }).notNull().default("0"),
  result: jsonb("result").notNull(),
  gross: numeric("gross", { precision: 20, scale: 2 }).notNull(),
  tax: numeric("tax", { precision: 20, scale: 2 }).notNull(),
  net: numeric("net", { precision: 20, scale: 2 }).notNull(),
  state: text("state", { enum: ["draft", "posted", "cancel"] })
    .notNull()
    .default("draft"),
  moveId: uuid("move_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const expenseCategories = pgTable("expense_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  accountId: uuid("account_id").notNull(),
  /** Plafon per karyawan per tahun kalender (null = tanpa plafon). */
  annualLimit: numeric("annual_limit", { precision: 20, scale: 2 }),
  /** Objek PPh 21 bila dibayar lewat slip gaji. */
  taxable: boolean("taxable").notNull().default(false),
  /** Setiap baris klaim kategori ini wajib melampirkan bukti. */
  receiptRequired: boolean("receipt_required").notNull().default(false),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const EXPENSE_CLAIM_STATES = ["draft", "confirm", "approved", "refused", "paid", "cancel"] as const;

export const expenseClaims = pgTable("expense_claims", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  name: text("name").notNull(),
  date: date("date").notNull(),
  description: text("description"),
  state: text("state", { enum: EXPENSE_CLAIM_STATES }).notNull().default("draft"),
  approvalStep: smallint("approval_step").notNull().default(1),
  approvalLevels: smallint("approval_levels").notNull().default(1),
  payMethod: text("pay_method", { enum: ["payslip", "cash"] })
    .notNull()
    .default("payslip"),
  total: numeric("total", { precision: 20, scale: 2 }).notNull().default("0"),
  payslipId: uuid("payslip_id"),
  moveId: uuid("move_id"),
  /** Pertanggungjawaban kasbon (diselesaikan bersama kasbonnya). */
  advanceId: uuid("advance_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const expenseClaimLines = pgTable("expense_claim_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id"),
  tenantId: tenantId(),
  claimId: uuid("claim_id").notNull(),
  categoryId: uuid("category_id").notNull(),
  date: date("date").notNull(),
  amount: numeric("amount", { precision: 20, scale: 2 }).notNull(),
  note: text("note"),
  attachment: bytea("attachment"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
});

export const employeeChangeRequests = pgTable("employee_change_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  /** Nilai baru per field; nomor rekening disimpan terenkripsi (`bankAccountEnc`). */
  changes: jsonb("changes").$type<Record<string, string | null>>().notNull(),
  note: text("note"),
  state: text("state", { enum: ["confirm", "approved", "refused"] })
    .notNull()
    .default("confirm"),
  decidedBy: uuid("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  createdBy: uuid("created_by"),
  ...audit,
});

// ---- Rekrutmen, dokumen, checklist ----

export const jobOpenings = pgTable("job_openings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  jobId: uuid("job_id"),
  departmentId: uuid("department_id"),
  description: text("description"),
  quota: integer("quota").notNull().default(1),
  state: text("state", { enum: ["open", "closed"] })
    .notNull()
    .default("open"),
  dateOpen: date("date_open").notNull().defaultNow(),
  /** Diisi/dikosongkan trigger DB mengikuti status. */
  dateClose: date("date_close"),
  /** Tertutup otomatis karena kuota terpenuhi (bukan ditutup manual). */
  autoClosed: boolean("auto_closed").notNull().default(false),
  /** FPK (permintaan karyawan yang disetujui) asal lowongan. */
  approvalRequestId: uuid("approval_request_id"),
  targetDate: date("target_date"),
  wageMin: numeric("wage_min", { precision: 20, scale: 2 }),
  wageMax: numeric("wage_max", { precision: 20, scale: 2 }),
  /** Baris Man Power Planning asal lowongan. */
  manpowerPlanLineId: uuid("manpower_plan_line_id"),
  /** Usulan penambahan karyawan (FPK) asal lowongan. */
  hiringRequestId: uuid("hiring_request_id"),
  ...audit,
});

/** Usulan penambahan karyawan (FPK): dari baris MPP atau di luar rencana, disetujui sebelum lowongan dibuka. */
export const hiringRequests = pgTable("hiring_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  number: text("number"),
  departmentId: uuid("department_id").notNull(),
  jobId: uuid("job_id").notNull(),
  gradeId: uuid("grade_id"),
  kind: text("kind", { enum: ["new", "replacement"] })
    .notNull()
    .default("new"),
  quantity: smallint("quantity").notNull(),
  contractType: text("contract_type").notNull().default("pkwt"),
  wageMin: numeric("wage_min", { precision: 20, scale: 2 }),
  wageMax: numeric("wage_max", { precision: 20, scale: 2 }),
  targetDate: date("target_date"),
  reason: text("reason").notNull(),
  replacesEmployeeId: uuid("replaces_employee_id"),
  manpowerPlanLineId: uuid("manpower_plan_line_id"),
  unplanned: boolean("unplanned").notNull().default(false),
  state: text("state", { enum: ["draft", "in_approval", "approved", "refused", "cancel"] })
    .notNull()
    .default("draft"),
  approvalRequestId: uuid("approval_request_id"),
  requestedBy: uuid("requested_by"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  ...audit,
});

export const refuseReasons = pgTable("refuse_reasons", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  sequence: integer("sequence").notNull().default(10),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const APPLICANT_STAGES = ["new", "screening", "interview", "offer", "hired", "refused"] as const;

export const applicants = pgTable("applicants", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  openingId: uuid("opening_id").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  source: text("source", { enum: ["referral", "jobportal", "website", "walkin", "other"] })
    .notNull()
    .default("other"),
  stage: text("stage", { enum: APPLICANT_STAGES }).notNull().default("new"),
  expectedWage: numeric("expected_wage", { precision: 20, scale: 2 }),
  notes: text("notes"),
  refuseReason: text("refuse_reason"),
  refuseReasonId: uuid("refuse_reason_id"),
  employeeId: uuid("employee_id"),
  stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).notNull().defaultNow(),
  hiredAt: timestamp("hired_at", { withTimezone: true }),
  refusedStage: text("refused_stage", { enum: ["new", "screening", "interview", "offer"] }),
  /** UU PDP: persetujuan pemrosesan data & anonimisasi setelah masa retensi. */
  consentAt: timestamp("consent_at", { withTimezone: true }),
  consentSource: text("consent_source", { enum: ["form", "email", "paper", "portal", "other"] }),
  anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
  ...audit,
});

export const offerTemplates = pgTable("offer_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  body: text("body").notNull(),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const JOB_OFFER_STATES = ["draft", "sent", "accepted", "declined", "expired", "cancel"] as const;

export const jobOffers = pgTable("job_offers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  applicantId: uuid("applicant_id").notNull(),
  templateId: uuid("template_id"),
  number: text("number"),
  wage: numeric("wage", { precision: 20, scale: 2 }).notNull(),
  benefits: text("benefits"),
  contractType: text("contract_type").notNull().default("pkwtt"),
  contractEnd: date("contract_end"),
  startDate: date("start_date").notNull(),
  validUntil: date("valid_until").notNull(),
  body: text("body").notNull(),
  state: text("state", { enum: JOB_OFFER_STATES }).notNull().default("draft"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  respondedAt: timestamp("responded_at", { withTimezone: true }),
  responseNote: text("response_note"),
  createdBy: uuid("created_by"),
  ...audit,
  approvalRequestId: uuid("approval_request_id"),
});

export const EXIT_REASONS = [
  "compensation",
  "career",
  "manager",
  "workload",
  "environment",
  "work_life",
  "relocation",
  "study",
  "health",
  "family",
  "other",
] as const;

export const exitInterviews = pgTable("exit_interviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  date: date("date").notNull(),
  interviewerId: uuid("interviewer_id"),
  mainReason: text("main_reason", { enum: EXIT_REASONS }).notNull(),
  scores: jsonb("scores").$type<Record<string, number>>().notNull().default({}),
  wouldRejoin: boolean("would_rejoin"),
  wouldRecommend: boolean("would_recommend"),
  comment: text("comment"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const applicantInterviews = pgTable("applicant_interviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  applicantId: uuid("applicant_id").notNull(),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  interviewerId: uuid("interviewer_id"),
  location: text("location"),
  result: text("result"),
  score: smallint("score"),
  done: boolean("done").notNull().default(false),
  ...audit,
});

export const HR_DOCUMENT_KINDS = [
  "ktp",
  "npwp",
  "kk",
  "bpjs_kes",
  "bpjs_tk",
  "sim",
  "passport",
  "bank_book",
  "ijazah",
  "cv",
  "contract",
  "decree",
  "certificate",
  "warning",
  "other",
] as const;

export const hrDocuments = pgTable("hr_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id"),
  applicantId: uuid("applicant_id"),
  kind: text("kind", { enum: HR_DOCUMENT_KINDS }).notNull(),
  name: text("name").notNull(),
  file: bytea("file").notNull(),
  fileName: text("file_name").notNull(),
  fileType: text("file_type").notNull(),
  /** Nomor kartu/dokumen (mis. no. BPJS, SIM, paspor). */
  number: text("number"),
  issuedDate: date("issued_date"),
  expiryDate: date("expiry_date"),
  note: text("note"),
  createdBy: uuid("created_by"),
  ...audit,
});

const RESPONSIBLES = ["hr", "manager", "employee", "it"] as const;
const CHECKLIST_ACTIONS = ["severance", "deactivate_user", "return_assets"] as const;

export const hrChecklistTemplates = pgTable("hr_checklist_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  kind: text("kind", { enum: ["onboarding", "offboarding"] }).notNull(),
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const hrChecklistTemplateItems = pgTable("hr_checklist_template_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  templateId: uuid("template_id").notNull(),
  sequence: integer("sequence").notNull().default(0),
  name: text("name").notNull(),
  responsible: text("responsible", { enum: RESPONSIBLES }).notNull().default("hr"),
  dueDays: integer("due_days").notNull().default(0),
  action: text("action", { enum: CHECKLIST_ACTIONS }),
});

export const hrChecklists = pgTable("hr_checklists", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  kind: text("kind", { enum: ["onboarding", "offboarding"] }).notNull(),
  name: text("name").notNull(),
  baseDate: date("base_date").notNull(),
  state: text("state", { enum: ["open", "done"] })
    .notNull()
    .default("open"),
  ...audit,
});

export const hrChecklistTasks = pgTable("hr_checklist_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  checklistId: uuid("checklist_id").notNull(),
  sequence: integer("sequence").notNull().default(0),
  name: text("name").notNull(),
  responsible: text("responsible", { enum: RESPONSIBLES }).notNull(),
  responsibleUserId: uuid("responsible_user_id"),
  dueDate: date("due_date").notNull(),
  action: text("action", { enum: CHECKLIST_ACTIONS }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  doneBy: uuid("done_by"),
});

export const hrReminderLog = pgTable("hr_reminder_log", {
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  sentOn: date("sent_on").notNull(),
});

/** De-dup ucapan ulang tahun & masa kerja harian. */
export const hrCelebrationLog = pgTable("hr_celebration_log", {
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  sentOn: date("sent_on").notNull(),
});

/** Acara kalender perusahaan; `departmentId` null = seluruh perusahaan. */
export const companyEvents = pgTable("company_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  title: text("title").notNull(),
  kind: text("kind", { enum: ["event", "meeting", "deadline", "training", "other"] })
    .notNull()
    .default("event"),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  allDay: boolean("all_day").notNull().default(true),
  timeFrom: time("time_from"),
  timeTo: time("time_to"),
  location: text("location"),
  description: text("description"),
  departmentId: uuid("department_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

// ---- Kinerja, pelatihan, riwayat karir ----

export const appraisalTemplates = pgTable("appraisal_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  jobId: uuid("job_id"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const appraisalTemplateItems = pgTable("appraisal_template_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  templateId: uuid("template_id").notNull(),
  sequence: integer("sequence").notNull().default(0),
  name: text("name").notNull(),
  description: text("description"),
  weight: numeric("weight", { precision: 6, scale: 2 }).notNull(),
});

export const appraisalCycles = pgTable("appraisal_cycles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  dateStart: date("date_start").notNull(),
  dateEnd: date("date_end").notNull(),
  state: text("state", { enum: ["draft", "open", "closed"] })
    .notNull()
    .default("draft"),
  ...audit,
});

export const appraisals = pgTable("appraisals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  cycleId: uuid("cycle_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  templateId: uuid("template_id"),
  managerUserId: uuid("manager_user_id"),
  state: text("state", { enum: ["self", "manager", "calibration", "done"] })
    .notNull()
    .default("self"),
  selfScore: numeric("self_score", { precision: 4, scale: 2 }),
  managerScore: numeric("manager_score", { precision: 4, scale: 2 }),
  finalScore: numeric("final_score", { precision: 4, scale: 2 }),
  rating: text("rating", { enum: ["A", "B", "C", "D", "E"] }),
  employeeComment: text("employee_comment"),
  managerComment: text("manager_comment"),
  hrComment: text("hr_comment"),
  raisePercent: numeric("raise_percent", { precision: 5, scale: 2 }),
  selfSubmittedAt: timestamp("self_submitted_at", { withTimezone: true }),
  managerSubmittedAt: timestamp("manager_submitted_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  ...audit,
});

export const appraisalLines = pgTable("appraisal_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  appraisalId: uuid("appraisal_id").notNull(),
  sequence: integer("sequence").notNull().default(0),
  name: text("name").notNull(),
  weight: numeric("weight", { precision: 6, scale: 2 }).notNull(),
  selfScore: smallint("self_score"),
  managerScore: smallint("manager_score"),
  comment: text("comment"),
});

export const GOAL_METRICS = ["percent", "number", "currency", "boolean"] as const;

/** Sasaran bertingkat (perusahaan → departemen → karyawan) dengan check-in progres. */
export const performanceGoals = pgTable("performance_goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  parentId: uuid("parent_id"),
  cycleId: uuid("cycle_id"),
  employeeId: uuid("employee_id"),
  departmentId: uuid("department_id"),
  title: text("title").notNull(),
  description: text("description"),
  metric: text("metric", { enum: GOAL_METRICS }).notNull().default("percent"),
  startValue: numeric("start_value", { precision: 20, scale: 2 }).notNull().default("0"),
  targetValue: numeric("target_value", { precision: 20, scale: 2 }).notNull().default("100"),
  currentValue: numeric("current_value", { precision: 20, scale: 2 }).notNull().default("0"),
  unit: text("unit"),
  weight: numeric("weight", { precision: 6, scale: 2 }).notNull().default("1"),
  dueDate: date("due_date"),
  state: text("state", { enum: ["draft", "active", "done", "cancelled"] })
    .notNull()
    .default("active"),
  /** KPI otomatis (katalog `KPI_CATALOG`): nilai berjalan dihitung dari data untuk pemilik sasaran. */
  kpiCode: text("kpi_code"),
  periodFrom: date("period_from"),
  periodTo: date("period_to"),
  valueComputedAt: timestamp("value_computed_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...audit,
});

export const goalCheckins = pgTable("goal_checkins", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  goalId: uuid("goal_id").notNull(),
  value: numeric("value", { precision: 20, scale: 2 }).notNull(),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const FEEDBACK_RELATIONS = ["peer", "subordinate", "manager", "self", "other"] as const;

export const feedbackRequests = pgTable("feedback_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  cycleId: uuid("cycle_id"),
  subjectEmployeeId: uuid("subject_employee_id").notNull(),
  reviewerUserId: uuid("reviewer_user_id").notNull(),
  relation: text("relation", { enum: FEEDBACK_RELATIONS }).notNull(),
  state: text("state", { enum: ["pending", "submitted", "declined"] })
    .notNull()
    .default("pending"),
  scores: jsonb("scores").$type<Record<string, number>>().notNull().default({}),
  strengths: text("strengths"),
  improvements: text("improvements"),
  dueDate: date("due_date"),
  requestedBy: uuid("requested_by"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  ...audit,
});

export const employeeNotes = pgTable("employee_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  authorUserId: uuid("author_user_id").notNull(),
  body: text("body").notNull(),
  visibility: text("visibility", { enum: ["private", "hr"] })
    .notNull()
    .default("private"),
  ...audit,
});

export const announcements = pgTable("announcements", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  departmentId: uuid("department_id"),
  pinned: boolean("pinned").notNull().default(false),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  expiresAt: date("expires_at"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const announcementReads = pgTable("announcement_reads", {
  tenantId: tenantId(),
  announcementId: uuid("announcement_id").notNull(),
  userId: uuid("user_id").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  userId: uuid("user_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  link: text("link"),
  readAt: timestamp("read_at", { withTimezone: true }),
  /** Outbox email: pending → sent/failed (null = tidak dikirim lewat email). */
  emailState: text("email_state", { enum: ["pending", "sent", "failed", "skipped"] }),
  emailAttempts: smallint("email_attempts").notNull().default(0),
  emailedAt: timestamp("emailed_at", { withTimezone: true }),
  /** Outbox push web: pending → sent/failed (null = tidak dikirim sebagai push). */
  pushState: text("push_state", { enum: ["pending", "sent", "failed", "skipped"] }),
  createdAt: audit.createdAt,
});

/** Langganan push web per perangkat/browser pengguna. */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  userId: uuid("user_id").notNull(),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  failures: smallint("failures").notNull().default(0),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: audit.createdAt,
});

export const trainings = pgTable("trainings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  provider: text("provider"),
  dateStart: date("date_start").notNull(),
  dateEnd: date("date_end").notNull(),
  cost: numeric("cost", { precision: 20, scale: 2 }).notNull().default("0"),
  certificateValidMonths: integer("certificate_valid_months"),
  state: text("state", { enum: ["planned", "done", "cancel"] })
    .notNull()
    .default("planned"),
  description: text("description"),
  ...audit,
});

/** Katalog kompetensi (keterampilan/pengetahuan) tingkat 1–5. */
export const skills = pgTable("skills", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  name: text("name").notNull(),
  category: text("category"),
  description: text("description"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

/** Tingkat kompetensi yang dibutuhkan suatu jabatan. */
export const jobSkillRequirements = pgTable("job_skill_requirements", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  jobId: uuid("job_id").notNull(),
  skillId: uuid("skill_id").notNull(),
  requiredLevel: smallint("required_level").notNull(),
  createdAt: audit.createdAt,
});

/** Tingkat kompetensi yang dimiliki karyawan (dinilai manual atau dari pelatihan yang lulus). */
export const employeeSkills = pgTable("employee_skills", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  skillId: uuid("skill_id").notNull(),
  level: smallint("level").notNull(),
  assessedDate: date("assessed_date").notNull(),
  source: text("source", { enum: ["manual", "training"] })
    .notNull()
    .default("manual"),
  note: text("note"),
  updatedBy: uuid("updated_by"),
  ...audit,
});

/** Kompetensi yang diajarkan pelatihan: peserta yang lulus naik ke tingkat ini. */
export const trainingSkills = pgTable("training_skills", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  trainingId: uuid("training_id").notNull(),
  skillId: uuid("skill_id").notNull(),
  level: smallint("level").notNull(),
});

export const trainingParticipants = pgTable("training_participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  trainingId: uuid("training_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  state: text("state", { enum: ["enrolled", "completed", "absent"] })
    .notNull()
    .default("enrolled"),
  certificateDocumentId: uuid("certificate_document_id"),
  certificateExpiry: date("certificate_expiry"),
  createdAt: audit.createdAt,
});

export const EMPLOYEE_HISTORY_KINDS = [
  "join",
  "department",
  "job",
  "branch",
  "manager",
  "wage",
  "resign",
  "promotion",
  "demotion",
  "transfer",
  "grade",
  "warning",
  "number",
  "company",
  "employment_type",
] as const;

export const employeeHistory = pgTable("employee_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  date: date("date").notNull(),
  kind: text("kind", { enum: EMPLOYEE_HISTORY_KINDS }).notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const employeePhotos = pgTable("employee_photos", {
  employeeId: uuid("employee_id").primaryKey(),
  tenantId: tenantId(),
  photo: bytea("photo").notNull(),
  photoType: text("photo_type", { enum: ["image/jpeg", "image/png", "image/webp"] }).notNull(),
  updatedAt: audit.updatedAt,
});

export const FAMILY_RELATIONS = ["spouse", "child", "father", "mother", "sibling", "other"] as const;

export const employeeFamily = pgTable("employee_family", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  relation: text("relation", { enum: FAMILY_RELATIONS }).notNull(),
  name: text("name").notNull(),
  nikEnc: text("nik_enc"),
  gender: text("gender", { enum: ["male", "female"] }),
  birthPlace: text("birth_place"),
  birthDate: date("birth_date"),
  education: text("education"),
  occupation: text("occupation"),
  phone: text("phone"),
  dependent: boolean("dependent").notNull().default(false),
  bpjsCovered: boolean("bpjs_covered").notNull().default(false),
  alive: boolean("alive").notNull().default(true),
  note: text("note"),
  ...audit,
});

export const EDUCATION_LEVELS = [
  "sd",
  "smp",
  "sma",
  "d1",
  "d2",
  "d3",
  "d4",
  "s1",
  "s2",
  "s3",
  "other",
] as const;

export const employeeEducation = pgTable("employee_education", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  level: text("level", { enum: EDUCATION_LEVELS }).notNull(),
  institution: text("institution").notNull(),
  major: text("major"),
  yearStart: smallint("year_start"),
  yearEnd: smallint("year_end"),
  gpa: numeric("gpa", { precision: 4, scale: 2 }),
  documentId: uuid("document_id"),
  note: text("note"),
  ...audit,
});

export const employeeExperiences = pgTable("employee_experiences", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  employeeId: uuid("employee_id").notNull(),
  company: text("company").notNull(),
  position: text("position"),
  dateStart: date("date_start"),
  dateEnd: date("date_end"),
  reasonLeaving: text("reason_leaving"),
  note: text("note"),
  ...audit,
});

export const MOVEMENT_KINDS = [
  "promotion",
  "demotion",
  "transfer",
  "rotation",
  "wage_adjustment",
  "company_transfer",
] as const;

export const employeeMovements = pgTable("employee_movements", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  kind: text("kind", { enum: MOVEMENT_KINDS }).notNull(),
  decreeNo: text("decree_no"),
  effectiveDate: date("effective_date").notNull(),
  /** Mutasi antar perusahaan grup: perusahaan tujuan & rekaman karyawan baru di sana. */
  toCompanyId: uuid("to_company_id"),
  newEmployeeId: uuid("new_employee_id"),
  fromJobId: uuid("from_job_id"),
  toJobId: uuid("to_job_id"),
  fromDepartmentId: uuid("from_department_id"),
  toDepartmentId: uuid("to_department_id"),
  fromBranchId: uuid("from_branch_id"),
  toBranchId: uuid("to_branch_id"),
  fromManagerId: uuid("from_manager_id"),
  toManagerId: uuid("to_manager_id"),
  fromGradeId: uuid("from_grade_id"),
  toGradeId: uuid("to_grade_id"),
  oldWage: numeric("old_wage", { precision: 20, scale: 2 }),
  newWage: numeric("new_wage", { precision: 20, scale: 2 }),
  reason: text("reason"),
  state: text("state", { enum: ["draft", "done", "cancel"] })
    .notNull()
    .default("draft"),
  documentId: uuid("document_id"),
  contractId: uuid("contract_id"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  appliedBy: uuid("applied_by"),
  ...audit,
  approvalRequestId: uuid("approval_request_id"),
});

export const employeeWarnings = pgTable("employee_warnings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  level: text("level", { enum: ["sp1", "sp2", "sp3"] }).notNull(),
  decreeNo: text("decree_no"),
  date: date("date").notNull(),
  validUntil: date("valid_until").notNull(),
  reason: text("reason").notNull(),
  documentId: uuid("document_id"),
  createdBy: uuid("created_by"),
  ...audit,
});

/** Profil ekspor: kolom & filter yang disimpan per dataset (pribadi atau dipakai bersama). */
export const exportPresets = pgTable("export_presets", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  userId: uuid("user_id").notNull(),
  dataset: text("dataset").notNull(),
  name: text("name").notNull(),
  columns: text("columns").array().notNull(),
  filters: jsonb("filters").$type<Record<string, string>>().notNull().default({}),
  shared: boolean("shared").notNull().default(false),
  ...audit,
});

// ---- Mesin persetujuan generik ----

export const APPROVAL_FIELD_KEYS = [
  "date",
  "period",
  "quantity",
  "amount",
  "reference",
  "location",
  "contact",
  "description",
  "attachment",
] as const;
export type ApprovalFieldKey = (typeof APPROVAL_FIELD_KEYS)[number];
export type ApprovalFieldMode = "required" | "optional" | "none";

export const approvalCategories = pgTable("approval_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  prefix: text("prefix").notNull(),
  fields: jsonb("fields").$type<Partial<Record<ApprovalFieldKey, ApprovalFieldMode>>>().notNull().default({}),
  managerFirst: boolean("manager_first").notNull().default(true),
  approvalMode: text("approval_mode", { enum: ["sequential", "parallel"] })
    .notNull()
    .default("sequential"),
  minApprovals: smallint("min_approvals").notNull().default(0),
  sequence: integer("sequence").notNull().default(10),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const approvalCategoryApprovers = pgTable("approval_category_approvers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  categoryId: uuid("category_id").notNull(),
  sequence: integer("sequence").notNull().default(10),
  /** Salah satu: user atau peran (semua pemegang peran itu di perusahaan). */
  userId: uuid("user_id"),
  roleId: uuid("role_id"),
  label: text("label"),
  required: boolean("required").notNull().default(true),
  /** Batas nominal DoA: tahap berlaku bila nominal ≥ batas (null = selalu). */
  minAmount: numeric("min_amount", { precision: 20, scale: 2 }),
});

export const APPROVAL_REQUEST_STATES = ["draft", "submitted", "approved", "refused", "cancel"] as const;

export const approvalRequests = pgTable("approval_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  categoryId: uuid("category_id").notNull(),
  number: text("number"),
  subject: text("subject").notNull(),
  employeeId: uuid("employee_id"),
  requestedBy: uuid("requested_by"),
  state: text("state", { enum: APPROVAL_REQUEST_STATES }).notNull().default("draft"),
  date: date("date"),
  dateFrom: date("date_from"),
  dateTo: date("date_to"),
  quantity: numeric("quantity", { precision: 12, scale: 2 }),
  amount: numeric("amount", { precision: 20, scale: 2 }),
  reference: text("reference"),
  location: text("location"),
  contact: text("contact"),
  description: text("description"),
  attachment: bytea("attachment"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  ...audit,
});

export const approvalRequestSteps = pgTable("approval_request_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  requestId: uuid("request_id").notNull(),
  sequence: integer("sequence").notNull(),
  /** Kedua approver null = diputuskan HR (hr.manage). */
  approverUserId: uuid("approver_user_id"),
  approverRoleId: uuid("approver_role_id"),
  label: text("label"),
  required: boolean("required").notNull().default(true),
  state: text("state", { enum: ["pending", "approved", "refused", "skipped"] })
    .notNull()
    .default("pending"),
  decidedBy: uuid("decided_by"),
  delegated: boolean("delegated").notNull().default(false),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  note: text("note"),
});

export const approvalDelegations = pgTable("approval_delegations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  userId: uuid("user_id").notNull(),
  delegateUserId: uuid("delegate_user_id").notNull(),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  reason: text("reason"),
  ...audit,
});

export const APPROVAL_LIMIT_DOC_TYPES = ["purchase_order", "expense_claim", "approval_request"] as const;
export const APPROVAL_RULE_DOC_TYPES = [
  "leave_request",
  "overtime",
  "expense_claim",
  "attendance_request",
  "shift_request",
  "purchase_order",
] as const;
export const APPROVER_TYPES = ["manager", "manager_2", "department_head", "user", "role", "admin"] as const;

/** Batas wewenang per pengguna/peran (keduanya null = default perusahaan); maxAmount null = tanpa batas. */
export const approvalLimits = pgTable("approval_limits", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  docType: text("doc_type", { enum: APPROVAL_LIMIT_DOC_TYPES }).notNull(),
  categoryId: uuid("category_id"),
  roleId: uuid("role_id"),
  userId: uuid("user_id"),
  maxAmount: numeric("max_amount", { precision: 20, scale: 2 }),
  note: text("note"),
  ...audit,
});

/** Tahap alur persetujuan per jenis dokumen; minValue = tahap berlaku bila nilai dokumen ≥ batas. */
export const approvalRules = pgTable("approval_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  docType: text("doc_type", { enum: APPROVAL_RULE_DOC_TYPES }).notNull(),
  sequence: integer("sequence").notNull().default(10),
  approverType: text("approver_type", { enum: APPROVER_TYPES }).notNull(),
  userId: uuid("user_id"),
  roleId: uuid("role_id"),
  minValue: numeric("min_value", { precision: 20, scale: 2 }),
  label: text("label"),
  ...audit,
});

/** Tahap hasil resolve aturan saat dokumen diajukan (approver null = admin jenis dokumen). */
export const documentApprovalSteps = pgTable("document_approval_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  resModel: text("res_model").notNull(),
  resId: uuid("res_id").notNull(),
  step: integer("step").notNull(),
  approverUserId: uuid("approver_user_id"),
  approverRoleId: uuid("approver_role_id"),
  label: text("label"),
});

/** Paket benefit: asuransi kesehatan swasta, DPLK/dana pensiun, fasilitas lain. */
export const benefitPlans = pgTable("benefit_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["health_insurance", "pension", "other"] }).notNull(),
  providerId: uuid("provider_id"),
  policyNo: text("policy_no"),
  calc: text("calc", { enum: ["fixed", "percent_wage"] })
    .notNull()
    .default("fixed"),
  employerAmount: numeric("employer_amount", { precision: 20, scale: 2 }).notNull().default("0"),
  employeeAmount: numeric("employee_amount", { precision: 20, scale: 2 }).notNull().default("0"),
  wageCap: numeric("wage_cap", { precision: 20, scale: 2 }),
  dependentAmount: numeric("dependent_amount", { precision: 20, scale: 2 }).notNull().default("0"),
  dependentPayer: text("dependent_payer", { enum: ["employer", "employee"] })
    .notNull()
    .default("employer"),
  taxable: boolean("taxable").notNull().default(true),
  expenseAccountId: uuid("expense_account_id"),
  payableAccountId: uuid("payable_account_id"),
  active: boolean("active").notNull().default(true),
  ...audit,
});

export const benefitEnrollments = pgTable("benefit_enrollments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  planId: uuid("plan_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  dateStart: date("date_start").notNull(),
  dateEnd: date("date_end"),
  memberNo: text("member_no"),
  dependentIds: uuid("dependent_ids").array().notNull().default([]),
  employerAmount: numeric("employer_amount", { precision: 20, scale: 2 }),
  employeeAmount: numeric("employee_amount", { precision: 20, scale: 2 }),
  note: text("note"),
  ...audit,
});

/** Plafon klaim per golongan (menimpa plafon tahunan kategori). */
export const expenseCategoryLimits = pgTable("expense_category_limits", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  categoryId: uuid("category_id").notNull(),
  gradeId: uuid("grade_id").notNull(),
  annualLimit: numeric("annual_limit", { precision: 20, scale: 2 }).notNull(),
});

const COMPENSATION_STATES = ["draft", "in_approval", "approved", "applied", "cancel"] as const;

/** Siklus kenaikan gaji: anggaran, filter peserta, persetujuan, penerapan ke kontrak. */
export const compensationCycles = pgTable("compensation_cycles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  name: text("name").notNull(),
  effectiveDate: date("effective_date").notNull(),
  budgetKind: text("budget_kind", { enum: ["percent", "amount"] })
    .notNull()
    .default("percent"),
  budgetValue: numeric("budget_value", { precision: 20, scale: 2 }).notNull().default("0"),
  departmentId: uuid("department_id"),
  gradeId: uuid("grade_id"),
  state: text("state", { enum: COMPENSATION_STATES }).notNull().default("draft"),
  approvalRequestId: uuid("approval_request_id"),
  note: text("note"),
  createdBy: uuid("created_by"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  appliedBy: uuid("applied_by"),
  ...audit,
});

/** Usulan kenaikan per karyawan dalam satu siklus. */
export const compensationProposals = pgTable("compensation_proposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  cycleId: uuid("cycle_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  contractId: uuid("contract_id").notNull(),
  currentWage: numeric("current_wage", { precision: 20, scale: 2 }).notNull(),
  appraisalId: uuid("appraisal_id"),
  rating: text("rating"),
  suggestedPercent: numeric("suggested_percent", { precision: 6, scale: 2 }).notNull().default("0"),
  proposedPercent: numeric("proposed_percent", { precision: 6, scale: 2 }).notNull().default("0"),
  newWage: numeric("new_wage", { precision: 20, scale: 2 }).notNull(),
  reason: text("reason"),
  proposedBy: uuid("proposed_by"),
  newContractId: uuid("new_contract_id"),
  ...audit,
});

/** Anggaran tenaga kerja: rencana headcount & biaya per departemen/jabatan/bulan. */
export const manpowerBudgets = pgTable("manpower_budgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  year: smallint("year").notNull(),
  month: smallint("month").notNull(),
  departmentId: uuid("department_id"),
  jobId: uuid("job_id"),
  headcount: numeric("headcount", { precision: 10, scale: 2 }).notNull().default("0"),
  cost: numeric("cost", { precision: 20, scale: 2 }).notNull().default("0"),
  note: text("note"),
  /** Baris hasil Man Power Planning yang disetujui (null = diisi manual/impor). */
  sourcePlanId: uuid("source_plan_id"),
  ...audit,
});

/** Man Power Planning: rencana posisi per departemen per tahun, disetujui lalu mengisi anggaran. */
export const manpowerPlans = pgTable("manpower_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  year: smallint("year").notNull(),
  departmentId: uuid("department_id").notNull(),
  name: text("name").notNull(),
  state: text("state", { enum: ["draft", "in_approval", "approved", "cancel"] })
    .notNull()
    .default("draft"),
  approvalRequestId: uuid("approval_request_id"),
  thrMonth: smallint("thr_month"),
  note: text("note"),
  submittedBy: uuid("submitted_by"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...audit,
});

export const manpowerPlanLines = pgTable("manpower_plan_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  planId: uuid("plan_id").notNull(),
  sequence: smallint("sequence").notNull().default(0),
  jobId: uuid("job_id").notNull(),
  gradeId: uuid("grade_id"),
  kind: text("kind", { enum: ["existing", "new", "replacement"] }).notNull(),
  quantity: smallint("quantity").notNull(),
  startMonth: smallint("start_month").notNull().default(1),
  endMonth: smallint("end_month"),
  monthlyWage: numeric("monthly_wage", { precision: 20, scale: 2 }).notNull().default("0"),
  monthlyAllowance: numeric("monthly_allowance", { precision: 20, scale: 2 }).notNull().default("0"),
  reason: text("reason"),
  replacesEmployeeId: uuid("replaces_employee_id"),
  jobOpeningId: uuid("job_opening_id"),
});

/** Log akses data pribadi karyawan (NIK, NPWP, rekening, gaji) — hanya tambah. */
export const personalDataAccessLogs = pgTable("personal_data_access_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  userId: uuid("user_id"),
  employeeId: uuid("employee_id"),
  fields: text("fields").array().notNull().default([]),
  purpose: text("purpose").notNull(),
  recordCount: integer("record_count").notNull().default(1),
  createdAt: audit.createdAt,
});
