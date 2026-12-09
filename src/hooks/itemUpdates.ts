import type { MediaItem } from "./useIndexing";

/**
 * The indexer streams each new file as it goes (`index:progress`). Its
 * `languages` used to arrive as an array (`["es", "en"]`) while rows read
 * from the database carry the same value as a comma-joined string — the
 * shape every component expects (`item.languages?.split(",")`). A streamed
 * array made the library grid throw on the first new card, which unmounted
 * the whole app: a black window after the setup wizard until a restart
 * reloaded the rows from the database. The backend now sends the string;
 * this keeps an older or partial payload from doing it again.
 */
export function normalizeStreamedItem<T extends { languages?: unknown }>(
  item: T,
): T {
  const languages: unknown = item.languages;
  if (languages == null || typeof languages === "string") return item;
  if (Array.isArray(languages)) {
    const joined = languages
      .filter((l): l is string => typeof l === "string" && l.trim() !== "")
      .join(",");
    return { ...item, languages: joined === "" ? undefined : joined };
  }
  return { ...item, languages: undefined };
}

/**
 * Apply buffered additions and patches to the item list.
 *
 * `index` maps item id → position in the list and is updated in place for
 * appended items. The result depends only on `prev` and the inputs, so it is
 * safe for React to call it more than once with the same `prev` (it does
 * when it retries a render after an error, and in StrictMode): an entry left
 * in `index` by an earlier call that never committed is checked against the
 * list before it is trusted. Trusting it blindly dropped the new items on a
 * retry and turned their later TMDB patches into items with no file name or
 * path.
 */
export function applyItemUpdates(
  prev: MediaItem[],
  index: Map<number, number>,
  additions: readonly MediaItem[],
  patches: ReadonlyMap<number, Partial<MediaItem>>,
): MediaItem[] {
  let next: MediaItem[] | null = null;
  const at = (id: number): number | null => {
    const position = index.get(id);
    if (position == null) return null;
    return (next ?? prev)[position]?.id === id ? position : null;
  };
  for (const item of additions) {
    if (at(item.id) != null) continue;
    if (!next) next = prev.slice();
    index.set(item.id, next.length);
    next.push(item);
  }
  for (const [id, patch] of patches) {
    const position = at(id);
    if (position == null) continue;
    if (!next) next = prev.slice();
    next[position] = { ...next[position], ...patch };
  }
  return next ?? prev;
}
