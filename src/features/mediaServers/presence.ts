import type { MediaItem } from "../../hooks/useIndexing";

/** What `check_media_badges` tells us about one item. */
export interface MediaBadge {
  downloaded?: boolean;
  /** A local copy exists but its size differs from the FTP file's. */
  sizeMismatch?: boolean;
  inEmby?: boolean;
  plexInLibrary?: boolean;
  embyInLibrary?: boolean;
  cache?: string;
  debug?: string;
}

/** Wire shape of one `check_media_badges` result. */
export interface MediaBadgeResult {
  id: number;
  downloaded: boolean;
  size_mismatch?: boolean;
  in_emby: boolean;
  plex_in_library?: boolean;
  emby_in_library?: boolean;
  cache?: string;
  debug?: string;
}

export type MediaServerName = "Plex" | "Emby";

export function toBadgeQuery(item: MediaItem) {
  return {
    id: item.id,
    ftpPath: item.ftp_path,
    filename: item.filename,
    title: item.tmdb_title ?? item.title ?? null,
    titleEn: item.tmdb_title_en ?? null,
    year: item.year ?? null,
    imdbId: item.imdb_id ?? null,
    tmdbId: item.tmdb_id ?? null,
    mediaType: item.media_type ?? item.tmdb_type ?? null,
    sizeBytes: item.size_bytes ?? null,
  };
}

export function fromBadgeResult(result: MediaBadgeResult): MediaBadge {
  return {
    downloaded: result.downloaded,
    sizeMismatch: result.size_mismatch === true,
    inEmby: result.in_emby,
    plexInLibrary: result.plex_in_library,
    embyInLibrary: result.emby_in_library,
    cache: result.cache,
    debug: result.debug,
  };
}

/** Media servers that already hold this item, in display order. */
export function serversHolding(badge: MediaBadge | undefined): MediaServerName[] {
  if (!badge) return [];
  const servers: MediaServerName[] = [];
  if (badge.plexInLibrary) servers.push("Plex");
  if (badge.embyInLibrary) servers.push("Emby");
  return servers;
}

/** "Plex", "Emby", "Plex y Emby" / "Plex and Emby". */
export function joinServers(servers: MediaServerName[], language: "es" | "en"): string {
  if (servers.length <= 1) return servers[0] ?? "";
  const glue = language === "es" ? " y " : " and ";
  return `${servers.slice(0, -1).join(", ")}${glue}${servers[servers.length - 1]}`;
}

/**
 * Splits a batch into items already on a media server and items that are
 * not, and lists every server involved.
 */
export function partitionByPresence(
  items: MediaItem[],
  badges: Record<number, MediaBadge | undefined>,
): { present: MediaItem[]; missing: MediaItem[]; servers: MediaServerName[] } {
  const present: MediaItem[] = [];
  const missing: MediaItem[] = [];
  const servers = new Set<MediaServerName>();
  for (const item of items) {
    const holding = serversHolding(badges[item.id]);
    if (holding.length > 0) {
      present.push(item);
      holding.forEach((server) => servers.add(server));
    } else {
      missing.push(item);
    }
  }
  const order: MediaServerName[] = ["Plex", "Emby"];
  return { present, missing, servers: order.filter((s) => servers.has(s)) };
}
