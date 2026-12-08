import { describe, expect, it } from "vitest";
import {
  externalIdSearchTokens,
  externalIdToken,
  matchesExternalId,
  parseExternalId,
} from "./externalId";

describe("parseExternalId", () => {
  it("reads IMDb ids and links", () => {
    for (const q of [
      "tt0133093",
      " TT0133093 ",
      "https://www.imdb.com/title/tt0133093/",
      "https://m.imdb.com/es/title/tt0133093/?ref_=nv",
      "imdb.com/title/tt0133093",
    ]) {
      expect(parseExternalId(q)).toEqual({ kind: "imdb", id: "tt0133093" });
    }
  });

  it("reads TMDB links with their kind", () => {
    expect(
      parseExternalId("https://www.themoviedb.org/movie/603-the-matrix"),
    ).toEqual({ kind: "tmdb", id: 603, mediaType: "movie", explicit: true });
    expect(
      parseExternalId(
        "https://www.themoviedb.org/tv/1399-game-of-thrones/season/1?language=es",
      ),
    ).toEqual({ kind: "tmdb", id: 1399, mediaType: "tv", explicit: true });
  });

  it("reads tmdb tags and bare numbers", () => {
    for (const q of ["tmdb-603", "{tmdb-603}", "tmdb:603", "TMDB 603"]) {
      expect(parseExternalId(q)).toEqual({
        kind: "tmdb",
        id: 603,
        explicit: true,
      });
    }
    expect(parseExternalId("1917")).toEqual({
      kind: "tmdb",
      id: 1917,
      explicit: false,
    });
  });

  it("leaves titles alone", () => {
    for (const q of ["", "The Matrix", "Blade Runner 2049", "Matrix tt0133093"]) {
      expect(parseExternalId(q)).toBeNull();
    }
  });
});

describe("matchesExternalId", () => {
  const matrix = { tmdb_id: 603, imdb_id: "tt0133093", tmdb_type: "movie" };
  it("matches by either id", () => {
    expect(matchesExternalId(parseExternalId("tt0133093")!, matrix)).toBe(true);
    expect(matchesExternalId(parseExternalId("603")!, matrix)).toBe(true);
    expect(matchesExternalId(parseExternalId("tt0000001")!, matrix)).toBe(false);
  });
  it("respects the kind a TMDB link names", () => {
    expect(
      matchesExternalId(parseExternalId("themoviedb.org/tv/603")!, matrix),
    ).toBe(false);
    expect(
      matchesExternalId(parseExternalId("themoviedb.org/movie/603")!, {
        ...matrix,
        tmdb_type: "documentary",
      }),
    ).toBe(true);
  });
  it("writes and reads palette tokens", () => {
    const tokens = externalIdSearchTokens(matrix);
    expect(tokens).toBe("tmdb:603 tt0133093");
    expect(tokens).toContain(externalIdToken(parseExternalId("{tmdb-603}")!));
  });
});
