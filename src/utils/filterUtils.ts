import { hdrFilterKeys } from "./techTags";
export interface Filters {
  search: string;
  releaseType: string;
  resolution: string;
  hdr: string;
  codec: string;
  genre: string;
  /** TMDB watch-provider id as string (e.g. "8" for Netflix). */
  platform: string;
  /** TMDB id of someone in the cast or the direction, as string. */
  person: string;
  sort: string;
}

export function normalizeResolution(raw?: string): string {
  const value = raw?.trim().toUpperCase() ?? "";
  if (!value) return "";
  if (value.includes("2160") || value.includes("4K")) return "2160P";
  if (value.includes("1080")) return "1080P";
  if (value.includes("720")) return "720P";
  if (value.includes("480")) return "480P";
  return value;
}

export function normalizeReleaseType(raw?: string): string {
  const value = raw?.trim().toUpperCase() ?? "";
  if (!value) return "";
  if (value.includes("BDREMUX")) return "BDREMUX";
  if (value.includes("BDRIP")) return "BDRIP";
  if (value.includes("BLURAY") || value.includes("BLU-RAY")) return "BLURAY";
  if (value.includes("WEB-DL") || value === "WEBDL" || value.includes("WEB DL"))
    return "WEB-DL";
  if (
    value.includes("WEBRIP") ||
    value.includes("WEB-RIP") ||
    value.includes("WEB RIP")
  )
    return "WEBRIP";
  if (value.includes("HDTV")) return "HDTV";
  if (value.includes("DVDRIP")) return "DVDRIP";
  if (value.includes("CAM")) return "CAM";
  return value;
}

/** Primary HDR bucket of an item (Dolby Vision first). Filtering and counts
 *  use `hdrFilterKeys` / `matchesHdrFilter` from ./techTags instead, because
 *  one item can belong to several buckets ("DV+HDR10"). */
export function normalizeHdr(raw?: string): string {
  return hdrFilterKeys(raw)[0] ?? "";
}

export function normalizeCodec(raw?: string): string {
  const value = raw?.trim().toUpperCase() ?? "";
  if (!value) return "";
  if (
    value === "X265" ||
    value === "H265" ||
    value === "H.265" ||
    value === "HEVC"
  )
    return "HEVC";
  if (
    value === "X264" ||
    value === "H264" ||
    value === "H.264" ||
    value === "AVC"
  )
    return "AVC";
  if (value === "AV1") return "AV1";
  if (value === "VP9") return "VP9";
  return value;
}
