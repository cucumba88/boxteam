import type { MediaItem } from "../../hooks/useIndexing";
import { titleKey } from "./titleKey";
import type { Person } from "./types";

/** Shorter searches would match half the world. */
export const MIN_PEOPLE_QUERY = 3;

type Searched = Pick<MediaItem, "tmdb_id" | "tmdb_type" | "media_type">;

export interface SearchMatch<T> {
  /** What matches by its own text, and then what matches by its people. */
  items: T[];
  /** How many of the first kind. */
  byText: number;
}

/** The library search. Someone counts by a whole name ("heat" is not Heather);
 *  by how it starts only when nothing else matches, so that what is being
 *  typed shows something. */
export function searchByPeople<T extends Searched>(
  items: T[],
  matchesText: (item: T) => boolean,
  people: Person[] | null,
): SearchMatch<T> {
  const byText: T[] = [];
  const rest: T[] = [];
  for (const item of items) (matchesText(item) ? byText : rest).push(item);
  if (!people?.length) return { items: byText, byText: byText.length };
  const whole = people.filter((p) => p.whole);
  const chosen = whole.length > 0 || byText.length > 0 ? whole : people;
  const titles = new Set(chosen.flatMap((p) => p.titles));
  // A title is in one half or the other, never split between both.
  const already = new Set(byText.map(titleKey));
  const byPeople = titles.size === 0 ? [] : rest.filter((item) => {
    const key = titleKey(item);
    return key != null && titles.has(key) && !already.has(key);
  });
  return { items: [...byText, ...byPeople], byText: byText.length };
}
