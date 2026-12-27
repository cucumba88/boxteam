import type { Peticion } from "../peticiones/types";

/** Who is behind the request, as `queue_upload` takes it. */
export interface PeticionMark {
  /** null = marked by hand without saying which request. */
  askedBy: string | null;
  /** How many voted for it besides who asked. */
  others: number;
}

export interface EpisodeRef {
  season: number;
  episode: number;
}

/** What a row of the upload form is about to send. */
export interface UploadTarget {
  mediaType: "movie" | "tv";
  tmdbId: number | null;
  season: number | null;
  uhd: boolean;
}

/** Why a detected request is not marked by itself. */
export type PeticionHold =
  | { kind: "quality" }
  | { kind: "missing"; count: number }
  /** An episode whose season couldn't be checked. */
  | { kind: "unknown" };

/** The open request for this title (and season), if there is one. */
export function findPeticion(
  requests: Peticion[],
  target: UploadTarget,
): Peticion | null {
  if (target.tmdbId === null) return null;
  return (
    requests.find(
      (r) =>
        r.media_type === target.mediaType &&
        r.tmdb_id === target.tmdbId &&
        (r.media_type === "movie" || r.season === target.season),
    ) ?? null
  );
}

/** Someone asked for it in 4K: a 1080p copy leaves the request open. */
export function wantsUhd(r: Peticion): boolean {
  return (r.votes_uhd ?? 0) > 0;
}

export function isUhd(resolution: string | null | undefined): boolean {
  return /2160|4k|uhd/i.test(resolution ?? "");
}

/** null = this upload completes the request, so it is marked by itself.
 *  `missing`: aired episodes the library lacks (null = couldn't tell).
 *  `episodes`: the ones that go up now. */
export function holdReason(
  request: Peticion,
  upload: { uhd: boolean; wholeSeason: boolean; episodes: number[] },
  missing: number[] | null,
): PeticionHold | null {
  if (wantsUhd(request) && !upload.uhd) return { kind: "quality" };
  if (request.media_type === "movie") return null;
  if (missing === null) return upload.wholeSeason ? null : { kind: "unknown" };
  const left = missing.filter((e) => !upload.episodes.includes(e));
  return left.length > 0 ? { kind: "missing", count: left.length } : null;
}

/** Season and episodes in a file name ("S02E07", "S01E01-E03"). */
export function episodesInName(name: string): EpisodeRef[] {
  const m = /S(\d{1,3})E(\d{1,3})(?:-?E(\d{1,3})|-(\d{1,3})(?!\d))?/i.exec(name);
  if (!m) return [];
  const season = Number(m[1]);
  const first = Number(m[2]);
  const end = Number(m[3] ?? m[4] ?? first);
  const last = end > first && end - first < 100 ? end : first;
  return Array.from({ length: last - first + 1 }, (_, i) => ({
    season,
    episode: first + i,
  }));
}

export function markOf(r: Peticion | null): PeticionMark {
  return r
    ? { askedBy: r.created_by || null, others: Math.max(0, r.votes - 1) }
    : { askedBy: null, others: 0 };
}

/** "la pidió ana y la votaron 3 más" */
export function whoAsked(r: Peticion): string {
  const { askedBy, others } = markOf(r);
  const votes =
    others === 0 ? "" : others === 1 ? " y la votó 1 más" : ` y la votaron ${others} más`;
  return `la pidió ${askedBy ?? "alguien"}${votes}`;
}

/** "Fargo (2014) · Temporada 2 · ana" */
export function peticionLabel(r: Peticion): string {
  return [
    r.year ? `${r.title} (${r.year})` : r.title,
    r.season !== null ? `Temporada ${r.season}` : "",
    r.created_by,
  ]
    .filter(Boolean)
    .join(" · ");
}
