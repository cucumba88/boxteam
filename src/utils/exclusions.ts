import type { DiscoverItem } from "../features/discover/types";
import type { Excluded, LibraryKind } from "./userPrefs";

/** TMDB joins some genres on series: Action & Adventure, Sci-Fi & Fantasy.
 *  Such a series goes only when both halves are excluded, or leaving out
 *  Fantasy would take every science fiction series with it. */
const JOINT: Record<number, [number, number]> = { 10759: [28, 12], 10765: [878, 14] };
/** Series genres that films have under another id. */
const SAME: Record<number, number> = { 10768: 10752, 10762: 10751 };

function hasGenre(genres: number[], isTv: boolean, excluded: Set<number>): boolean {
  const joints = Object.entries(JOINT);
  return genres.some((id) => {
    const joint = JOINT[id];
    if (joint) return joint.every((half) => excluded.has(half));
    if (!excluded.has(SAME[id] ?? id)) return false;
    // Descubrir sends them already split.
    const pair = isTv && joints.find(([, halves]) => halves.includes(id) && halves.every((half) => genres.includes(half)));
    return !pair || pair[1].every((half) => excluded.has(half));
  });
}

interface LibraryTitle {
  media_type?: string | null;
  tmdb_genres?: number[] | string | null;
}

function genresOf(raw: LibraryTitle["tmdb_genres"]): number[] {
  if (typeof raw !== "string") return raw ?? [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** The library without what this person left out. */
export function withoutExcluded<T extends LibraryTitle>(items: T[], { genres, kinds }: Excluded): T[] {
  if (genres.length === 0 && kinds.length === 0) return items;
  const out = new Set(genres);
  return items.filter(
    (item) =>
      !kinds.includes(item.media_type as LibraryKind) &&
      (out.size === 0 || !hasGenre(genresOf(item.tmdb_genres), item.media_type === "tv" || item.media_type === "classic_tv", out)),
  );
}

/** The same for a Descubrir row. TMDB has no «classics»: those stay. */
export function discoverWithoutExcluded(items: DiscoverItem[], { genres, kinds }: Excluded): DiscoverItem[] {
  if (genres.length === 0 && kinds.length === 0) return items;
  const out = new Set(genres);
  return items.filter((item) => {
    const documentary = item.genres?.includes(99);
    if (kinds.includes(documentary ? "documentary" : item.media_type)) return false;
    return out.size === 0 || !hasGenre(item.genres ?? [], item.media_type === "tv", out);
  });
}
