import type { DownloadItem } from "../../hooks/useDownloads";
import type { MediaItem } from "../../hooks/useIndexing";
import { mediaKey } from "../discover/discoverState";
import type { DiscoverItem, Recommendation } from "../discover/types";
import { deduplicateByTitle, getAddedTimestamp } from "../library/titles";
import { isOpen, type Peticion } from "../peticiones/types";

const DAY = 86_400_000;
/** Posters in a row. */
const ROW = 20;
/** How far back «Nuevo en lo que sigues» goes. */
const FOLLOWED_DAYS = 30;
/** How long a fulfilled request stays in the summary. */
const DONE_DAYS = 14;

/** Midnight before last: «desde ayer» takes in the whole of yesterday. */
export function sinceYesterday(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
}

const keyOf = (item: MediaItem) => (item.tmdb_id ? mediaKey(item.tmdb_type === "tv" ? "tv" : "movie", item.tmdb_id) : null);

export interface HomeTitles {
  /** Newest first, one per title, like «Biblioteca». */
  recent: MediaItem[];
  followed: MediaItem[];
  /** Titles with something new since yesterday. */
  newTitles: number;
  newFollowed: number;
}

export function homeTitles(items: MediaItem[], followedKeys: Set<string>, defaultAccount: number, now: Date): HomeTitles {
  const isFollowed = (item: MediaItem) => {
    const key = keyOf(item);
    return key !== null && followedKeys.has(key);
  };
  const titles = (list: MediaItem[]) => deduplicateByTitle(list, defaultAccount);
  const newest = (list: MediaItem[]) => titles(list).sort((a, b) => getAddedTimestamp(b) - getAddedTimestamp(a)).slice(0, ROW);
  const since = sinceYesterday(now);
  const fresh = titles(items.filter((item) => getAddedTimestamp(item) >= since));
  const monthAgo = now.getTime() - FOLLOWED_DAYS * DAY;
  return {
    recent: newest(items),
    followed: newest(items.filter((item) => isFollowed(item) && getAddedTimestamp(item) >= monthAgo)),
    newTitles: fresh.length,
    newFollowed: fresh.filter(isFollowed).length,
  };
}

/** Downloading first, then paused and waiting. */
export function activeDownloads(downloads: DownloadItem[]): DownloadItem[] {
  const order = ["downloading", "paused", "queued"];
  return downloads
    .filter((d) => order.includes(d.status))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
}

export function percent({ bytes_done, bytes_total }: Pick<DownloadItem, "bytes_done" | "bytes_total">): number {
  return bytes_total > 0 ? Math.min(100, Math.floor((bytes_done / bytes_total) * 100)) : 0;
}

/** What this person asked for or voted: the ones that just arrived, then the
 *  ones still waiting, newest first. */
export function myRequests(requests: Peticion[], now: Date): Peticion[] {
  const recently = now.getTime() / 1000 - (DONE_DAYS * DAY) / 1000;
  const mine = requests.filter((r) => r.voted_by_me);
  const done = mine
    .filter((r) => r.status === "uploaded" && (r.uploaded_at ?? r.updated_at) >= recently)
    .sort((a, b) => (b.uploaded_at ?? b.updated_at) - (a.uploaded_at ?? a.updated_at));
  const waiting = mine.filter((r) => isOpen(r.status)).sort((a, b) => b.created_at - a.created_at);
  return [...done, ...waiting];
}

export function readySince(requests: Peticion[], since: number): number {
  return requests.filter((r) => r.voted_by_me && r.status === "uploaded" && (r.uploaded_at ?? r.updated_at) * 1000 >= since).length;
}

/** «Para ti»: one row out of the «Porque descargaste X» ones, taking turns. */
export function forYou(rows: Recommendation[]): DiscoverItem[] {
  const seen = new Map<string, DiscoverItem>();
  const longest = Math.max(0, ...rows.map((row) => row.items.length));
  for (let i = 0; i < longest && seen.size < ROW; i += 1) {
    for (const row of rows) {
      const item = row.items[i];
      if (item && seen.size < ROW) seen.set(mediaKey(item.media_type, item.id), item);
    }
  }
  return [...seen.values()];
}
