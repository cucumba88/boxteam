import { describe, expect, it } from "vitest";
import { axisTop, formatSize, formatWait, hasMine, monthsOf, myYear, yearsWith, type Downloaded, type MyMonth } from "./types";

const down = (month: string, key: string, media_type: string, gb: number, genres: number[] = []): Downloaded => ({
  month,
  key,
  title: key,
  media_type,
  genres,
  files: 1,
  bytes: gb * 1e9,
});
const mine = (month: string, uploaded: number, waited: number): MyMonth => ({ month, requested: 1, votes: 2, uploaded, waited });

describe("myYear", () => {
  const downloads = [
    down("2025-12", "movie:9", "movie", 50),
    down("2026-01", "movie:1", "movie", 4, [28]),
    down("2026-01", "tv:5", "tv", 2, [10759, 18]),
    down("2026-03", "tv:5", "tv", 10, [10759, 18]),
    down("2026-03", "suelta", "", 1, [99999]),
  ];

  it("counts a series once however many months it took", () => {
    const y = myYear(2026, downloads, []);
    expect([y.movies, y.tv, y.other, y.files]).toEqual([1, 1, 1, 4]);
    expect(y.bytes).toBe(17e9);
    expect([y.tvByMonth[0], y.tvByMonth[2], y.topMonth]).toEqual([1, 1, 2]);
  });

  it("names the joint genres of series and drops unknown ones", () => {
    expect(myYear(2026, downloads, []).genres).toEqual([
      { id: 28, titles: 2 },
      { id: 12, titles: 1 },
      { id: 18, titles: 1 },
    ]);
  });

  it("averages the wait over what was uploaded, across servers", () => {
    const y = myYear(2026, [], [mine("2026-02", 1, 3600), mine("2026-02", 3, 10800), mine("2025-02", 9, 9)]);
    expect([y.requested, y.votes, y.uploaded, y.avgWait]).toEqual([2, 4, 4, 3600]);
  });

  it("is empty without anything that year", () => {
    const y = myYear(2024, downloads, []);
    expect(hasMine(y)).toBe(false);
    expect([y.avgWait, y.topMonth]).toEqual([null, null]);
  });
});

describe("formats", () => {
  it("writes sizes, waits and axes in round numbers", () => {
    expect([formatSize(0, true), formatSize(840e6, true), formatSize(1.25e12, true)]).toEqual(["0 GB", "840 MB", "1,3 TB"]);
    expect([formatWait(60, true), formatWait(36000, true), formatWait(3 * 86400, true)]).toEqual(["menos de 1 h", "10 h", "3 días"]);
    expect([0, 3, 18, 21, 260].map(axisTop)).toEqual([1, 4, 20, 40, 400]);
  });

  it("lists months and years", () => {
    expect(monthsOf(2026)[11]).toBe("2026-12");
    expect(yearsWith(["2024-05", "2024-06"], 2026)).toEqual([2026, 2024]);
  });
});
