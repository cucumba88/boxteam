import type { Peticion } from "../peticiones/types";
import type { WatchlistItem } from "../watchlist/types";
import { discoverWithoutExcluded } from "../../utils/exclusions";
import type { Tastes, UserPrefs } from "../../utils/userPrefs";
import type { DiscoverItem, DiscoverKind, DiscoverMediaType, DiscoverStatus } from "./types";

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

function parseDay(date: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Whole days from `today` to `date` (negative = past); null without a date. */
export function daysFrom(date: string | null | undefined, today: string): number | null {
  const a = parseDay(today);
  const b = parseDay(date);
  return a == null || b == null ? null : Math.round((b - a) / 86_400_000);
}

/** "Hoy", "Ayer", "Hace 9 días", "Mañana", "Dentro de 4 días"; past a
 *  month away the date itself ("13 ene 2027"). */
export function relativeDay(date: string | null | undefined, today: string, es: boolean): string | null {
  const d = daysFrom(date, today);
  if (d == null) return null;
  if (d === 0) return es ? "Hoy" : "Today";
  if (d === -1) return es ? "Ayer" : "Yesterday";
  if (d === 1) return es ? "Mañana" : "Tomorrow";
  if (Math.abs(d) > 30) return shortDate(date);
  return d < 0 ? (es ? `Hace ${-d} días` : `${-d} days ago`) : es ? `Dentro de ${d} días` : `In ${d} days`;
}

/** Badge on a series poster: "T2 · E5", "Temporada 3", "Serie nueva". */
export function episodeLabel(item: DiscoverItem, es: boolean): string | null {
  if (item.media_type !== "tv" || item.season == null) return null;
  if (item.new_series) return es ? "Serie nueva" : "New series";
  if (item.episode === 1) return es ? `Temporada ${item.season}` : `Season ${item.season}`;
  return item.episode != null ? `${es ? "T" : "S"}${item.season} · E${item.episode}` : null;
}

/** The line under a poster: when it came out / comes out, or the year. */
export function cardDate(item: DiscoverItem, kind: DiscoverKind, today: string, es: boolean): string | null {
  if (kind === "recent" || kind === "upcoming") return relativeDay(item.event_date ?? item.release_date, today, es);
  const y = yearOf(item.release_date);
  return y ? String(y) : null;
}

/** "Estreno hace 9 días" / "Nuevo episodio hace 3 días" / "Estreno dentro de 4 días". */
export function releaseChip(item: DiscoverItem, today: string, es: boolean): string | null {
  const date = item.event_date ?? item.release_date;
  const d = daysFrom(date, today);
  if (d == null || Math.abs(d) > 60) return null;
  const when = relativeDay(date, today, es)?.toLowerCase();
  const episode = item.media_type === "tv" && item.season != null && !(item.season === 1 && item.episode === 1);
  const what = episode ? (es ? "Nuevo episodio" : "New episode") : es ? "Estreno" : "Release";
  return `${what} ${when}`;
}

/** Local `YYYY-MM-DD`. */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A row as this person wants it: without what they left out or, if they say
 *  so, already have, and their tastes first. */
export function personalRow(items: DiscoverItem[], prefs: Pick<UserPrefs, "excluded" | "hideOwned" | "tastes">, library: Set<string>): DiscoverItem[] {
  const wanted = discoverWithoutExcluded(items, prefs.excluded);
  return tastesFirst(prefs.hideOwned ? wanted.filter((item) => !library.has(mediaKey(item.media_type, item.id))) : wanted, prefs.tastes);
}

/** Titles of their favourite genres and platforms first; the ones that match
 *  both, before. The order is otherwise the row's own. */
export function tastesFirst(items: DiscoverItem[], { genres, platforms }: Tastes): DiscoverItem[] {
  if (genres.length === 0 && platforms.length === 0) return items;
  const score = (item: DiscoverItem) =>
    Number(genres.some((id) => item.genres?.includes(id))) + Number(platforms.some((id) => item.providers?.includes(id)));
  return items
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}
