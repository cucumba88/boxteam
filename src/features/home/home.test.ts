import { describe, expect, it } from "vitest";
import type { DownloadItem } from "../../hooks/useDownloads";
import type { MediaItem } from "../../hooks/useIndexing";
import type { Recommendation } from "../discover/types";
import type { Peticion } from "../peticiones/types";
import { DEFAULT_HOME, HOME_CARDS, HOME_ROWS, homeOf, moveBlock } from "./homeBlocks";
import { activeDownloads, forYou, homeTitles, myRequests, percent, readySince, sinceYesterday } from "./homeData";

const now = new Date(2026, 11, 27, 18, 0);
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString();
const item = (id: number, tmdb: number, indexed_at: string, extra: Partial<MediaItem> = {}): MediaItem => ({
  id, tmdb_id: tmdb, tmdb_type: "movie", media_type: "movie", ftp_path: `/${id}`, filename: `${id}.mkv`, indexed_at, ...extra,
});

describe("homeTitles", () => {
  const show = { tmdb_type: "tv", media_type: "tv", season: 2 };
  const items = [
    item(1, 10, at(27)),
    item(2, 11, at(26, 0)),
    item(3, 12, at(25, 23)),
    item(4, 20, at(26), { ...show, episode: 4 }),
    item(5, 20, at(27, 9), { ...show, episode: 5 }),
    item(6, 21, at(1), { ...show, episode: 1 }),
    // Same id as a followed series, but a film.
    item(7, 22, at(27, 1)),
  ];
  const titles = homeTitles(items, new Set(["tv:20", "tv:21", "tv:22"]), 1, now);

  it("counts each title once, from the start of yesterday", () => {
    expect(titles.newTitles).toBe(4);
    expect(titles.newFollowed).toBe(1);
  });
  it("shows the newest episode of what they follow, and not a film with the same id", () => {
    expect(titles.followed.map((i) => i.id)).toEqual([5, 6]);
  });
  it("sorts by arrival", () => {
    expect(titles.recent.map((i) => i.id)).toEqual([1, 5, 7, 2, 3, 6]);
  });
});

describe("summary", () => {
  const seconds = (day: number) => new Date(2026, 11, day).getTime() / 1000;
  const request = (id: number, patch: Partial<Peticion>) => ({ id, voted_by_me: true, status: "pending", created_at: id, updated_at: 0, ...patch }) as Peticion;
  const requests = [
    request(1, {}),
    request(2, { status: "uploaded", uploaded_at: seconds(26) }),
    request(3, { status: "uploaded", uploaded_at: seconds(2) }),
    request(4, { status: "rejected" }),
    request(5, { voted_by_me: false }),
    request(6, { status: "accepted" }),
  ];
  it("puts what just arrived before what waits", () => {
    expect(myRequests(requests, now).map((r) => r.id)).toEqual([2, 6, 1]);
    expect(readySince(requests, sinceYesterday(now))).toBe(1);
  });
  it("lists only what is under way", () => {
    const d = (id: number, status: DownloadItem["status"]) => ({ id, status }) as DownloadItem;
    expect(activeDownloads([d(1, "queued"), d(2, "done"), d(3, "downloading"), d(4, "error"), d(5, "paused")]).map((x) => x.id)).toEqual([3, 5, 1]);
    expect(percent({ bytes_done: 5, bytes_total: 0 })).toBe(0);
    expect(percent({ bytes_done: 999, bytes_total: 1000 })).toBe(99);
  });
  it("mixes the recommendations without repeating", () => {
    const row = (...ids: number[]) => ({ items: ids.map((id) => ({ id, media_type: "movie", title: "" })) }) as unknown as Recommendation;
    expect(forYou([row(1, 2, 3), row(2, 4)]).map((i) => i.id)).toEqual([1, 2, 4, 3]);
    expect(forYou([])).toEqual([]);
  });
});

describe("home blocks", () => {
  it("drops what it doesn't know and adds what was not there", () => {
    const { blocks, list } = homeOf({ blocks: [{ id: "recent", on: false }, { id: "x", on: true }, null, { id: "recent", on: true }], list: { account: "1" } });
    expect(blocks[0]).toEqual({ id: "recent", on: false });
    expect(blocks).toHaveLength(DEFAULT_HOME.blocks.length);
    expect(list).toBeNull();
    expect(homeOf(undefined)).toEqual(DEFAULT_HOME);
  });
  it("moves within the summary or within the rows", () => {
    const ids = (blocks: typeof DEFAULT_HOME.blocks) => blocks.map((block) => block.id);
    expect(moveBlock(DEFAULT_HOME.blocks, HOME_ROWS, "followed", -1)).toBe(DEFAULT_HOME.blocks);
    expect(ids(moveBlock(DEFAULT_HOME.blocks, HOME_ROWS, "followed", 1)).slice(3, 5)).toEqual(["recent", "followed"]);
    // Without the requests card in sight, «since» and «downloads» still swap.
    expect(ids(moveBlock(DEFAULT_HOME.blocks, HOME_CARDS.filter((id) => id !== "downloads"), "since", 1)).slice(0, 3)).toEqual(["requests", "downloads", "since"]);
  });
});
