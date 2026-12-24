import { describe, expect, it } from "vitest";
import { loadLevel, mondayOf, projectAccessSchema, scheduleDayHours, spreadTaskHours } from "./index.js";

const weekday = (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
// 2026-03-02 = Senin.
const weeks = ["2026-03-02", "2026-03-09", "2026-03-16"];
const spread = (p: Partial<Parameters<typeof spreadTaskHours>[0]>) => {
  const r = spreadTaskHours({
    start: null,
    due: null,
    hours: 10,
    today: "2026-03-02",
    weeks,
    isWorkday: weekday,
    ...p,
  });
  return r && Object.fromEntries([...r].map(([k, v]) => [k, Math.round(v * 100) / 100]));
};

describe("beban kerja", () => {
  it("Senin minggu tanggal", () => {
    expect(mondayOf("2026-03-02")).toBe("2026-03-02");
    expect(mondayOf("2026-03-08")).toBe("2026-03-02");
  });
  it("sebar rata di hari kerja, melewati akhir pekan", () => {
    expect(spread({ start: "2026-03-05", due: "2026-03-10" })).toEqual({ 0: 5, 1: 5 });
  });
  it("mulai yang sudah lewat dihitung dari hari ini", () => {
    expect(spread({ start: "2026-02-01", due: "2026-03-06" })).toEqual({ 0: 10 });
  });
  it("lewat tenggat dibebankan ke hari kerja terdekat", () => {
    expect(spread({ due: "2026-02-20" })).toEqual({ 0: 10 });
    expect(spread({ due: "2026-02-20", today: "2026-03-07" })).toEqual({ 1: 10 });
  });
  it("tanpa tanggal = belum dijadwalkan; hanya satu tanggal = hari itu", () => {
    expect(spread({})).toBeNull();
    expect(spread({ start: "2026-03-11" })).toEqual({ 1: 10 });
    expect(spread({ due: "2026-03-14" })).toEqual({ 1: 10 });
  });
  it("di luar rentang minggu hanya porsi yang terlihat", () => {
    expect(spread({ start: "2026-03-20", due: "2026-03-23" })).toEqual({ 2: 5 });
    expect(spread({ start: "2026-05-01", due: "2026-05-02" })).toEqual({});
  });
  it("jam jadwal & tingkat beban", () => {
    expect(scheduleDayHours("08:00", "17:00")).toBe(8);
    expect(scheduleDayHours("22:00", "06:00")).toBe(7);
    expect(scheduleDayHours("08:00", "12:00")).toBe(4);
    expect(scheduleDayHours(null, null)).toBe(8);
    expect([
      loadLevel(0, 40),
      loadLevel(20, 40),
      loadLevel(32, 40),
      loadLevel(41, 40),
      loadLevel(1, 0),
    ]).toEqual(["none", "ok", "full", "over", "over"]);
  });
  it("akses menolak pengguna ganda", () => {
    const userId = "3f0c1a52-6a0e-4a55-9d62-0d6a3f1f0a11";
    const row = { userId, role: "viewer" };
    expect(projectAccessSchema.safeParse({ privacy: "private", users: [row] }).success).toBe(true);
    expect(projectAccessSchema.safeParse({ privacy: "private", users: [row, row] }).success).toBe(false);
  });
});
