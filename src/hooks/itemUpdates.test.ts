import { describe, expect, it } from "vitest";
import { applyItemUpdates, normalizeStreamedItem } from "./itemUpdates";
import type { MediaItem } from "./useIndexing";

const item = (id: number, extra: Partial<MediaItem> = {}): MediaItem => ({
  id,
  ftp_path: `/Peliculas/${id}.mkv`,
  filename: `${id}.mkv`,
  ...extra,
});

describe("normalizeStreamedItem", () => {
  it("joins a streamed languages array like the stored row", () => {
    const streamed = { ...item(1), languages: ["es", "en"] as unknown as string };
    expect(normalizeStreamedItem(streamed).languages).toBe("es,en");
  });

  it("drops an empty languages array", () => {
    const streamed = { ...item(1), languages: [] as unknown as string };
    expect(normalizeStreamedItem(streamed).languages).toBeUndefined();
  });

  it("leaves a string or a missing value alone", () => {
    const stored = item(1, { languages: "es" });
    expect(normalizeStreamedItem(stored)).toBe(stored);
    const none = item(2);
    expect(normalizeStreamedItem(none)).toBe(none);
  });
});

describe("applyItemUpdates", () => {
  it("appends new items and patches known ones", () => {
    const prev = [item(1)];
    const index = new Map([[1, 0]]);
    const next = applyItemUpdates(
      prev,
      index,
      [item(2)],
      new Map([[1, { tmdb_id: 10 }]]),
    );
    expect(next.map((i) => i.id)).toEqual([1, 2]);
    expect(next[0].tmdb_id).toBe(10);
    expect(index.get(2)).toBe(1);
  });

  it("gives the same result when React calls it twice with the same list", () => {
    const prev = [item(1)];
    const index = new Map([[1, 0]]);
    const additions = [item(2), item(3)];
    const patches = new Map([[2, { tmdb_id: 20 }]]);
    const first = applyItemUpdates(prev, index, additions, patches);
    const second = applyItemUpdates(prev, index, additions, patches);
    expect(second).toEqual(first);
    expect(second.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(second[1].filename).toBe("2.mkv");
  });

  it("never turns a patch for a missing item into an item", () => {
    const prev = [item(1)];
    // Left behind by an earlier call that React threw away.
    const index = new Map([
      [1, 0],
      [5, 1],
    ]);
    const next = applyItemUpdates(prev, index, [], new Map([[5, { tmdb_id: 50 }]]));
    expect(next).toBe(prev);
  });

  it("adds an item once even if a batch repeats it", () => {
    const next = applyItemUpdates([], new Map(), [item(1), item(1)], new Map());
    expect(next.map((i) => i.id)).toEqual([1]);
  });
});
