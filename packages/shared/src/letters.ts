/** Surat SDM: jenis karyawan, template surat (pengangkatan, SK mutasi/promosi, keterangan kerja) beserta placeholder. */
import { z } from "zod";

export const EMPLOYMENT_TYPE_VALUES = [
  "permanent",
  "contract",
  "probation",
  "daily",
  "intern",
  "outsourced",
  "partner",
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPE_VALUES)[number];
export const EMPLOYMENT_TYPE_LABEL: Record<EmploymentType, { id: string; en: string }> = {
  permanent: { id: "Tetap", en: "Permanent" },
  contract: { id: "Kontrak", en: "Fixed-term" },
  probation: { id: "Masa percobaan", en: "Probation" },
  daily: { id: "Harian lepas", en: "Casual / daily" },
  intern: { id: "Magang", en: "Intern" },
  outsourced: { id: "Alih daya (outsourcing)", en: "Outsourced" },
  partner: { id: "Mitra", en: "Partner / contractor" },
};

export const LETTER_KINDS = ["appointment", "decree", "reference"] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];
export const LETTER_KIND_LABEL: Record<LetterKind, { id: string; en: string }> = {
  appointment: { id: "Surat pengangkatan karyawan tetap", en: "Permanent appointment letter" },
  decree: { id: "SK mutasi / promosi", en: "Transfer / promotion decree" },
  reference: { id: "Surat keterangan kerja", en: "Employment certificate" },
};

/** Placeholder umum semua surat: [kunci, label id, label en]. */
const COMMON: [string, string, string][] = [
  ["nomor_surat", "Nomor surat", "Letter number"],
  ["tanggal_surat", "Tanggal surat", "Letter date"],
  ["kota", "Kota", "City"],
  ["perusahaan", "Nama perusahaan", "Company name"],
  ["alamat_perusahaan", "Alamat perusahaan", "Company address"],
  ["penandatangan", "Penandatangan", "Signer"],
  ["jabatan_penandatangan", "Jabatan penandatangan", "Signer's title"],
  ["nama", "Nama karyawan", "Employee name"],
  ["no_karyawan", "Nomor karyawan (NPP)", "Employee number"],
  ["nik", "NIK KTP", "National ID"],
  ["tempat_lahir", "Tempat lahir", "Place of birth"],
  ["tanggal_lahir", "Tanggal lahir", "Date of birth"],
  ["alamat", "Alamat karyawan", "Employee address"],
  ["jabatan", "Jabatan", "Job position"],
  ["departemen", "Departemen", "Department"],
  ["jenis_karyawan", "Jenis karyawan", "Employment type"],
  ["tanggal_masuk", "Tanggal masuk", "Join date"],
];

export const LETTER_PLACEHOLDERS: Record<LetterKind, [string, string, string][]> = {
  appointment: [
    ...COMMON,
    ["nomor_kontrak", "Nomor perjanjian kerja", "Contract number"],
    ["masa_percobaan", "Lama masa percobaan", "Probation length"],
    ["tanggal_mulai_percobaan", "Mulai masa percobaan", "Probation start"],
    ["tanggal_akhir_percobaan", "Akhir masa percobaan", "Probation end"],
    ["tanggal_pengangkatan", "Tanggal berlaku pengangkatan", "Appointment effective date"],
  ],
  decree: [
    ...COMMON,
    ["nomor_sk", "Nomor SK", "Decree number"],
    ["jenis_mutasi", "Jenis (promosi/mutasi/...)", "Kind (promotion/transfer/...)"],
    ["tanggal_efektif", "Tanggal efektif", "Effective date"],
    ["perubahan", "Daftar perubahan (lama → baru)", "List of changes (old → new)"],
    ["perusahaan_tujuan", "Perusahaan tujuan (mutasi antar perusahaan)", "Destination company"],
    ["alasan", "Alasan / pertimbangan", "Reason"],
  ],
  reference: [
    ...COMMON,
    ["tanggal_keluar", "Tanggal keluar (kosong = masih bekerja)", "Leave date"],
    ["masa_kerja", "Masa kerja", "Length of service"],
    ["status_kerja", "Status (masih bekerja / telah bekerja)", "Status sentence"],
    ["keperluan", "Keperluan surat", "Purpose"],
  ],
};

const SIGN = `{kota}, {tanggal_surat}
{perusahaan}



{penandatangan}
{jabatan_penandatangan}`;

export const DEFAULT_LETTER_BODIES: Record<LetterKind, { title: string; body: string }> = {
  appointment: {
    title: "SURAT PENGANGKATAN KARYAWAN TETAP",
    body: `Nomor: {nomor_surat}

Yang bertanda tangan di bawah ini, atas nama {perusahaan}, menerangkan bahwa:

Nama          : {nama}
No. karyawan  : {no_karyawan}
Jabatan       : {jabatan}
Departemen    : {departemen}

telah menyelesaikan masa percobaan {masa_percobaan} ({tanggal_mulai_percobaan} s.d. {tanggal_akhir_percobaan}) dengan hasil baik dan dengan ini diangkat sebagai karyawan tetap berdasarkan perjanjian kerja {nomor_kontrak}, terhitung sejak {tanggal_pengangkatan}.

Hak dan kewajiban karyawan mengikuti perjanjian kerja, peraturan perusahaan, dan ketentuan ketenagakerjaan yang berlaku.

${SIGN}`,
  },
  decree: {
    title: "SURAT KEPUTUSAN",
    body: `Nomor: {nomor_sk}

Tentang: {jenis_mutasi} Karyawan atas nama {nama}

Direksi {perusahaan}, menimbang: {alasan}

MEMUTUSKAN

Menetapkan {jenis_mutasi} karyawan berikut:

Nama          : {nama}
No. karyawan  : {no_karyawan}

dengan perubahan:
{perubahan}

Keputusan ini berlaku sejak {tanggal_efektif}. Apabila di kemudian hari terdapat kekeliruan, keputusan ini akan ditinjau kembali sebagaimana mestinya.

Ditetapkan di ${SIGN}`,
  },
  reference: {
    title: "SURAT KETERANGAN KERJA",
    body: `Nomor: {nomor_surat}

Yang bertanda tangan di bawah ini, {penandatangan}, {jabatan_penandatangan} {perusahaan}, menerangkan bahwa:

Nama          : {nama}
No. karyawan  : {no_karyawan}
Tempat/tgl lahir : {tempat_lahir}, {tanggal_lahir}
Jabatan       : {jabatan}
Departemen    : {departemen}

{status_kerja} sejak {tanggal_masuk} (masa kerja {masa_kerja}).

Surat keterangan ini dibuat untuk keperluan {keperluan} dan dapat dipergunakan sebagaimana mestinya.

${SIGN}`,
  },
};

export const letterTemplateSchema = z.object({
  kind: z.enum(LETTER_KINDS),
  name: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  body: z.string().min(1).max(50000),
  signerName: z.string().trim().max(120).nullish(),
  signerTitle: z.string().trim().max(120).nullish(),
  city: z.string().trim().max(80).nullish(),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
});

/** Masa kerja "X tahun Y bulan" antara dua tanggal ISO. */
export function serviceLength(from: string, to: string) {
  const [y1, m1, d1] = from.split("-").map(Number) as [number, number, number];
  const [y2, m2, d2] = to.split("-").map(Number) as [number, number, number];
  let months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  if (months < 0) months = 0;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years && !rest) return "kurang dari 1 bulan";
  return [years ? `${years} tahun` : "", rest ? `${rest} bulan` : ""].filter(Boolean).join(" ");
}
