import { describe, expect, it } from "vitest";
import { axisTop, busiest, lastTitles, myPeriod, namedGenres, periodName, periodsOf, tmdbOf, formatSize, formatWait, hasMine, monthsOf, myYear, yearsWith, type Downloaded, type MyMonth } from "./types";

const down = (month: string, key: string, media_type: string, gb: number, genres: number[] = []): Downloaded => ({
  month,
  key,
  title: key,
  media_type,
  genres,
  files: 1,
  bytes: gb * 1e9,
  poster: null,
  hd: 0,
  uhd: 1,
  last: Date.parse(`${month}-10`) / 1000,
  slots: [39],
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

describe("periods", () => {
  const downloads = [
    down("2025-12", "movie:9", "movie", 50),
    down("2026-01", "tv:5", "tv", 2, [10759]),
    down("2026-03", "tv:5", "tv", 10, [10759]),
    down("2026-03", "movie:1", "movie", 1, [28]),
  ];

  it("adds up a month or the whole year", () => {
    const month = myPeriod("2026-03", downloads);
    expect([month.titles, month.movies, month.tv, month.bytes, month.uhd, month.slots[39]]).toEqual([2, 1, 1, 11e9, 2, 2]);
    const year = myPeriod("2026", downloads);
    expect([year.titles, year.files]).toEqual([2, 3]);
    expect(year.genres[0]).toEqual({ id: 28, people: 2 });
  });

  it("lists each title once, the last one first", () => {
    expect(lastTitles("2026", downloads).map((d) => d.key)).toEqual(["tv:5", "movie:1"]);
    expect(tmdbOf("tv:5")).toEqual({ mediaType: "tv", tmdbId: 5 });
    expect(tmdbOf("suelta")).toBeNull();
  });

  it("names genres, periods and the busiest time", () => {
    expect(namedGenres([{ id: 10759, people: 3 }, { id: 28, people: 1 }, { id: 99999, people: 9 }])).toEqual([
      { id: 28, people: 4 },
      { id: 12, people: 3 },
    ]);
    expect(periodName("2026-12", true)).toBe("diciembre de 2026");
    expect(periodsOf(2026, new Date(2026, 1, 3))).toEqual(["2026-02", "2026-01"]);
    expect(busiest(myPeriod("2026", downloads).slots, true)).toBe("viernes de 21 a 24 h");
    expect(busiest([], true)).toBeNull();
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
