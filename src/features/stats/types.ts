import { GENRE_MAP } from "../../utils/genres";

/** One title downloaded in one month (see stats.rs). */
export interface Downloaded {
  /** "2026-12" */
  month: string;
  key: string;
  title: string;
  media_type: string;
  genres: number[];
  files: number;
  bytes: number;
}

export interface MyMonth {
  month: string;
  requested: number;
  votes: number;
  uploaded: number;
  /** Seconds from asking to having it, added up over `uploaded`. */
  waited: number;
}

export interface StatsTitle {
  id: number;
  media_type: string;
  season: number | null;
  title: string;
  year: number | null;
  poster_path: string | null;
  votes: number;
  created_at: number;
}

export interface GroupStats {
  months: { month: string; requested: number; uploaded: number }[];
  avg_wait: number | null;
  movies: number;
  tv: number;
  hd: number;
  uhd: number;
  most_voted: StatsTitle[];
  longest_waiting: StatsTitle[];
  /** Only who agreed to appear. */
  members: { username: string; requested: number; uploaded: number; votes: number }[];
}

export interface MemberStats {
  /** Whether I appear with my name; null until I answer. */
  named: boolean | null;
  mine: MyMonth[];
  group: GroupStats;
}

export const MONTHS = 12;

/** "2026-01" … "2026-12". */
export function monthsOf(year: number): string[] {
  return Array.from({ length: MONTHS }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
}

/** Years with something to show, newest first; always the current one. */
export function yearsWith(months: string[], current: number): number[] {
  const years = new Set(months.map((m) => Number(m.slice(0, 4))).filter(Number.isInteger));
  years.add(current);
  return [...years].sort((a, b) => b - a);
}

export interface MyYear {
  bytes: number;
  files: number;
  /** Different titles in the whole year; a series counts once. */
  movies: number;
  tv: number;
  other: number;
  /** By month, January first. */
  bytesByMonth: number[];
  moviesByMonth: number[];
  tvByMonth: number[];
  /** Genres by number of titles, most first. */
  genres: { id: number; titles: number }[];
  requested: number;
  uploaded: number;
  votes: number;
  /** Average seconds from asking to having it. */
  avgWait: number | null;
  /** Month (0-11) with most downloaded, if any. */
  topMonth: number | null;
}

/** TMDB gives series joint genres the app has no name for. */
const TV_GENRES: Record<number, number[]> = { 10759: [28, 12], 10765: [878, 14], 10768: [10752], 10762: [10751] };

function knownGenres(ids: number[]): number[] {
  return [...new Set(ids.flatMap((id) => TV_GENRES[id] ?? [id]))].filter((id) => id in GENRE_MAP);
}

const monthIndex = (month: string) => Number(month.slice(5, 7)) - 1;

/** My figures for a year, adding up every request server I'm in. */
export function myYear(year: number, downloads: Downloaded[], mine: MyMonth[]): MyYear {
  const prefix = `${year}-`;
  const zeros = () => new Array<number>(MONTHS).fill(0);
  const bytesByMonth = zeros();
  const moviesByMonth = zeros();
  const tvByMonth = zeros();
  const titles = new Map<string, Downloaded>();
  let files = 0;
  for (const d of downloads) {
    if (!d.month.startsWith(prefix)) continue;
    const i = monthIndex(d.month);
    bytesByMonth[i] += d.bytes;
    files += d.files;
    if (d.media_type === "movie") moviesByMonth[i] += 1;
    else if (d.media_type === "tv") tvByMonth[i] += 1;
    titles.set(d.key, d);
  }
  const genres = new Map<number, number>();
  for (const d of titles.values()) for (const id of knownGenres(d.genres)) genres.set(id, (genres.get(id) ?? 0) + 1);
  const all = [...titles.values()];
  const movies = all.filter((d) => d.media_type === "movie").length;
  const tv = all.filter((d) => d.media_type === "tv").length;
  const own = mine.filter((m) => m.month.startsWith(prefix));
  const sum = (pick: (m: MyMonth) => number) => own.reduce((total, m) => total + pick(m), 0);
  const uploaded = sum((m) => m.uploaded);
  const most = Math.max(...bytesByMonth);
  return {
    bytes: bytesByMonth.reduce((a, b) => a + b, 0),
    files,
    movies,
    tv,
    other: all.length - movies - tv,
    bytesByMonth,
    moviesByMonth,
    tvByMonth,
    genres: [...genres].map(([id, n]) => ({ id, titles: n })).sort((a, b) => b.titles - a.titles || a.id - b.id),
    requested: sum((m) => m.requested),
    uploaded,
    votes: sum((m) => m.votes),
    avgWait: uploaded > 0 ? Math.round(sum((m) => m.waited) / uploaded) : null,
    topMonth: most > 0 ? bytesByMonth.indexOf(most) : null,
  };
}

/** Whether there is anything of mine to show that year. */
export function hasMine(y: MyYear): boolean {
  return y.files > 0 || y.requested > 0 || y.votes > 0 || y.uploaded > 0;
}

/** "3 días", "5 h", "menos de 1 h". */
export function formatWait(secs: number, es: boolean): string {
  const hours = Math.round(secs / 3600);
  if (secs < 3600) return es ? "menos de 1 h" : "under 1 h";
  if (hours < 48) return `${hours} h`;
  const days = Math.round(secs / 86400);
  return es ? `${days} días` : `${days} days`;
}

const decimals = (n: number, locale: string) =>
  n.toLocaleString(locale, { maximumFractionDigits: n < 10 ? 1 : 0 });

/** Size for people: "840 MB", "12,5 GB", "1,2 TB". */
export function formatSize(bytes: number, es: boolean): string {
  const locale = es ? "es-ES" : "en-GB";
  if (bytes >= 1e12) return `${decimals(bytes / 1e12, locale)} TB`;
  if (bytes >= 1e9) return `${decimals(bytes / 1e9, locale)} GB`;
  return bytes > 0 ? `${decimals(Math.max(bytes / 1e6, 0.1), locale)} MB` : "0 GB";
}

/** Top of an axis: a round number whose half is round too. */
export function axisTop(max: number): number {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 4, 6, 8, 10].find((s) => s * pow >= max) ?? 10;
  return step * pow;
}

export function monthName(index: number, es: boolean, style: "short" | "long" = "short"): string {
  const name = new Date(2026, index, 1).toLocaleDateString(es ? "es-ES" : "en-GB", { month: style });
  return style === "short" ? name.replace(".", "").slice(0, 3) : name;
}
