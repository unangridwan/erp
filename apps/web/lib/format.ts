import type { Locale } from "./i18n";

/** Format angka uang dengan pemisah ribuan sesuai bahasa; desimal hanya ditampilkan bila ada. */
export function money(value: string | number | null | undefined, locale: Locale, decimals = 2): string {
  const n = Number(value ?? 0);
  return new Intl.NumberFormat(locale === "id" ? "id-ID" : "en-US", {
    minimumFractionDigits: Number.isInteger(n) ? 0 : Math.min(2, decimals),
    maximumFractionDigits: decimals,
  }).format(n);
}

/** Tanggal YYYY-MM-DD menurut zona waktu browser. `toISOString()` memakai UTC: pukul 00:00–07:00 WIB jadi kemarin. */
export function localDay(at: Date | string = new Date()): string {
  const d = typeof at === "string" ? new Date(at) : at;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const today = () => localDay();

/**
 * Format tanggal. Terima tanggal (YYYY-MM-DD) atau timestamp ISO; timestamp ditampilkan menurut tanggal lokal
 * (bukan dipotong 10 karakter pertama yang masih UTC).
 */
export function formatDate(value: string | null | undefined, locale: Locale): string {
  if (!value) return "";
  const date = value.length > 10 ? new Date(value) : new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { dateStyle: "medium" }).format(date);
}

/**
 * Angka ketikan pengguna → string desimal untuk API ("1234.5"). Format Indonesia memakai titik ribuan & koma desimal:
 * "15.000" = 15000, "15.000,50" = 15000.5, "2,5" = 2.5. Format Inggris: "15,000.50" = 15000.5, "2,5" = 2.5. Titik tunggal seperti
 * "1.5" atau "0.250" tetap desimal. Teks yang bukan angka dikembalikan apa adanya agar validasi server menolaknya.
 */
export function parseNumberInput(raw: string, locale: Locale = "id"): string {
  const v = raw.trim().replace(/\s|Rp/gi, "");
  if (!v) return v;
  if (locale === "en") {
    // Koma = pemisah ribuan hanya bila kelompoknya tepat 3 digit; selain itu koma tunggal dianggap desimal ("2,5").
    if (/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(v)) return v.replace(/,/g, "");
    return /^-?\d*,\d*$/.test(v) ? v.replace(",", ".") : v;
  }
  if (v.includes(",")) return v.replace(/\./g, "").replace(",", ".");
  if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(v)) return v.replace(/\./g, "");
  return v;
}

/**
 * Nilai kanonik ("1234567.50") → tampilan isian angka ("1.234.567,5"). Angka di bawah 10.000 tanpa pemisah agar tahun dan
 * kode pendek tidak berubah bentuk; hasilnya selalu bisa dibaca balik oleh `parseNumberInput`.
 */
export function groupDigits(value: string, locale: Locale): string {
  const m = /^(-?)0*(\d+)(?:\.(\d*))?$/.exec(value);
  if (!m) return value;
  const [, sign, int, frac = ""] = m;
  const decimals = frac.replace(/0+$/, "");
  const sep = locale === "id" ? "." : ",";
  const whole = int!.length > 4 ? int!.replace(/\B(?=(\d{3})+$)/g, sep) : int!;
  return `${sign}${whole}${decimals ? `${locale === "id" ? "," : "."}${decimals}` : ""}`;
}

/**
 * Suntingan pertama pada angka berpemisah ribuan. Pemisah di bagian yang tidak disunting dilepas agar tidak salah dibaca
 * ("100.000" ditambah "0" bukan "100.0000"); teks yang baru diketik atau ditempel dibiarkan apa adanya.
 * `from` = awal seleksi sebelum suntingan, `caret` = posisi kursor sesudahnya.
 */
export function editGrouped(text: string, from: number, caret: number, locale: Locale) {
  const strip = (part: string) => part.replace(locale === "id" ? /\./g : /,/g, "");
  const start = Math.min(from, caret);
  const head = strip(text.slice(0, start)) + text.slice(start, caret);
  return { text: head + strip(text.slice(caret)), caret: head.length };
}
