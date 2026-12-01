import { z } from "zod";

export const COMPANY_EVENT_KINDS = ["event", "meeting", "deadline", "training", "other"] as const;
export type CompanyEventKind = (typeof COMPANY_EVENT_KINDS)[number];
export const COMPANY_EVENT_KIND_LABEL: Record<CompanyEventKind, { id: string; en: string }> = {
  event: { id: "Acara", en: "Event" },
  meeting: { id: "Rapat", en: "Meeting" },
  deadline: { id: "Batas waktu", en: "Deadline" },
  training: { id: "Pelatihan", en: "Training" },
  other: { id: "Lainnya", en: "Other" },
};

/** Masa kerja yang dirayakan khusus (tahun). */
export const ANNIVERSARY_MILESTONES = [5, 10, 15, 20, 25, 30, 35, 40] as const;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const pad = (n: number) => String(n).padStart(2, "0");

/** Tanggal ulang (bulan & tanggal dari `date`) di tahun `year`; 29 Feb jatuh ke 28 Feb di tahun bukan kabisat. */
export function anniversaryIn(date: string, year: number) {
  const [, m, d] = date.split("-").map(Number) as [number, number, number];
  const day = m === 2 && d === 29 && !isLeap(year) ? 28 : d;
  return `${year}-${pad(m)}-${pad(day)}`;
}

/** Tanggal ulang berikutnya pada atau setelah `from`. */
export function nextAnniversary(date: string, from: string) {
  const year = Number(from.slice(0, 4));
  const thisYear = anniversaryIn(date, year);
  return thisYear >= from ? thisYear : anniversaryIn(date, year + 1);
}

const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export interface CelebrationPerson {
  id: string;
  name: string;
  birthDate: string | null;
  joinDate: string;
}

/**
 * Ulang tahun & ulang tahun masa kerja (≥ 1 tahun) dalam `days` hari mulai `from` (termasuk `from`), urut tanggal.
 * Ulang tahun tidak menyertakan usia (UU PDP); masa kerja menandai kelipatan milestone.
 */
export function upcomingCelebrations(people: CelebrationPerson[], from: string, days: number) {
  const until = addDays(from, Math.max(0, days - 1));
  const birthdays: { employeeId: string; name: string; date: string }[] = [];
  const anniversaries: {
    employeeId: string;
    name: string;
    date: string;
    years: number;
    milestone: boolean;
  }[] = [];
  for (const p of people) {
    if (p.birthDate) {
      const date = nextAnniversary(p.birthDate, from);
      if (date <= until) birthdays.push({ employeeId: p.id, name: p.name, date });
    }
    const date = nextAnniversary(p.joinDate, from);
    const years = Number(date.slice(0, 4)) - Number(p.joinDate.slice(0, 4));
    if (date <= until && years >= 1)
      anniversaries.push({
        employeeId: p.id,
        name: p.name,
        date,
        years,
        milestone: (ANNIVERSARY_MILESTONES as readonly number[]).includes(years),
      });
  }
  const byDate = (a: { date: string; name: string }, b: { date: string; name: string }) =>
    a.date.localeCompare(b.date) || a.name.localeCompare(b.name);
  return { birthdays: birthdays.sort(byDate), anniversaries: anniversaries.sort(byDate) };
}

const time = z
  .string()
  .regex(/^\d{2}:\d{2}(:\d{2})?$/, "Format jam HH:MM")
  .nullish();

export const companyEventSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    kind: z.enum(COMPANY_EVENT_KINDS).default("event"),
    dateFrom: z.string().date(),
    dateTo: z.string().date(),
    allDay: z.boolean().default(true),
    timeFrom: time,
    timeTo: time,
    location: z.string().trim().max(200).nullish(),
    description: z.string().trim().max(2000).nullish(),
    departmentId: z.string().uuid().nullish(),
  })
  .superRefine((e, ctx) => {
    if (e.dateTo < e.dateFrom)
      ctx.addIssue({ code: "custom", message: "Tanggal selesai sebelum mulai", path: ["dateTo"] });
    else if (Date.parse(e.dateTo) - Date.parse(e.dateFrom) > 366 * 864e5)
      ctx.addIssue({ code: "custom", message: "Acara maksimal 1 tahun", path: ["dateTo"] });
    if (!e.allDay && !e.timeFrom)
      ctx.addIssue({
        code: "custom",
        message: "Isi jam mulai atau tandai sepanjang hari",
        path: ["timeFrom"],
      });
    if (!e.allDay && e.timeFrom && e.timeTo && e.dateFrom === e.dateTo && e.timeTo < e.timeFrom)
      ctx.addIssue({ code: "custom", message: "Jam selesai sebelum jam mulai", path: ["timeTo"] });
  });
