import { useCallback, useRef, useState } from "react";
import type { MediaItem } from "../../hooks/useIndexing";
import { call } from "../../lib/transport";
import type { DuplicateChoice, DuplicateDownloadRequest } from "./DuplicateDownloadDialog";
import {
  fromBadgeResult,
  partitionByPresence,
  toBadgeQuery,
  type MediaBadge,
  type MediaBadgeResult,
} from "./presence";

interface Options {
  badgeMap: Record<number, MediaBadge | undefined>;
  onBadges: (badges: Record<number, MediaBadge>) => void;
}

/** A badge counts as known once the server check has run for it. */
function hasPresence(badge: MediaBadge | undefined): boolean {
  return badge?.plexInLibrary !== undefined || badge?.embyInLibrary !== undefined;
}

/**
 * Asks before downloading anything that is already on the user's Plex or
 * Emby. Items whose presence isn't known yet (never scrolled into view, or
 * opened straight from a link) are checked first; if that check fails the
 * download goes ahead, since an unreachable server must not block it.
 */
export function useDuplicateDownloadGuard({ badgeMap, onBadges }: Options) {
  const [request, setRequest] = useState<DuplicateDownloadRequest | null>(null);
  const resolverRef = useRef<((choice: DuplicateChoice) => void) | null>(null);
  const badgeMapRef = useRef(badgeMap);
  badgeMapRef.current = badgeMap;

  const lookup = useCallback(
    async (items: MediaItem[]): Promise<Record<number, MediaBadge | undefined>> => {
      const known: Record<number, MediaBadge | undefined> = { ...badgeMapRef.current };
      const unknown = items.filter((item) => !hasPresence(known[item.id]));
      if (unknown.length === 0) return known;
      try {
        const results = await call<MediaBadgeResult[]>("check_media_badges", {
          items: unknown.map(toBadgeQuery),
        });
        const fresh: Record<number, MediaBadge> = {};
        for (const result of results) fresh[result.id] = fromBadgeResult(result);
        onBadges(fresh);
        return { ...known, ...fresh };
      } catch {
        return known;
      }
    },
    [onBadges],
  );

  const ask = useCallback((next: DuplicateDownloadRequest) => {
    return new Promise<DuplicateChoice>((resolve) => {
      resolverRef.current = resolve;
      setRequest(next);
    });
  }, []);

  const choose = useCallback((choice: DuplicateChoice) => {
    resolverRef.current?.(choice);
    resolverRef.current = null;
    setRequest(null);
  }, []);

  /**
   * Returns what should actually be downloaded: everything, only what's
   * missing from the media server, or nothing when the user cancels.
   */
  const confirmDownload = useCallback(
    async (items: MediaItem[]): Promise<MediaItem[]> => {
      if (items.length === 0) return items;
      const badges = await lookup(items);
      const { present, missing, servers } = partitionByPresence(items, badges);
      if (present.length === 0) return items;
      const choice = await ask({ items, present, servers });
      if (choice === "all") return items;
      if (choice === "missing") return missing;
      return [];
    },
    [ask, lookup],
  );

  return { confirmDownload, dialogRequest: request, chooseDuplicate: choose };
}
