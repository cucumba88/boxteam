import { describe, expect, it } from "vitest";
import type { Peticion } from "../peticiones/types";
import {
  episodesInName,
  findPeticion,
  holdReason,
  isUhd,
  markOf,
  whoAsked,
} from "./peticionMatch";

const request = (over: Partial<Peticion> = {}): Peticion => ({
  account_id: 0, id: 1, media_type: "movie", tmdb_id: 10, season: null, title: "La última marea",
  year: 2026, poster_path: null, status: "pending", reject_reason: null, created_by: "ana",
  created_at: 0, updated_at: 0, votes: 4, voted_by_me: false, votes_hd: 4, votes_uhd: 0, ...over,
});
const season = (over: Partial<Peticion> = {}) => request({ media_type: "tv", season: 2, ...over });

describe("findPeticion", () => {
  const list = [request(), season({ id: 2 }), season({ id: 3, season: 3 })];
  const target = { mediaType: "tv" as const, tmdbId: 10, season: 3, uhd: false };
  it("matches the namespace, the title and the season", () => {
    expect(findPeticion(list, target)?.id).toBe(3);
    expect(findPeticion(list, { ...target, mediaType: "movie", season: null })?.id).toBe(1);
  });
  it("finds nothing for another season, title or an unmatched file", () => {
    expect(findPeticion(list, { ...target, season: 1 })).toBeNull();
    expect(findPeticion(list, { ...target, tmdbId: 11 })).toBeNull();
    expect(findPeticion(list, { ...target, tmdbId: null })).toBeNull();
  });
});

describe("holdReason", () => {
  const up = { uhd: false, wholeSeason: false, episodes: [8] };
  it("marks a film, unless it was asked for in 4K and this is not", () => {
    expect(holdReason(request(), up, null)).toBeNull();
    expect(holdReason(request({ votes_uhd: 1 }), up, null)).toEqual({ kind: "quality" });
    expect(holdReason(request({ votes_uhd: 1 }), { ...up, uhd: true }, null)).toBeNull();
  });
  it("marks an episode only when it completes the season", () => {
    expect(holdReason(season(), up, [8])).toBeNull();
    expect(holdReason(season(), up, [6, 7, 8])).toEqual({ kind: "missing", count: 2 });
    expect(holdReason(season(), { ...up, episodes: [8, 7, 6] }, [6, 7, 8])).toBeNull();
    expect(holdReason(season(), up, null)).toEqual({ kind: "unknown" });
  });
  it("marks a season folder it can't check, not one with gaps", () => {
    const folder = { uhd: false, wholeSeason: true, episodes: [1, 2] };
    expect(holdReason(season(), folder, null)).toBeNull();
    expect(holdReason(season(), folder, [1, 2, 3])).toEqual({ kind: "missing", count: 1 });
  });
});

it("reads the episodes of a file name", () => {
  const nums = (n: string) => episodesInName(n).map((e) => e.episode);
  expect(episodesInName("Serie (2026) S02E07 WEB-DL 1080p.mkv")).toEqual([{ season: 2, episode: 7 }]);
  expect(nums("Serie S01E01-E03.mkv")).toEqual([1, 2, 3]);
  expect(nums("Serie S01E01E02.mkv")).toEqual([1, 2]);
  expect(nums("Serie S01E05-1080p.mkv")).toEqual([5]);
  expect(nums("Película (2026).mkv")).toEqual([]);
});

it("says who asked", () => {
  expect(markOf(request())).toEqual({ askedBy: "ana", others: 3 });
  expect(markOf(null)).toEqual({ askedBy: null, others: 0 });
  expect(whoAsked(request())).toBe("la pidió ana y la votaron 3 más");
  expect(whoAsked(request({ votes: 2 }))).toBe("la pidió ana y la votó 1 más");
  expect(whoAsked(request({ votes: 1 }))).toBe("la pidió ana");
});

it("tells 4K apart", () => {
  expect([isUhd("2160p"), isUhd("4K"), isUhd("1080p"), isUhd(null)]).toEqual([true, true, false, false]);
});
