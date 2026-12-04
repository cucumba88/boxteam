import type { MediaItem } from "../hooks/useIndexing";

/**
 * Ranking of file versions of the same title, best first. Used to pick the
 * version a grouped movie card shows (its quality badge and the "Actual" row
 * of the detail page) and to order «Versiones disponibles».
 *
 * Order of the criteria: resolution, then HDR / Dolby Vision, then source
 * (Remux > BluRay > WEB-DL > WEB-DL Micro > WEBRip…), then bit depth, then
 * file size. Each step only breaks ties of the previous one, so a 4K SDR
 * file still beats a 1080p Dolby Vision one.
 */

function resolutionScore(res: string | null | undefined): number {
  const r = (res ?? "").toUpperCase();
  if (r.includes("4320") || r === "8K") return 6;
  if (r.includes("2160") || r === "4K" || r === "UHD") return 5;
  if (r.includes("1440")) return 4;
  if (r.includes("1080")) return 3;
  if (r.includes("720")) return 2;
  if (r.includes("576") || r.includes("480") || r === "SD") return 1;
  return 0;
}

/** Stored labels: "DV+HDR10+", "DV+HDR10", "DV", "HDR10+", "HDR10", "HLG",
 *  "HDR", "SDR" (and the pre-v0.16 "HDR10+DV" spelling). */
function hdrScore(hdr: string | null | undefined): number {
  const h = (hdr ?? "").toUpperCase().replace(/\s+/g, "");
  if (!h || h === "SDR") return 0;
  const dv = h.includes("DV") || h.includes("DOLBYVISION");
  // "DV+HDR10+" → "HDR10+", old "HDR10+DV" → "HDR10" (it was DV over HDR10).
  const base = h
    .replace(/\+?(DOLBYVISION|DV)$/, "")
    .replace(/^(DOLBYVISION|DV)\+?/, "");
  let baseScore = 0;
  if (base.includes("HDR10+") || base.includes("HDR10PLUS")) baseScore = 4;
  else if (base.includes("HDR10")) baseScore = 3;
  else if (base.includes("HLG")) baseScore = 2;
  else if (base.includes("HDR")) baseScore = 1;
  // Dolby Vision outranks any plain HDR layer; with DV the base layer still
  // breaks the tie (DV+HDR10+ > DV+HDR10 > DV).
  return (dv ? 10 : 0) + baseScore;
}

function sourceScore(source: string | null | undefined): number {
  const s = (source ?? "").toUpperCase().replace(/[\s.]/g, "");
  if (!s) return 0;
  if (s.includes("REMUX") || s === "BDMV") return 9;
  if (s === "BLURAY") return 8;
  if (s.includes("BDRIP") || s.includes("BRRIP")) return 7;
  if (s.includes("WEB-DLMICRO") || s.includes("WEBDLMICRO")) return 5;
  if (s.includes("WEB-DL") || s.includes("WEBDL")) return 6;
  if (s.includes("WEBRIP")) return 4;
  if (s.includes("HDTV")) return 3;
  if (s.includes("DVD") || s.includes("PDTV") || s.includes("DSR")) return 2;
  if (s.includes("SCREENER") || s.includes("CAM")) return 1;
  return 0;
}

/** Negative when `a` is the better version, positive when `b` is. */
export function compareVersionQuality(a: MediaItem, b: MediaItem): number {
  return (
    resolutionScore(b.resolution) - resolutionScore(a.resolution) ||
    hdrScore(b.hdr) - hdrScore(a.hdr) ||
    sourceScore(b.release_type) - sourceScore(a.release_type) ||
    (b.bit_depth ?? 8) - (a.bit_depth ?? 8) ||
    (b.size_bytes ?? 0) - (a.size_bytes ?? 0)
  );
}

/** Best-first copy of `versions`. */
export function sortVersionsByQuality(versions: MediaItem[]): MediaItem[] {
  return [...versions].sort(compareVersionQuality);
}
