import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { BadRequestException } from "@nestjs/common";
import { passwordContextProblem } from "@erp/shared";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const KEY_LEN = 64;

/** Format: scrypt$<salt base64>$<hash base64>. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LEN);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

const DUMMY_SALT = randomBytes(16);

/**
 * Cocokkan password. Bila akun tidak ada / tanpa password (`stored` null), hash tetap dihitung agar waktu jawab sama
 * dan keberadaan email tidak bisa ditebak dari lamanya respons.
 */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [scheme, salt, hash] = stored?.split("$") ?? [];
  if (scheme !== "scrypt" || !salt || !hash) {
    await scrypt(password, DUMMY_SALT, KEY_LEN);
    return false;
  }
  const expected = Buffer.from(hash, "base64");
  const actual = await scrypt(password, Buffer.from(salt, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

/** Tolak kata sandi baru yang memuat email / nama tenant / perusahaan (kebijakan dasar ada di `passwordSchema`). */
export function assertPasswordContext(
  password: string,
  ctx: { email?: string | null; tenantSlug?: string | null; companyName?: string | null },
) {
  const problem = passwordContextProblem(password, ctx);
  if (problem) throw new BadRequestException(problem);
}
