import { z } from "zod";

/** Panjang minimal kata sandi baru (akun lama tidak dipaksa ganti). */
export const PASSWORD_MIN = 10;

/**
 * Kata sandi yang paling sering dipakai/bocor (≥ 10 karakter, huruf kecil). Daftar ringkas: pola umum (urutan angka,
 * keyboard, kata + angka) ditangkap juga oleh `isWeakPattern`.
 */
const COMMON = new Set(
  `1234567890 0123456789 0987654321 1234567891 1111111111 0000000000 1231231234 1234512345 1122334455
qwertyuiop qwerty1234 qwerty12345 asdfghjkl1 asdfghjkl; 1q2w3e4r5t 1qaz2wsx3edc zaq12wsxcde qazwsxedc1
password12 password123 password1234 passw0rd12 p@ssw0rd12 p@ssword123 password01 password!1 mypassword
iloveyou12 iloveyou123 sayangku123 sayangkamu akusayangkamu cintaku123 bismillah1
bismillah123 alhamdulillah indonesia1 indonesia123 indonesia45 merdeka1945 jakarta123 bandung123 surabaya123
admin12345 admin123456 administrator welcome123 welcome1234 letmein123 changeme123 rahasia1234 katasandi
katasandi123 passwordku rahasiaku123 football12 baseball12 sunshine12 princess12 superman12 batman1234
dragon1234 monkey1234 master1234 starwars12 whatever12 trustno1234 computer12 internet12 samsung123
abcdefghij abcd123456 abc1234567 a123456789 aa12345678 zxcvbnm123 zxcvbnmasd 147258369a 9876543210
qwer123456 qwe1234567 1qazxsw23e asdf123456 asdfasdfasdf qweasdzxc1 qweasdzxc123 aaaaaaaaaa`
    .split(/\s+/)
    .filter(Boolean),
);

const SEQUENCES = ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** Pola lemah: satu karakter berulang, atau seluruhnya potongan urutan angka/huruf/keyboard (maju/mundur). */
function isWeakPattern(pw: string) {
  const p = pw.toLowerCase();
  if (new Set(p).size <= 2) return true;
  return SEQUENCES.some((s) => {
    const both = s + s + [...s].reverse().join("") + [...s].reverse().join("");
    return both.includes(p);
  });
}

export function isCommonPassword(pw: string) {
  const p = pw.toLowerCase();
  return COMMON.has(p) || isWeakPattern(p);
}

const WEAK = "Kata sandi terlalu umum atau mudah ditebak";

/** Skema kata sandi baru: 10–200 karakter dan bukan kata sandi umum. */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, `Kata sandi minimal ${PASSWORD_MIN} karakter`)
  .max(200)
  .refine((v) => !isCommonPassword(v), WEAK);

/**
 * Pemeriksaan yang butuh konteks akun: kata sandi tidak boleh memuat bagian depan email, slug tenant, atau nama
 * perusahaan (≥ 4 karakter). Mengembalikan pesan kesalahan atau null.
 */
export function passwordContextProblem(
  pw: string,
  ctx: { email?: string | null; tenantSlug?: string | null; companyName?: string | null },
): string | null {
  const p = pw.toLowerCase().replace(/[^a-z0-9]/g, "");
  const norm = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  // Nilai utuh ≥ 4 karakter; potongan per kata ≥ 5 agar kata pendek umum (mis. "agro", "jaya") tidak ikut ditolak.
  const whole = [ctx.email?.split("@")[0], ctx.tenantSlug, ctx.companyName]
    .map(norm)
    .filter((v) => v.length >= 4);
  const words = [...(ctx.tenantSlug?.split("-") ?? []), ...(ctx.companyName?.split(/\s+/) ?? [])]
    .map(norm)
    .filter((v) => v.length >= 5 && !["group", "indonesia", "tbk"].includes(v));
  const parts = [...whole, ...words];
  return parts.some((s) => p.includes(s))
    ? "Kata sandi tidak boleh memuat email, nama tenant, atau perusahaan"
    : null;
}
