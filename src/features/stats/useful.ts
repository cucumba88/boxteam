// What Estadísticas offers to do: what is missing, how long requests take
// and what can be voted. All of it from what this computer already has.

import { mediaKey } from "../discover/discoverState";
import { isOpen, requestKey, type Peticion } from "../peticiones/types";
import { formatWait, monthName, periodName, type Downloaded, type Period, type TopTitle, type UploadedTitle } from "./types";

const DAY = 86_400;
/** Older uploads may have been downloaded before BoxTeam kept count. */
const READY_DAYS = 60;
/** With fewer, "8 de cada 10" says nothing. */
export const MIN_WAITS = 5;

/** When each title was last downloaded, by key. */
export function lastDownloads(downloads: Downloaded[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const d of downloads) last.set(d.key, Math.max(last.get(d.key) ?? 0, d.last));
  return last;
}

/** The group's most downloaded that are on the FTP and this person has not
 *  downloaded, nor said they have. */
export function missing(top: TopTitle[], library: Set<string>, downloaded: Map<string, number>, have: Set<string>): TopTitle[] {
  return top.filter((t) => {
    const key = mediaKey(t.media_type, t.tmdb_id);
    return library.has(key) && !downloaded.has(key) && !have.has(key);
  });
}

/** Asked for or voted by this person, on the FTP and not downloaded since;
 *  the latest first, each title once. */
export function readyToDownload(requests: Peticion[], library: Set<string>, downloaded: Map<string, number>, have: Set<string>, now: number): Peticion[] {
  const seen = new Set<string>();
  const at = (r: Peticion) => r.uploaded_at ?? r.updated_at;
  return requests
    .filter((r) => {
      const key = mediaKey(r.media_type, r.tmdb_id);
      if (!r.voted_by_me || r.status !== "uploaded" || at(r) < now - READY_DAYS * DAY) return false;
      if (!library.has(key) || have.has(key)) return false;
      const last = downloaded.get(key);
      // Of a series they may have had other seasons before this one came.
      return last === undefined || (r.media_type === "tv" && last < at(r));
    })
    .sort((a, b) => at(b) - at(a))
    .filter((r) => {
      const key = mediaKey(r.media_type, r.tmdb_id);
      return !seen.has(key) && !!seen.add(key);
    });
}

/** Open and without this person's vote, most voted first. */
export function toVote(requests: Peticion[]): Peticion[] {
  return requests
    .filter((r) => isOpen(r.status) && !r.voted_by_me)
    .sort((a, b) => b.votes - a.votes || a.created_at - b.created_at || requestKey(a).localeCompare(requestKey(b)));
}

/** What to upload first: most voted, then the longest wait. */
export function toUpload(requests: Peticion[]): Peticion[] {
  return requests
    .filter((r) => isOpen(r.status) && !r.waiting)
    .sort((a, b) => b.votes - a.votes || a.created_at - b.created_at || requestKey(a).localeCompare(requestKey(b)));
}

/** Uploads whose downloads can be told, and how many of them have any. */
export function downloadedUploads(uploaded: UploadedTitle[]): { known: UploadedTitle[]; some: number } {
  const known = uploaded.filter((u) => u.people != null);
  return { known, some: known.filter((u) => (u.people ?? 0) > 0).length };
}

export interface Waits {
  total: number;
  /** Seconds within which half, and 8 out of 10, were uploaded. */
  half: number;
  most: number;
  /** Same day, 1-2 days, up to a week, up to four weeks, longer. */
  buckets: [number, number, number, number, number];
}

const STEPS = [1, 3, 8, 29];

/** How long requests took to be uploaded; null with too few to say. */
export function waits(uploaded: Pick<UploadedTitle, "created_at" | "uploaded_at">[]): Waits | null {
  if (uploaded.length < MIN_WAITS) return null;
  const secs = uploaded.map((u) => Math.max(0, u.uploaded_at - u.created_at)).sort((a, b) => a - b);
  const within = (share: number) => secs[Math.ceil(secs.length * share) - 1];
  const buckets: Waits["buckets"] = [0, 0, 0, 0, 0];
  for (const s of secs) {
    const step = STEPS.findIndex((days) => s < days * DAY);
    buckets[step === -1 ? 4 : step] += 1;
  }
  return { total: secs.length, half: within(0.5), most: within(0.8), buckets };
}

/** "La mitad llega en 2 días o menos; 8 de cada 10, en 7 días o menos." */
export function waitsText(w: Waits, es: boolean): string {
  const time = (secs: number) => (secs < 3600 ? formatWait(secs, es) : `${formatWait(secs, es)}${es ? " o menos" : " or less"}`);
  return es ? `La mitad llega en ${time(w.half)}; 8 de cada 10, en ${time(w.most)}.` : `Half arrive in ${time(w.half)}; 8 out of 10, in ${time(w.most)}.`;
}

/** The month or year before: "2026-12" → "2026-11", "2026" → "2025". */
export function periodBefore(period: string): string {
  const year = Number(period.slice(0, 4));
  if (period.length === 4) return String(year - 1);
  const month = Number(period.slice(5));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/** Downloads are counted since 20 December 2026, so 2026 and its last month
 *  are not whole: comparing with them would mislead. */
const COUNTED_WHOLE_FROM = "2027";

/** "En todo noviembre, 810 GB": a whole month next to one still running, so
 *  no percentage. Nothing without figures from before. */
export function comparedWith(period: string, before: Period | undefined, value: (p: Period) => string, es: boolean): string | undefined {
  const at = periodBefore(period);
  if (at < COUNTED_WHOLE_FROM || !before?.enough || before.files === 0) return undefined;
  const name = period.length === 4 ? periodName(at, es) : monthName(Number(at.slice(5)) - 1, es, "long");
  return es ? `En todo ${name}, ${value(before)}` : `In all of ${name}, ${value(before)}`;
}

/** What took the most room in a period, series as one. */
export function biggest(period: string, downloads: Downloaded[], max = 3): { key: string; title: string; bytes: number }[] {
  const titles = new Map<string, { key: string; title: string; bytes: number }>();
  for (const d of downloads) {
    if (!d.month.startsWith(period)) continue;
    const had = titles.get(d.key);
    if (had) had.bytes += d.bytes;
    else titles.set(d.key, { key: d.key, title: d.title, bytes: d.bytes });
  }
  return [...titles.values()].sort((a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title)).slice(0, max);
}
