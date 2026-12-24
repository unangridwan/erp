import { zonedToUtc } from "./hr.js";

/**
 * Zona waktu bisnis: satu sumber "hari ini" untuk semua default dokumen, jurnal, dan laporan, agar transaksi yang dibuat
 * bersamaan tidak terpecah ke dua tanggal. Koneksi database (`createDb`) memakai zona yang sama, sehingga `current_date`
 * dan `created_at::date` di SQL menghasilkan tanggal yang sama dengan `businessToday()`.
 *
 * Jangan memakai `new Date().toISOString().slice(0, 10)` untuk "hari ini": itu UTC, pukul 00.00–07.00 WIB masih kemarin.
 */
export const BUSINESS_TZ = "Asia/Jakarta";

/** Tanggal YYYY-MM-DD sebuah instan menurut zona waktu tertentu. */
export const dateInZone = (at: Date, timeZone: string = BUSINESS_TZ): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    at,
  );

/** Tanggal bisnis hari ini (atau instan `at`) — dipakai semua default tanggal server. */
export const businessToday = (at: Date = new Date()): string => dateInZone(at);

/** Instan awal & akhir (inklusif) sebuah tanggal bisnis, untuk menyaring cap waktu. */
export const businessDayStart = (date: string): Date => zonedToUtc(date, "00:00", BUSINESS_TZ);
export const businessDayEnd = (date: string): Date =>
  new Date(businessDayStart(date).getTime() + 86_400_000 - 1);

/** Tahun berjalan menurut tanggal bisnis. */
export const businessYear = (at: Date = new Date()) => Number(businessToday(at).slice(0, 4));

/** Tanggal bisnis sebuah nilai: Date/cap waktu ISO dikonversi, tanggal polos (YYYY-MM-DD) apa adanya. */
export const businessDayOf = (v: unknown): string =>
  v instanceof Date
    ? businessToday(v)
    : typeof v === "string" && /T.*Z$/.test(v)
      ? businessToday(new Date(v))
      : String(v ?? "").slice(0, 10);
