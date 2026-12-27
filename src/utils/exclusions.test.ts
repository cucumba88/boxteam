import { describe, expect, it } from "vitest";
import type { DiscoverItem } from "../features/discover/types";
import { discoverWithoutExcluded, withoutExcluded } from "./exclusions";

const film = (id: number, tmdb_genres: number[] | string, media_type = "movie") => ({ id, tmdb_genres, media_type });
const ids = (list: { id: number }[]) => list.map((item) => item.id);

describe("withoutExcluded", () => {
  it("changes nothing without exclusions", () => {
    const items = [film(1, [27])];
    expect(withoutExcluded(items, { genres: [], kinds: [] })).toBe(items);
  });
  it("leaves out genres, also stored as text, and whole kinds", () => {
    const items = [film(1, [27, 53]), film(2, "[27]"), film(3, "broken"), film(4, [18], "documentary"), film(5, [18])];
    expect(ids(withoutExcluded(items, { genres: [27], kinds: ["documentary"] }))).toEqual([3, 5]);
  });
  it("keeps a joint series genre until both halves are out", () => {
    const items = [film(1, [10765], "tv"), film(2, [14])];
    expect(ids(withoutExcluded(items, { genres: [14], kinds: [] }))).toEqual([1]);
    expect(ids(withoutExcluded(items, { genres: [14, 878], kinds: [] }))).toEqual([]);
  });
});

describe("discoverWithoutExcluded", () => {
  const item = (id: number, media_type: "movie" | "tv", genres: number[]) => ({ id, media_type, genres, title: "" }) as DiscoverItem;
  it("follows the same rules with split genres", () => {
    const items = [item(1, "tv", [878, 14]), item(2, "movie", [878, 14]), item(3, "movie", [99]), item(4, "tv", [18])];
    expect(ids(discoverWithoutExcluded(items, { genres: [14], kinds: ["documentary"] }))).toEqual([1, 4]);
    expect(ids(discoverWithoutExcluded(items, { genres: [], kinds: ["tv"] }))).toEqual([2, 3]);
  });
});
