import type { DownloadItem } from "../../hooks/useDownloads";
import type { MediaBadge } from "../mediaServers/presence";

/**
 * What the user has of one FTP file locally:
 * - `active`: queued or downloading right now.
 * - `complete`: a copy with the FTP file's size is in the download folder.
 * - `broken`: a copy is there but its size is wrong (cut short or corrupt).
 * - `none`: nothing usable, so a plain download is offered.
 */
export type LocalCopy = "active" | "complete" | "broken" | "none";

/** Options for starting a download from the library. */
export interface DownloadOptions {
  /** Download again even though a complete copy is on disk. */
  replace?: boolean;
}

/**
 * The download history wins over the badge check: it is refreshed every
 * second, and the backend turns a finished download whose file vanished or
 * changed size into a failed one. The badge (a `stat` of the computed local
 * path) covers files with no history, and can be stale right after a
 * download finishes.
 */
export function localCopyOf(
  download: Pick<DownloadItem, "status"> | undefined,
  badge: Pick<MediaBadge, "downloaded" | "sizeMismatch"> | undefined,
  pending = false,
): LocalCopy {
  if (pending || download?.status === "queued" || download?.status === "downloading") {
    return "active";
  }
  if (download?.status === "done") return "complete";
  if (badge?.sizeMismatch) return "broken";
  if (badge?.downloaded) return "complete";
  return "none";
}

/** Whether a bulk "download season/all" should include this file. */
export function needsDownload(copy: LocalCopy): boolean {
  return copy === "none" || copy === "broken";
}
