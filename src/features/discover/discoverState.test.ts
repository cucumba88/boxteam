import { describe, expect, it } from "vitest";
import { buildIndex, cardDate, episodeLabel, libraryKeys, mediaKey, relativeDay, releaseChip, shortDate, statusOf, tastesFirst, yearOf } from "./discoverState";
import { extraSeeds, recommendationHint, recommendationTitle } from "./recommendations";
import type { Peticion } from "../peticiones/types";
import type { WatchlistItem } from "../watchlist/types";
import type { DiscoverItem } from "./types";

const item = (id: number, media_type: "movie" | "tv"): DiscoverItem => ({ id, media_type, title: `T${id}` });

const request = (tmdb_id: number, media_type: "movie" | "tv", status: Peticion["status"]): Peticion => ({
  account_id: 1,
  id: tmdb_id,
  media_type,
  tmdb_id,
  season: media_type === "tv" ? 1 : null,
  title: "x",
  year: null,
  poster_path: null,
  status,
  reject_reason: null,
  created_by: "a",
  created_at: 0,
  updated_at: 0,
  votes: 1,
  voted_by_me: false,
});

const follow = (id: number, tmdb_id: number, tmdb_type: "movie" | "tv") =>
  ({ id, tmdb_id, tmdb_type }) as WatchlistItem;

describe("discover status", () => {
  it("keeps films and shows with the same TMDB id apart", () => {
    const lib = libraryKeys([
      { tmdb_id: 10, tmdb_type: "movie" },
      { tmdb_id: 20, tmdb_type: "tv" },
      { tmdb_id: null, tmdb_type: "movie" },
    ]);
    expect(lib).toEqual(new Set([mediaKey("movie", 10), mediaKey("tv", 20)]));
    const index = buildIndex(lib, [], []);
    expect(statusOf(item(10, "movie"), index).inLibrary).toBe(true);
    expect(statusOf(item(10, "tv"), index).inLibrary).toBe(false);
  });

  it("only counts open requests as requested", () => {
    const index = buildIndex(
      new Set(),
      [request(1, "movie", "pending"), request(2, "tv", "rejected"), request(3, "movie", "uploaded")],
      [follow(9, 2, "tv")],
    );
    expect(statusOf(item(1, "movie"), index)).toMatchObject({ requested: true, uploaded: false });
    expect(statusOf(item(2, "tv"), index)).toMatchObject({ requested: false, following: true, watchlistId: 9 });
    expect(statusOf(item(3, "movie"), index)).toMatchObject({ requested: false, uploaded: true });
  });

  it("formats dates", () => {
    expect(yearOf("2026-03-14")).toBe(2026);
    expect(yearOf(null)).toBeNull();
    expect(shortDate("2026-03-14")).toBe("14 mar 2026");
    expect(shortDate("")).toBeNull();
  });

  it("says when, relative to today", () => {
    const today = "2026-12-11";
    expect(relativeDay("2026-12-11", today, true)).toBe("Hoy");
    expect(relativeDay("2026-12-10", today, true)).toBe("Ayer");
    expect(relativeDay("2026-12-02", today, true)).toBe("Hace 9 días");
    expect(relativeDay("2026-12-15", today, true)).toBe("Dentro de 4 días");
    expect(relativeDay("2027-01-13", today, true)).toBe("13 ene 2027");
    expect(relativeDay(null, today, true)).toBeNull();
  });

  it("labels series episodes and premieres", () => {
    const tv = (season: number | null, episode: number | null, new_series = false) =>
      ({ ...item(1, "tv"), season, episode, new_series }) as DiscoverItem;
    expect(episodeLabel(tv(28, 7), true)).toBe("T28 · E7");
    expect(episodeLabel(tv(2, 1), true)).toBe("Temporada 2");
    expect(episodeLabel(tv(1, 1, true), true)).toBe("Serie nueva");
    expect(episodeLabel(tv(null, null), true)).toBeNull();
    expect(episodeLabel(item(1, "movie"), true)).toBeNull();
  });

  it("dates a card by row and words the hero chip", () => {
    const today = "2026-12-11";
    const film = { ...item(1, "movie"), release_date: "2026-12-02", event_date: "2026-12-02" };
    expect(cardDate(film, "recent", today, true)).toBe("Hace 9 días");
    expect(cardDate(film, "top_rated", today, true)).toBe("2026");
    expect(releaseChip(film, today, true)).toBe("Estreno hace 9 días");
    const ep = { ...item(2, "tv"), season: 3, episode: 4, event_date: "2026-12-08" } as DiscoverItem;
    expect(releaseChip(ep, today, true)).toBe("Nuevo episodio hace 3 días");
    expect(releaseChip({ ...film, event_date: "2020-01-01" }, today, true)).toBeNull();
  });
});

describe("recommendations", () => {
  const row = (genres: number[], downloaded: boolean, title = "X") => ({
    seed: { key: "movie:1", title, downloaded },
    genres,
    items: [],
  });
  it("uses what they asked for before what they follow, once each", () => {
    const seeds = extraSeeds(
      [{ ...request(1, "movie", "pending"), voted_by_me: true }, request(2, "movie", "pending")],
      [follow(1, 1, "movie"), follow(2, 3, "tv")],
    );
    expect([...seeds].map(([k, s]) => [k, s.why])).toEqual([["movie:1", "asked"], ["tv:3", "followed"]]);
  });
  it("says why, and what they have in common", () => {
    const seeds = extraSeeds([{ ...request(1, "movie", "pending"), title: "Y", voted_by_me: true }], []);
    expect(recommendationTitle(row([], true), seeds, true)).toBe("Porque descargaste X");
    expect(recommendationTitle(row([], false, ""), seeds, true)).toBe("Porque pediste Y");
    expect(recommendationHint(row([28, 36], true), "es")).toBe("Acción e historia, ya en el FTP");
    expect(recommendationHint(row([], true), "es")).toMatch(/parecidos/);
  });
});

describe("tastesFirst", () => {
  const list = [
    { ...item(1, "movie"), genres: [35] },
    { ...item(2, "movie"), genres: [27] },
    { ...item(3, "tv"), providers: [8] },
    { ...item(4, "tv"), genres: [27], providers: [8] },
  ];
  it("changes nothing without tastes", () => {
    expect(tastesFirst(list, { genres: [], platforms: [] })).toBe(list);
  });
  it("puts both first, then one, then the rest in their order", () => {
    expect(tastesFirst(list, { genres: [27], platforms: [8] }).map((i) => i.id)).toEqual([4, 2, 3, 1]);
  });
});
