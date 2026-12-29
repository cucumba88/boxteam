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
  /** TMDB path or whole address. */
  poster: string | null;
  /** Files known to be 1080p, and 4K. */
  hd: number;
  uhd: number;
  /** Unix seconds of the last one. */
  last: number;
  /** One per file: weekday (0 = Monday) × 8 + stretch of three hours. */
  slots: number[];
}

export interface TopTitle {
  media_type: "movie" | "tv";
  tmdb_id: number;
  title: string;
  poster_path: string | null;
  people: number;
}

/** What was downloaded in a month ("2026-12") or a year ("2026"). */
export interface Period {
  people: number;
  /** False: too few people for the group's figures, so they don't come. */
  enough: boolean;
  files: number;
  bytes: number;
  titles: number;
  movies: number;
  tv: number;
  hd: number;
  uhd: number;
  top: TopTitle[];
  /** In the group, people; in mine, titles. Most first. */
  genres: { id: number; people: number }[];
  /** 7 × 8, Monday first, three hours each. */
  slots: number[];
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
  tmdb_id: number;
  season: number | null;
  title: string;
  year: number | null;
  poster_path: string | null;
  votes: number;
  created_at: number;
}

/** A request that is on the FTP now. */
export interface UploadedTitle {
  media_type: "movie" | "tv";
  tmdb_id: number;
  season: number | null;
  title: string;
  poster_path: string | null;
  created_at: number;
  uploaded_at: number;
  /** How many have downloaded it; null when it can't be said, missing on
   *  older servers. */
  people?: number | null;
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
  /** The latest first; missing on older servers. */
  uploaded?: UploadedTitle[];
  /** Only who agreed to appear. */
  members: { username: string; requested: number; uploaded: number; votes: number }[];
}

export interface MemberStats {
  /** Whether I appear with my name; null until I answer. */
  named: boolean | null;
  mine: MyMonth[];
  group: GroupStats;
  /** By month and year; null when that server doesn't add downloads up. */
  downloads: Record<string, Period> | null;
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

const localMonth = (secs: number) => {
  const d = new Date(secs * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** What was uploaded in a month or a year, in this computer's time. */
export function uploadedIn(period: string, list: UploadedTitle[]): UploadedTitle[] {
  return list.filter((u) => localMonth(u.uploaded_at).startsWith(period));
}

/** Average seconds from asking to having it; null with nothing. */
export function averageWait(list: UploadedTitle[]): number | null {
  if (list.length === 0) return null;
  return list.reduce((n, u) => n + Math.max(0, u.uploaded_at - u.created_at), 0) / list.length;
}

/** "1 persona", "3 personas". */
export function peopleCount(n: number, es: boolean): string {
  return es ? `${n} ${n === 1 ? "persona" : "personas"}` : `${n} ${n === 1 ? "person" : "people"}`;
}

/** The same genres with names, adding up the joint ones. */
export function namedGenres(genres: Period["genres"]): Period["genres"] {
  const sum = new Map<number, number>();
  for (const g of genres) for (const id of knownGenres([g.id])) sum.set(id, (sum.get(id) ?? 0) + g.people);
  return [...sum].map(([id, people]) => ({ id, people })).sort((a, b) => b.people - a.people || a.id - b.id);
}

export const SLOTS = 7 * 8;

/** What I downloaded in a month or a year. */
export function myPeriod(period: string, downloads: Downloaded[]): Period {
  const rows = downloads.filter((d) => d.month.startsWith(period));
  const titles = new Map(rows.map((d) => [d.key, d]));
  const all = [...titles.values()];
  const slots = new Array<number>(SLOTS).fill(0);
  for (const d of rows) for (const s of d.slots) if (s in slots) slots[s] += 1;
  const sum = (pick: (d: Downloaded) => number) => rows.reduce((total, d) => total + pick(d), 0);
  return {
    people: 1,
    enough: true,
    files: sum((d) => d.files),
    bytes: sum((d) => d.bytes),
    titles: all.length,
    movies: all.filter((d) => d.media_type === "movie").length,
    tv: all.filter((d) => d.media_type === "tv").length,
    hd: sum((d) => d.hd),
    uhd: sum((d) => d.uhd),
    top: [],
    genres: all.flatMap((d) => knownGenres(d.genres)).reduce<Period["genres"]>((list, id) => {
      const had = list.find((g) => g.id === id);
      if (had) had.people += 1;
      else list.push({ id, people: 1 });
      return list;
    }, []).sort((a, b) => b.people - a.people || a.id - b.id),
    slots,
  };
}

/** My titles of a period, the last downloaded first. */
export function lastTitles(period: string, downloads: Downloaded[]): Downloaded[] {
  const seen = new Set<string>();
  return downloads
    .filter((d) => d.month.startsWith(period))
    .sort((a, b) => b.last - a.last)
    .filter((d) => !seen.has(d.key) && !!seen.add(d.key));
}

/** "movie:5" → what opens its page; null without a TMDB match. */
export function tmdbOf(key: string): { mediaType: "movie" | "tv"; tmdbId: number } | null {
  const m = /^(movie|tv):(\d+)$/.exec(key);
  return m ? { mediaType: m[1] as "movie" | "tv", tmdbId: Number(m[2]) } : null;
}

/** "diciembre de 2026", "2026". */
export function periodName(period: string, es: boolean): string {
  const year = period.slice(0, 4);
  if (period.length === 4) return year;
  return `${monthName(Number(period.slice(5)) - 1, es, "long")}${es ? " de " : " "}${year}`;
}

/** Months to choose for a year, the latest first; none after `now`. */
export function periodsOf(year: number, now: Date): string[] {
  const last = year === now.getFullYear() ? now.getMonth() + 1 : MONTHS;
  return monthsOf(year).slice(0, last).reverse();
}

const dayName = (day: number, es: boolean) =>
  // 2026-06-01 was a Monday.
  new Date(2026, 5, 1 + day).toLocaleDateString(es ? "es-ES" : "en-GB", { weekday: "long" });

/** "viernes de 21 a 24 h": when most is downloaded; null with nothing. */
export function busiest(slots: number[], es: boolean): string | null {
  const most = Math.max(0, ...slots);
  if (most === 0) return null;
  const at = slots.indexOf(most);
  return slotName(at, es);
}

export function slotName(at: number, es: boolean): string {
  const from = (at % 8) * 3;
  const day = dayName(Math.floor(at / 8), es);
  return es ? `${day} de ${from} a ${from + 3} h` : `${day} ${from}:00–${from + 3}:00`;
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
