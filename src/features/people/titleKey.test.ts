import { describe, expect, it } from "vitest";
import { countAmong, titleKey } from "./titleKey";
import type { Person } from "./types";

describe("titleKey", () => {
  it("tells a film from a series with the same number", () => {
    expect(titleKey({ tmdb_id: 1, tmdb_type: "movie", media_type: "movie" })).toBe("movie:1");
    expect(titleKey({ tmdb_id: 1, tmdb_type: "tv", media_type: "documentary" })).toBe("tv:1");
  });

  it("falls back to the library section", () => {
    expect(titleKey({ tmdb_id: 2, tmdb_type: undefined, media_type: "classic_tv" })).toBe("tv:2");
    expect(titleKey({ tmdb_id: 2, tmdb_type: "documentary", media_type: "documentary" })).toBe("movie:2");
  });

  it("has none without a TMDB match", () => {
    expect(titleKey({ tmdb_id: undefined, tmdb_type: undefined, media_type: "movie" })).toBeNull();
  });
});

describe("countAmong", () => {
  const person = (id: number, titles: string[]): Person => ({ id, name: `P${id}`, photo: null, titles, whole: true });
  const film = (tmdb_id: number) => ({ tmdb_id, tmdb_type: "movie", media_type: "movie" as const });

  it("counts titles, not files, and only what is on screen", () => {
    const people = [person(1, ["movie:1", "movie:9"]), person(2, ["movie:1", "movie:2"]), person(3, ["movie:9"])];
    const found = countAmong(people, [film(1), film(1), film(2)]);
    expect(found.map(({ person: p, count }) => [p.id, count])).toEqual([[2, 2], [1, 1]]);
  });
});
