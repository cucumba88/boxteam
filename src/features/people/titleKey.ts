import type { MediaItem } from "../../hooks/useIndexing";
import { isTvType } from "../../utils/mediaKind";
import type { Person } from "./types";

type TitleFields = Pick<MediaItem, "tmdb_id" | "tmdb_type" | "media_type">;

/** Whether TMDB files a library title under films or series. */
export function titleKind(item: TitleFields): "movie" | "tv" {
  if (item.tmdb_type === "tv" || item.tmdb_type === "movie") return item.tmdb_type;
  return isTvType(item.media_type) ? "tv" : "movie";
}

/** "movie:603". The same rule as TITLE_KEY_SQL in people.rs. */
export function titleKey(item: TitleFields): string | null {
  return item.tmdb_id == null ? null : `${titleKind(item)}:${item.tmdb_id}`;
}

export interface PersonCount {
  person: Person;
  count: number;
}

/** People with something among `items`, those with the most titles first. */
export function countAmong(people: Person[], items: TitleFields[]): PersonCount[] {
  const here = new Set(items.map(titleKey));
  return people
    .map((person) => ({ person, count: person.titles.filter((key) => here.has(key)).length }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
}
