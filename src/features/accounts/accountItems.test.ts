import { describe, expect, it } from "vitest";
import type { MediaItem } from "../../hooks/useIndexing";
import { accountsByTitle, compareVersions, fileKey } from "./accountItems";
import { withInferredTypes } from "./folderTypes";

const item = (over: Partial<MediaItem>): MediaItem => ({
  id: 1,
  ftp_path: "/Films/A.mkv",
  filename: "A.mkv",
  media_type: "movie",
  resolution: "1080p",
  ...over,
});

describe("files of several accounts", () => {
  it("tells the same path in two accounts apart", () => {
    expect(fileKey(item({ account_id: 2 }))).not.toBe(fileKey(item({ account_id: 1 })));
    // Downloads saved before accounts existed belong to the main one.
    expect(fileKey({ ftp_path: "/Films/A.mkv" })).toBe(fileKey(item({ account_id: 1 })));
  });

  it("orders versions by quality and then by the default account", () => {
    const main = item({ id: 1, account_id: 1 });
    const other = item({ id: 2, account_id: 2 });
    const uhd = item({ id: 3, account_id: 1, resolution: "2160p" });
    const order = [main, other, uhd].sort((a, b) => compareVersions(a, b, 2));
    expect(order.map((i) => i.id)).toEqual([3, 2, 1]);
  });

  it("lists the accounts of each title, sharing equal lists", () => {
    const map = accountsByTitle(
      [
        item({ tmdb_id: 5, account_id: 2 }),
        item({ tmdb_id: 5, account_id: 1 }),
        item({ tmdb_id: 6, account_id: 1 }),
        item({ tmdb_id: 7, account_id: 1 }),
      ],
      [1, 2],
    );
    expect(map.get("tmdb:5")).toEqual([1, 2]);
    expect(map.get("tmdb:6")).toEqual([1]);
    expect(map.get("tmdb:6")).toBe(map.get("tmdb:7"));
  });
});

describe("folder types of an extra account", () => {
  it("only adds what the names say and keeps what was chosen", () => {
    const raw = withInferredTypes('{"Cosas":"tv"}', ["Cosas", "Peliculas", "Backup"]);
    expect(JSON.parse(raw)).toEqual({ Cosas: "tv", Peliculas: "movie" });
  });
});
