import { describe, expect, it } from "vitest";
import { employeeSkillsSchema, jobSkillsSchema, skillGap, skillMatch } from "./skills.js";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

describe("matriks kompetensi", () => {
  it("skillGap: memenuhi, kurang, belum punya", () => {
    expect(skillGap(3, 4)).toEqual({ gap: 0, status: "met" });
    expect(skillGap(3, 3)).toEqual({ gap: 0, status: "met" });
    expect(skillGap(4, 2)).toEqual({ gap: 2, status: "partial" });
    expect(skillGap(2, null)).toEqual({ gap: 2, status: "missing" });
  });

  it("skillMatch: kelebihan tingkat tidak menutup kekurangan kompetensi lain", () => {
    const req = [
      { skillId: A, level: 4 },
      { skillId: B, level: 2 },
    ];
    expect(skillMatch(req, { [A]: 5, [B]: 0 })).toBe(67);
    expect(skillMatch(req, new Map([[A, 2]]))).toBe(33);
    expect(skillMatch(req, { [A]: 4, [B]: 3 })).toBe(100);
    expect(skillMatch([], {})).toBeNull();
  });

  it("validasi: tingkat 1–5, tanpa kompetensi ganda", () => {
    expect(jobSkillsSchema.safeParse({ skills: [{ skillId: A, level: 6 }] }).success).toBe(false);
    expect(
      jobSkillsSchema.safeParse({
        skills: [
          { skillId: A, level: 2 },
          { skillId: A, level: 3 },
        ],
      }).success,
    ).toBe(false);
    expect(employeeSkillsSchema.parse({ skills: [{ skillId: A, level: null }] }).skills[0]!.level).toBeNull();
  });
});
