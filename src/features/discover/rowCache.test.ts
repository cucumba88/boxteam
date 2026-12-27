import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetRows, readRow, rowKey, saveRow } from "./rowCache";
import type { DiscoverItem } from "./types";

const title = (id: number, event_date?: string): DiscoverItem => ({ id, media_type: "movie", title: `T${id}`, event_date });
const DAY = 86_400_000;
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  forgetRows();
});

describe("rowCache", () => {
  it("keeps a row across restarts, for a week", () => {
    saveRow("recent|all|", [title(1)], 0);
    forgetRows();
    expect(readRow("recent|all|", "2026-01-01", 6 * DAY)).toEqual([title(1)]);
    expect(readRow("recent|all|", "2026-01-01", 8 * DAY)).toBeNull();
    expect(readRow("recent|tv|", "2026-01-01", 0)).toBeNull();
  });

  it("drops what is no longer coming", () => {
    saveRow("upcoming|all|", [title(1, "2026-01-01"), title(2, "2026-01-05")], 0);
    expect(readRow("upcoming|all|", "2026-01-02", 0)?.map((i) => i.id)).toEqual([2]);
  });

  it("keeps the newest rows only, and survives a broken copy", () => {
    for (let i = 0; i < 20; i++) saveRow(rowKey({ kind: "recent", mediaType: "all", provider: i }), [title(i)], i);
    expect(readRow("recent|all|3", "", 20)).toBeNull();
    expect(readRow("recent|all|19", "", 20)).not.toBeNull();
    stored.set("boxteam.discover.rows", "{oops");
    forgetRows();
    expect(readRow("recent|all|19", "", 20)).toBeNull();
  });
});
