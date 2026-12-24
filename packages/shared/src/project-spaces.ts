/** Ruang kerja, akses proyek, tamu portal, dan beban kerja (P4). */
import { z } from "zod";

export const PROJECT_ROLE_VALUES = ["owner", "editor", "viewer"] as const;
export type ProjectRole = (typeof PROJECT_ROLE_VALUES)[number];
export const PROJECT_ROLE_LABEL: Record<ProjectRole, [string, string]> = {
  owner: ["Pemilik", "Owner"],
  editor: ["Editor", "Editor"],
  viewer: ["Lihat & komentar", "View & comment"],
};
/** Tingkat akses efektif (hasil fungsi SQL `project_role`). */
export const ACCESS_LEVEL = { none: 0, viewer: 1, editor: 2, owner: 3 } as const;

export const SPACE_PRIVACY_VALUES = ["company", "private"] as const;
export const PROJECT_PRIVACY_VALUES = ["space", "private"] as const;

const uuid = z.string().uuid();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Warna tidak valid");
const name = z.string().trim().min(1).max(80);

export const projectSpaceSchema = z.object({
  name,
  icon: z.string().trim().max(16).nullish(),
  color: color.default("#2563eb"),
  privacy: z.enum(SPACE_PRIVACY_VALUES).default("company"),
  sequence: z.number().int().min(0).max(10000).optional(),
});
const userRoles = z
  .array(z.object({ userId: uuid, role: z.enum(PROJECT_ROLE_VALUES) }))
  .max(200)
  .refine((v) => new Set(v.map((m) => m.userId)).size === v.length, "Pengguna ganda");
export const spaceMembersSchema = z.object({ members: userRoles });
export const projectFolderSchema = z.object({
  name,
  sequence: z.number().int().min(0).max(10000).optional(),
});
/** Letak proyek; `spaceId` kosong = ruang bawaan perusahaan. */
export const projectPlaceSchema = z.object({
  spaceId: uuid.nullish(),
  folderId: uuid.nullish(),
  privacy: z.enum(PROJECT_PRIVACY_VALUES).optional(),
});
export type ProjectPlace = z.infer<typeof projectPlaceSchema>;
export const projectLocationSchema = z.object({ spaceId: uuid, folderId: uuid.nullable().default(null) });
export const projectAccessSchema = z.object({ privacy: z.enum(PROJECT_PRIVACY_VALUES), users: userRoles });
export const projectGuestSchema = z.object({ partnerId: uuid, canComment: z.boolean().default(true) });
export const guestCommentSchema = z.object({ message: z.string().trim().min(1).max(4000) });

/* ───────────── Beban kerja ───────────── */

/** Jam kerja sehari bila karyawan tanpa jadwal (8 jam, sudah dikurangi istirahat). */
export const DEFAULT_DAY_HOURS = 8;

/** Jam kerja bersih satu hari jadwal: selisih jam (boleh lewat tengah malam), dikurangi istirahat 1 jam bila > 5 jam. */
export function scheduleDayHours(start: string | null | undefined, end: string | null | undefined) {
  const min = (t: string | null | undefined) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(t ?? "");
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const a = min(start);
  const b = min(end);
  if (a == null || b == null || a === b) return DEFAULT_DAY_HOURS;
  const hours = ((b - a + 1440) % 1440) / 60;
  return Math.round((hours > 5 ? hours - 1 : hours) * 100) / 100;
}

const DAY = 864e5;
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Senin pada minggu tanggal itu. */
export function mondayOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

/**
 * Sebar sisa jam satu tugas ke minggu-minggu: rata di hari kerja antara mulai (paling awal hari ini) dan tenggat. Tugas
 * lewat tenggat dibebankan ke hari kerja terdekat. Tanpa tanggal sama sekali → null (belum dijadwalkan).
 *
 * @returns Indeks minggu → jam; minggu di luar `weeks` tidak disertakan. Tugas tanpa estimasi tetap muncul dengan 0 jam.
 */
export function spreadTaskHours(input: {
  start: string | null;
  due: string | null;
  hours: number;
  today: string;
  /** Senin tiap minggu, berurutan. */
  weeks: string[];
  isWorkday: (date: string) => boolean;
}): Map<number, number> | null {
  const { due, start, today, weeks, isWorkday } = input;
  if (!due && !start) return null;
  let anchor = today;
  for (let i = 0; i < 31 && !isWorkday(anchor); i++) anchor = addDays(anchor, 1);
  let from = start ?? due!;
  if (from < anchor) from = anchor;
  let to = due ?? start!;
  if (to < from) to = from;
  const days: string[] = [];
  // Batas 2 tahun agar tenggat yang salah ketik tidak membuat perulangan panjang.
  for (let d = from, i = 0; d <= to && i < 732; d = addDays(d, 1), i++) if (isWorkday(d)) days.push(d);
  if (!days.length) days.push(to);
  const index = new Map(weeks.map((w, i) => [w, i]));
  const out = new Map<number, number>();
  for (const d of days) {
    const i = index.get(mondayOf(d));
    if (i !== undefined) out.set(i, (out.get(i) ?? 0) + input.hours / days.length);
  }
  return out;
}

/** Status beban: kosong, longgar, penuh (≥ 80%), berlebih (> 100% kapasitas). */
export function loadLevel(hours: number, capacity: number): "none" | "ok" | "full" | "over" {
  if (hours <= 0) return "none";
  if (hours > capacity + 0.01) return "over";
  return hours >= capacity * 0.8 ? "full" : "ok";
}
