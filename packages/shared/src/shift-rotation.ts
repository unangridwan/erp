import { z } from "zod";
import { addDays } from "./sales.js";

/** Satu langkah pola rotasi: jadwal kerja selama `days` hari berturut-turut. */
export interface RotationStep {
  scheduleId: string;
  days: number;
}

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 864e5);

/**
 * Potongan penugasan shift dari pola rotasi berulang pada rentang `from`–`to` (inklusif). `offset` menggeser posisi
 * awal pola (hari), untuk rotasi bergiliran antar karyawan/kelompok. Hari berurutan dengan jadwal sama digabung.
 */
export function rotationSegments(input: {
  pattern: RotationStep[];
  from: string;
  to: string;
  offset?: number;
}): { scheduleId: string; dateFrom: string; dateTo: string }[] {
  const cycle = input.pattern.reduce((s, p) => s + p.days, 0);
  if (!cycle || input.to < input.from) return [];
  const scheduleAt = (i: number) => {
    let pos = (((i + (input.offset ?? 0)) % cycle) + cycle) % cycle;
    for (const p of input.pattern) {
      if (pos < p.days) return p.scheduleId;
      pos -= p.days;
    }
    return input.pattern[0]!.scheduleId;
  };
  const total = dayNumber(input.to) - dayNumber(input.from) + 1;
  const out: { scheduleId: string; dateFrom: string; dateTo: string }[] = [];
  for (let i = 0; i < total; i++) {
    const date = addDays(input.from, i);
    const scheduleId = scheduleAt(i);
    const last = out.at(-1);
    if (last && last.scheduleId === scheduleId) last.dateTo = date;
    else out.push({ scheduleId, dateFrom: date, dateTo: date });
  }
  return out;
}

/** Penugasan shift massal: satu jadwal atau pola rotasi untuk karyawan aktif per departemen/jabatan/daftar. */
export const bulkShiftSchema = z
  .object({
    departmentId: z.string().uuid().nullish(),
    jobId: z.string().uuid().nullish(),
    employeeIds: z.array(z.string().uuid()).max(2000).nullish(),
    scheduleId: z.string().uuid().nullish(),
    pattern: z
      .array(z.object({ scheduleId: z.string().uuid(), days: z.number().int().min(1).max(60) }))
      .min(1)
      .max(12)
      .nullish(),
    dateFrom: z.string().date(),
    dateTo: z.string().date(),
    /** Geser pola rotasi per karyawan (karyawan ke-n mulai di hari ke-n pola). */
    stagger: z.boolean().default(false),
    /** Hapus penugasan lama karyawan target yang seluruhnya berada di rentang ini. */
    replace: z.boolean().default(false),
  })
  .refine((v) => !!v.scheduleId !== !!v.pattern?.length, {
    path: ["scheduleId"],
    message: "Pilih satu jadwal atau pola rotasi",
  })
  .refine((v) => !!(v.departmentId || v.jobId || v.employeeIds?.length), {
    path: ["departmentId"],
    message: "Pilih departemen, jabatan, atau karyawan",
  })
  .refine((v) => v.dateTo >= v.dateFrom, { path: ["dateTo"], message: "Tanggal akhir sebelum tanggal mulai" })
  .refine((v) => dayNumber(v.dateTo) - dayNumber(v.dateFrom) < 366, {
    path: ["dateTo"],
    message: "Rentang maksimal 366 hari",
  });
export type BulkShiftInput = z.infer<typeof bulkShiftSchema>;
