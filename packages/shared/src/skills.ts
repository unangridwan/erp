import { z } from "zod";

/** Tingkat kompetensi 1–5. */
export const SKILL_LEVELS = [1, 2, 3, 4, 5] as const;
export const SKILL_LEVEL_LABEL: Record<number, { id: string; en: string }> = {
  1: { id: "Dasar", en: "Basic" },
  2: { id: "Berkembang", en: "Developing" },
  3: { id: "Mahir", en: "Proficient" },
  4: { id: "Lanjut", en: "Advanced" },
  5: { id: "Ahli", en: "Expert" },
};

export type SkillStatus = "met" | "partial" | "missing";

/** Kesenjangan satu kompetensi: `gap` = kekurangan tingkat (0 bila memenuhi). */
export function skillGap(required: number, actual: number | null | undefined) {
  const level = actual ?? 0;
  const gap = Math.max(0, required - level);
  const status: SkillStatus = gap === 0 ? "met" : level > 0 ? "partial" : "missing";
  return { gap, status };
}

/**
 * Persen kecocokan karyawan terhadap kebutuhan jabatan: Σ min(aktual, butuh) / Σ butuh × 100 (dibulatkan).
 * Jabatan tanpa kebutuhan = null.
 */
export function skillMatch(
  requirements: { skillId: string; level: number }[],
  levels: Map<string, number> | Record<string, number>,
) {
  const get = (id: string) => (levels instanceof Map ? levels.get(id) : levels[id]) ?? 0;
  const need = requirements.reduce((s, r) => s + r.level, 0);
  if (need === 0) return null;
  const have = requirements.reduce((s, r) => s + Math.min(get(r.skillId), r.level), 0);
  return Math.round((have / need) * 100);
}

const level = z.coerce.number().int().min(1).max(5);

export const skillSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().max(80).nullish(),
  description: z.string().trim().max(1000).nullish(),
  active: z.boolean().default(true),
});

const skillLevelList = z
  .array(z.object({ skillId: z.string().uuid(), level }))
  .max(200)
  .superRefine((rows, ctx) => {
    const seen = new Set<string>();
    rows.forEach((r, i) => {
      if (seen.has(r.skillId))
        ctx.addIssue({ code: "custom", message: "Kompetensi ganda", path: [i, "skillId"] });
      seen.add(r.skillId);
    });
  });

/** Kebutuhan kompetensi jabatan (mengganti seluruh daftar). */
export const jobSkillsSchema = z.object({ skills: skillLevelList });

/** Tingkat kompetensi karyawan (upsert); `level` null = hapus. */
export const employeeSkillsSchema = z.object({
  skills: z
    .array(
      z.object({
        skillId: z.string().uuid(),
        level: level.nullable(),
        note: z.string().trim().max(500).nullish(),
      }),
    )
    .max(200)
    .superRefine((rows, ctx) => {
      const seen = new Set<string>();
      rows.forEach((r, i) => {
        if (seen.has(r.skillId))
          ctx.addIssue({ code: "custom", message: "Kompetensi ganda", path: [i, "skillId"] });
        seen.add(r.skillId);
      });
    }),
});

/** Kompetensi yang diajarkan pelatihan. */
export const trainingSkillsSchema = skillLevelList;
