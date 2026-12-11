import type { Peticion } from "../peticiones/types";
import type { WatchlistItem } from "../watchlist/types";
import type { DiscoverItem, DiscoverMediaType, DiscoverStatus } from "./types";

/** TMDB ids are only unique per type: a film and a show can share one. */
export function mediaKey(type: DiscoverMediaType, id: number): string {
  return `${type}:${id}`;
}

function asType(raw: string | null | undefined): DiscoverMediaType {
  return raw === "tv" ? "tv" : "movie";
}

interface LibraryRef {
  tmdb_id?: number | null;
  tmdb_type?: string | null;
}

/** Keys of every matched title in the library (films and shows). */
export function libraryKeys(items: LibraryRef[]): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.tmdb_id != null && item.tmdb_id > 0) keys.add(mediaKey(asType(item.tmdb_type), item.tmdb_id));
  }
  return keys;
}

export interface DiscoverIndex {
  library: Set<string>;
  requests: Map<string, Peticion[]>;
  watchlist: Map<string, WatchlistItem>;
}

export function buildIndex(
  library: Set<string>,
  requests: Peticion[],
  watchlist: WatchlistItem[],
): DiscoverIndex {
  const byKey = new Map<string, Peticion[]>();
  for (const r of requests) {
    const key = mediaKey(r.media_type, r.tmdb_id);
    const list = byKey.get(key);
    if (list) list.push(r);
    else byKey.set(key, [r]);
  }
  const followed = new Map<string, WatchlistItem>();
  for (const w of watchlist) followed.set(mediaKey(w.tmdb_type, w.tmdb_id), w);
  return { library, requests: byKey, watchlist: followed };
}

export function statusOf(item: DiscoverItem, index: DiscoverIndex): DiscoverStatus {
  const key = mediaKey(item.media_type, item.id);
  const requests = index.requests.get(key) ?? [];
  const followed = index.watchlist.get(key);
  return {
    inLibrary: index.library.has(key),
    requested: requests.some((r) => r.status === "pending" || r.status === "accepted"),
    uploaded: requests.some((r) => r.status === "uploaded"),
    following: Boolean(followed),
    watchlistId: followed?.id ?? null,
  };
}

/** "2026" from "2026-03-14"; null when TMDB has no date. */
export function yearOf(date: string | null | undefined): number | null {
  const y = Number(date?.slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : null;
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"];

/** "14 mar 2026" for upcoming releases. */
export function shortDate(date: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : null;
}
