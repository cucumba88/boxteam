import { describe, expect, it } from "vitest";
import type { Peticion } from "../peticiones/types";
import type { Downloaded, Period, TopTitle } from "./types";
import { biggest, comparedWith, downloadedUploads, lastDownloads, missing, periodBefore, readyToDownload, toUpload, toVote, waits, waitsText } from "./useful";

const DAY = 86_400;
const NOW = 1_800_000_000;
const down = (key: string, last = NOW, month = "2026-12", bytes = 1e9): Downloaded => ({
  month, key, title: key, media_type: key.split(":")[0], genres: [], files: 1, bytes, poster: null, hd: 0, uhd: 1, last, slots: [0],
});
const top = (media_type: "movie" | "tv", tmdb_id: number): TopTitle => ({ media_type, tmdb_id, title: `${tmdb_id}`, poster_path: null, people: 3 });
const ask = (id: number, over: Partial<Peticion> = {}): Peticion => ({
  account_id: 1, id, media_type: "movie", tmdb_id: id, season: null, title: `${id}`, year: null, poster_path: null, status: "uploaded",
  reject_reason: null, created_by: "ana", created_at: NOW - 9 * DAY, updated_at: NOW - DAY, votes: 1, voted_by_me: true, uploaded_at: NOW - DAY, ...over,
});
const none = new Set<string>();

describe("missing", () => {
  it("leaves out what they downloaded, said they have, or is not on the FTP", () => {
    const list = [top("movie", 1), top("tv", 1), top("movie", 2), top("movie", 3), top("movie", 4)];
    const library = new Set(["movie:1", "tv:1", "movie:2", "movie:3"]);
    const left = missing(list, library, lastDownloads([down("movie:1")]), new Set(["movie:2"]));
    expect(left.map((t) => `${t.media_type}:${t.tmdb_id}`)).toEqual(["tv:1", "movie:3"]);
  });
});

describe("readyToDownload", () => {
  const library = new Set(["movie:1", "movie:2", "movie:3", "tv:7"]);
  const ready = (requests: Peticion[], downloads: Downloaded[] = [], have = none) =>
    readyToDownload(requests, library, lastDownloads(downloads), have, NOW).map((r) => r.id);

  it("has the latest first, without the downloaded or the ones they have", () => {
    const list = [ask(1, { uploaded_at: NOW - 5 * DAY }), ask(2), ask(3)];
    expect(ready(list)).toEqual([2, 3, 1]);
    expect(ready(list, [down("movie:2")], new Set(["movie:3"]))).toEqual([1]);
  });

  it("only takes what is theirs, uploaded, recent and on the FTP", () => {
    expect(ready([ask(1, { voted_by_me: false }), ask(2, { status: "accepted" }), ask(3, { uploaded_at: NOW - 61 * DAY }), ask(9)])).toEqual([]);
  });

  it("offers a new season of a series they had", () => {
    const season = ask(8, { media_type: "tv", tmdb_id: 7, season: 2 });
    expect(ready([season], [down("tv:7", NOW - 3 * DAY)])).toEqual([8]);
    expect(ready([season], [down("tv:7", NOW)])).toEqual([]);
  });

  it("shows a series with two seasons once", () => {
    const season = (id: number) => ask(id, { media_type: "tv", tmdb_id: 7, season: id });
    expect(ready([season(1), season(2)])).toHaveLength(1);
  });
});

describe("toVote", () => {
  it("is open, not voted by them, most voted first", () => {
    const list = [ask(1, { status: "pending", voted_by_me: false }), ask(2, { status: "accepted", voted_by_me: false, votes: 4 }), ask(3, { status: "pending" }), ask(4, { voted_by_me: false })];
    expect(toVote(list).map((r) => r.id)).toEqual([2, 1]);
  });
});

describe("for who uploads", () => {
  it("starts with the most voted, mine included, without the ones waiting for a yes", () => {
    const open = (id: number, over: Partial<Peticion>) => ask(id, { status: "pending", ...over });
    const list = [open(1, { created_at: NOW - DAY }), open(2, { votes: 3 }), open(3, {}), ask(4), open(-5, { waiting: true })];
    expect(toUpload(list).map((r) => r.id)).toEqual([2, 3, 1]);
  });

  it("tells nobody yet from not known", () => {
    const up = (people?: number | null) => ({ media_type: "movie" as const, tmdb_id: 1, season: null, title: "", poster_path: null, created_at: 0, uploaded_at: 0, people });
    const { known, some } = downloadedUploads([up(3), up(0), up(null), up()]);
    expect([known.length, some]).toEqual([2, 1]);
  });
});

describe("waits", () => {
  const took = (...days: number[]) => days.map((d) => ({ created_at: NOW, uploaded_at: NOW + d * DAY }));

  it("says nothing with too few", () => {
    expect(waits(took(1, 2, 3, 4))).toBeNull();
  });

  it("counts by stretches and finds half and 8 out of 10", () => {
    const w = waits(took(40, 0.5, 2, 1, 6, 20, 0, 2, 7, 3));
    expect(w?.buckets).toEqual([2, 3, 3, 1, 1]);
    expect([w?.total, w?.half, w?.most]).toEqual([10, 2 * DAY, 7 * DAY]);
    expect(waitsText(w!, true)).toBe("La mitad llega en 2 días o menos; 8 de cada 10, en 7 días o menos.");
  });
});

describe("against the period before", () => {
  const period = (over: Partial<Period>): Period => ({ people: 3, enough: true, files: 5, bytes: 1, titles: 51, movies: 0, tv: 0, hd: 0, uhd: 0, top: [], genres: [], slots: [], ...over });

  it("knows which one it is", () => {
    expect(["2026-12", "2027-01", "2026"].map(periodBefore)).toEqual(["2026-11", "2026-12", "2025"]);
  });

  it("is left out when there are no figures", () => {
    const titles = (p: Period) => String(p.titles);
    expect(comparedWith("2027-03", period({}), titles, true)).toBe("En todo febrero, 51");
    expect(comparedWith("2028", period({}), titles, true)).toBe("En todo 2027, 51");
    expect(comparedWith("2027-03", undefined, titles, true)).toBeUndefined();
    expect(comparedWith("2027-03", period({ enough: false }), titles, true)).toBeUndefined();
    expect(comparedWith("2027-03", period({ files: 0 }), titles, true)).toBeUndefined();
  });

  it("is left out against the month and year the count began in", () => {
    const titles = (p: Period) => String(p.titles);
    expect(comparedWith("2027-01", period({}), titles, true)).toBeUndefined();
    expect(comparedWith("2027", period({}), titles, true)).toBeUndefined();
  });
});

describe("biggest", () => {
  it("adds up a title over the year", () => {
    const list = [down("movie:1", NOW, "2026-12", 5), down("tv:2", NOW, "2026-11", 4), down("tv:2", NOW, "2026-12", 3)];
    expect(biggest("2026", list).map((t) => [t.key, t.bytes])).toEqual([["tv:2", 7], ["movie:1", 5]]);
    expect(biggest("2026-12", list, 1).map((t) => t.key)).toEqual(["movie:1"]);
  });
});
