import { describe, expect, it } from "vitest";
import { buildIndex, libraryKeys, mediaKey, shortDate, statusOf, yearOf } from "./discoverState";
import type { Peticion } from "../peticiones/types";
import type { WatchlistItem } from "../watchlist/types";
import type { DiscoverItem } from "./types";

const item = (id: number, media_type: "movie" | "tv"): DiscoverItem => ({ id, media_type, title: `T${id}` });

const request = (tmdb_id: number, media_type: "movie" | "tv", status: Peticion["status"]): Peticion => ({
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
});
