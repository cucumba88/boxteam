import type { MediaItem } from "../../hooks/useIndexing";
import { isShowItem } from "../../utils/mediaKind";
import { compareVersions, titleGroupKey } from "../accounts/accountItems";

/** When it got to the FTP, in ms. */
export function getAddedTimestamp(item: MediaItem): number {
  const indexed = item.indexed_at ? Date.parse(item.indexed_at) : NaN;
  if (!Number.isNaN(indexed)) {
    // Guard against bad future timestamps in imported or external metadata.
    return Math.min(indexed, Date.now());
  }
  return item.id;
}

/**
 * One entry per title for the grouped views. Films keep their best version
 * (resolution, then HDR / Dolby Vision, source…) so the poster badge and the
 * detail page's "Actual" row show the best quality on hand, not whatever was
 * uploaded last; between equal ones, the default FTP account's. Shows keep
 * their newest episode.
 */
export function deduplicateByTitle(entries: MediaItem[], defaultAccount: number): MediaItem[] {
  // The winner's timestamp is cached next to it so a 60-episode show parses
  // each `indexed_at` once instead of twice per collision.
  const seen = new Map<string, { item: MediaItem; addedAt: number }>();
  for (const entry of entries) {
    const key = titleGroupKey(entry);
    const current = seen.get(key);
    const entryAddedAt = getAddedTimestamp(entry);
    if (!current) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
      continue;
    }
    if (!isShowItem(entry) && !isShowItem(current.item)) {
      const byQuality = compareVersions(entry, current.item, defaultAccount);
      if (byQuality < 0) {
        seen.set(key, { item: entry, addedAt: entryAddedAt });
        continue;
      }
      if (byQuality > 0) continue;
    }
    if (entryAddedAt > current.addedAt) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
      continue;
    }
    if (
      entryAddedAt === current.addedAt &&
      entry.tmdb_poster &&
      !current.item.tmdb_poster
    ) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
    }
  }
  return Array.from(seen.values(), (v) => v.item);
}
