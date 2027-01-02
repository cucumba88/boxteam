import { countriesText, joinNames, type Place } from "../../utils/countries";

/** hd = 1080p, uhd = 2160p. */
export type PeticionQuality = "hd" | "uhd";

/** What someone wants beyond the title; it belongs to their vote. */
export interface PeticionWish {
  quality: PeticionQuality;
  /** For the owner and admins ("" = none). */
  note: string;
}

export interface PeticionVoter {
  username: string;
  quality: PeticionQuality | null;
  note: string | null;
}

export const MAX_WISH_NOTE = 300;

export type PeticionStatus = "pending" | "accepted" | "uploaded" | "rejected";

/** One request as the request server lists it. */
export interface Peticion {
  /** FTP account it came through. `id` is only unique together with it. */
  account_id: number;
  id: number;
  media_type: "movie" | "tv";
  tmdb_id: number;
  season: number | null;
  title: string;
  year: number | null;
  poster_path: string | null;
  status: PeticionStatus;
  reject_reason: string | null;
  created_by: string;
  /** Unix seconds. */
  created_at: number;
  updated_at: number;
  votes: number;
  voted_by_me: boolean;
  /** Staff note everyone sees ("no hay versión en 4K todavía"). */
  admin_note?: string | null;
  admin_note_at?: number | null;
  /** Unix seconds it was marked uploaded (only while uploaded). */
  uploaded_at?: number | null;
  /** Votes for each quality. Votes from older apps count in neither. */
  votes_hd?: number;
  votes_uhd?: number;
  my_quality?: PeticionQuality | null;
  my_note?: string | null;
  /** "YYYY-MM-DD". Older servers send none of these three. */
  release_date?: string | null;
  /** future = no platform has it yet, stream = on a subscription or free,
   *  rent = only to rent or buy, none = an old title no platform has. */
  release_state?: "future" | "stream" | "rent" | "none" | null;
  platforms?: string[];
  /** The same with their countries; older servers don't send it. */
  platforms_at?: Place[];
  /** Where a future one comes out: ["cinema"], or platforms spelled as in
   *  `platforms`. Empty, or absent on older servers: not known. */
  premiere?: string[];
  premiere_at?: Place[];
  /** Only the owner and admins get it. */
  voters?: PeticionVoter[];
  /** Asked through an admin's account and still without their yes: only this
   *  install knows it, and its `id` is negative. */
  waiting?: boolean;
  /** Emails of the users of this install it was asked for, through the
   *  caller's account. */
  asked_for?: string[];
}

/** How the caller can sign in on the request server. */
export interface PeticionesLoginOptions {
  /** «Conectar Telegram» works there. */
  telegram: boolean;
}

/** How a Telegram sign-in is going. */
export interface TelegramLogin {
  state: "waiting" | "ok" | "refused" | "expired";
  /** The bot is already asking them to confirm. */
  seen: boolean;
  error: string | null;
  status: PeticionesStatus | null;
}

/** The account as the request server has it now. */
export interface PeticionesProfile {
  username: string;
  role: string;
  /** null: a server from before Telegram links doesn't say. */
  telegram_linked: boolean | null;
}

export interface TelegramLink {
  bot: string;
  code: string;
  /** What to send the bot by hand. */
  command: string;
  link: string;
  /** Seconds. */
  expires_in: number;
}

/** The caller's link to the request server (Settings → Cuentas FTP). */
export interface PeticionesStatus {
  /** FTP account it belongs to. */
  account_id: number;
  /** "" = no server set up. */
  server_url: string;
  connected: boolean;
  username: string | null;
  role: string | null;
  /** They have no account of their own and ask with an admin's. */
  through?: PeticionesThrough;
  /** They ask through an admin, connected or not: never offer signing in. */
  guest?: boolean;
}

export interface PeticionesThrough {
  /** The admin's name on the request server. */
  username: string;
  /** Each request waits for an admin's yes. */
  approval: boolean;
}

export interface AskResult {
  outcome: "created" | "voted" | "already_voted" | "updated" | "waiting";
  request: Peticion;
}

export type PeticionesFilter = "open" | "future" | "mine" | "all";

/** votes = most voted (ties to the oldest), oldest = waiting longest, newest. */
export type PeticionesSort = "votes" | "oldest" | "newest";

/** Admin and owner manage requests (accept, uploaded, reject, reopen). */
export function isStaffRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "owner";
}

export function isOpen(status: PeticionStatus): boolean {
  return status === "pending" || status === "accepted";
}

/** Asked for before any platform has it. */
export function isFuture(r: Pick<Peticion, "status" | "release_state">): boolean {
  return isOpen(r.status) && r.release_state === "future";
}

/** Local midnight of a "YYYY-MM-DD"; null when there is none. */
export function releaseDay(date: string | null | undefined): Date | null {
  const [y, m, d] = (date ?? "").split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}

/** Already released, but on no platform yet. */
export function isReleased(r: Pick<Peticion, "release_date">, now = new Date()): boolean {
  const at = releaseDay(r.release_date);
  // Its own day is still the day it comes out.
  return at != null && daysTo(at, now) < 0;
}

function daysTo(at: Date, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((at.getTime() - today.getTime()) / 86_400_000);
}

/** Whole days until the release (negative once out); null without a date. */
export function daysToRelease(r: Pick<Peticion, "release_date">, now = new Date()): number | null {
  const at = releaseDay(r.release_date);
  return at ? daysTo(at, now) : null;
}

/** Months from this one to a calendar month ("2027-04"). */
export function monthsTo(month: string, now = new Date()): number {
  const [y, m] = month.split("-").map(Number);
  return (y - now.getFullYear()) * 12 + (m - 1 - now.getMonth());
}

/** How long is left next to a date that is already in sight. Cinemas are
 *  said: the days alone read as «then I can watch it at home». */
export function releaseCountdown(r: Pick<Peticion, "release_date" | "premiere" | "premiere_at">, es: boolean, now = new Date()): string {
  const at = releaseDay(r.release_date);
  if (!at) return es ? "Aún sin anunciar" : "Not announced yet";
  const days = daysTo(at, now);
  const place = premiereOf(r)?.cinema ? (es ? " en cines" : " in cinemas") : "";
  if (days === 0) return es ? `Se estrena${place} hoy` : `Out${place} today`;
  if (days === -1) return es ? `Se estrenó${place} ayer` : `Out${place} since yesterday`;
  if (days < 0) return es ? `Se estrenó${place} hace ${-days} días` : `Out${place} for ${-days} days`;
  if (days === 1) return es ? `Se estrena${place} mañana` : `Out${place} tomorrow`;
  return es ? `Se estrena${place} en ${days} días` : `Out${place} in ${days} days`;
}

/** Future requests by month of release ("2027-01"), then "undated" and
 *  "released". Only the groups with something in them. */
export function agendaOf<T extends Pick<Peticion, "release_date">>(requests: T[], now = new Date()): { id: string; items: T[] }[] {
  const months = new Map<string, T[]>();
  const undated: T[] = [];
  const released: T[] = [];
  for (const r of byRelease(requests)) {
    if (!releaseDay(r.release_date)) undated.push(r);
    else if (isReleased(r, now)) released.push(r);
    else {
      const id = (r.release_date ?? "").slice(0, 7);
      months.set(id, [...(months.get(id) ?? []), r]);
    }
  }
  return [...[...months].map(([id, items]) => ({ id, items })), { id: "undated", items: undated }, { id: "released", items: released }].filter(
    (g) => g.items.length > 0,
  );
}

/** The server's spelling of a platform (TMDB's) → the name people use, which
 *  is also the one the bundled logos go by. */
const PLATFORM_NAMES: Record<string, string> = {
  "disney plus": "Disney+",
  "amazon prime video": "Prime Video",
  "paramount plus": "Paramount+",
  "peacock premium": "Peacock",
};

export function platformName(name: string): string {
  return PLATFORM_NAMES[name.trim().toLowerCase()] ?? name.trim();
}

/** Platforms with their countries, or their bare names from an older server. */
export function placesOf(names: string[] | undefined, at: Place[] | undefined): Place[] {
  return at?.length ? at : (names ?? []).map((name) => ({ name, countries: [], total: 0 }));
}

/** "Netflix (España y 33 países más) y Hulu (Estados Unidos)"; the country
 *  once when it is the same for all: "Netflix y Filmin (España)". */
function listOf(all: Place[], es: boolean): string {
  const where = all.map((p) => countriesText(p, es));
  const names = all.map((p) => platformName(p.name));
  const shared = where.every((w) => w === where[0]);
  const list = joinNames(shared ? names : names.map((n, i) => (where[i] ? `${n} (${where[i]})` : n)), es);
  return shared && where[0] ? `${list} (${where[0]})` : list;
}

/** Where a future one comes out: cinemas, the platforms, or null when nobody said. */
export function premiereOf(r: Pick<Peticion, "premiere" | "premiere_at">): { cinema: boolean; platforms: Place[] } | null {
  const at = placesOf(r.premiere, r.premiere_at);
  if (at.length === 0) return null;
  return at.some((p) => p.name === "cinema") ? { cinema: true, platforms: [] } : { cinema: false, platforms: at };
}

/** The same in words: "En cines", "En Netflix y Max". */
export function premiereWhere(r: Pick<Peticion, "premiere" | "premiere_at">, es: boolean): string | null {
  const at = premiereOf(r);
  if (!at) return null;
  if (at.cinema) return es ? "En cines" : "In cinemas";
  return `${es ? "En" : "On"} ${listOf(at.platforms, es)}`;
}

/** A future one's line on its poster. `words`: what always shows, then what
 *  goes first when it doesn't fit. `short`: for a small poster, by a calendar.
 *  `logos`: platforms to draw before it, in place of their names. `said`: all
 *  of it in words. Once out it is still on no platform, and says only that. */
export function releaseLine(
  r: Pick<Peticion, "release_date" | "premiere" | "premiere_at">,
  es: boolean,
  now = new Date(),
): { words: [string, string?]; short: string; logos: Place[]; said: string } {
  const at = releaseDay(r.release_date);
  const line = (words: [string, string?], short: string, logos: Place[] = [], said = words.join(" ")) => ({ words, short, logos, said });
  if (!at) return line([es ? "Sin fecha de estreno" : "No release date"], es ? "Sin fecha" : "No date");
  const days = daysTo(at, now);
  if (days < 0) return es ? line(["Aún sin plataforma"], "Sin plataforma") : line(["Not on any platform", "yet"], "No platform");
  const day = at.toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "short" });
  const [when, year, short]: [string, string | undefined, string] =
    days === 0
      ? [es ? "hoy" : "today", undefined, es ? "Hoy" : "Today"]
      : days === 1
        ? [es ? "mañana" : "tomorrow", undefined, es ? "Mañana" : "Tomorrow"]
        : days <= 30
          ? [es ? `en ${days} días` : `in ${days} days`, undefined, es ? `${days} días` : `${days} days`]
          : [day, String(at.getFullYear()), day];
  const where = premiereOf(r);
  if (where && !where.cinema) return line([when, year], short, where.platforms, [premiereWhere(r, es), when, year].filter(Boolean).join(" "));
  if (!where) return line([`${es ? "Estreno" : "Out"} ${when}`, year], short);
  // Cinemas are said on a small poster too: a bare date reads as «that day I can watch it at home».
  return line([`${premiereWhere(r, es)} ${when}`, year], `${es ? "Cines" : "Cinemas"} · ${days > 1 ? short : when}`);
}

const STATUS_WORDS: Record<PeticionStatus, [string, string]> = {
  pending: ["Pendiente", "Pending"],
  accepted: ["Aceptada", "Accepted"],
  uploaded: ["Subida", "Uploaded"],
  rejected: ["Rechazada", "Rejected"],
};

/** The state in a word: an ask without its yes is not «Pendiente» yet. */
export function statusWord(r: Pick<Peticion, "status" | "waiting">, es: boolean): string {
  if (r.waiting) return es ? "Por aprobar" : "To approve";
  return STATUS_WORDS[r.status][es ? 0 : 1];
}

/** All a card says, for who doesn't see it: its poster drops what doesn't fit. */
export function cardSummary(
  r: Pick<Peticion, "status" | "waiting" | "votes" | "votes_hd" | "votes_uhd" | "release_state" | "release_date" | "platforms" | "platforms_at" | "premiere" | "premiere_at">,
  es: boolean,
  autodl: boolean,
  now = new Date(),
): string {
  const votes = `${r.votes} ${r.votes === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"}`;
  return [
    isFuture(r) && releaseLine(r, es, now).said,
    statusWord(r, es),
    !r.waiting && votes,
    qualityBadges(r).map((b) => b.label).join(", "),
    !isFuture(r) && releaseText(r, es, now)?.replace(/\.$/, ""),
    autodl && (es ? "Descarga automática activada" : "Auto-download on"),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Removing the only vote of a pending request deletes it on the server. */
export function isLastVote(r: Pick<Peticion, "status" | "voted_by_me" | "waiting" | "votes">): boolean {
  return r.status === "pending" && r.voted_by_me && (Boolean(r.waiting) || r.votes <= 1);
}

/** Soonest release first, the ones without a date last. */
export function byRelease<T extends Pick<Peticion, "release_date">>(requests: T[]): T[] {
  const key = (r: T) => r.release_date || "9999";
  return [...requests].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** When an open request comes out and where, or where it already is. Being
 *  out is not being on a platform: it never lets that be understood.
 *  null = nothing to say. */
export function releaseText(
  r: Pick<Peticion, "status" | "release_state" | "release_date" | "platforms" | "platforms_at" | "premiere" | "premiere_at">,
  es: boolean,
  now = new Date(),
): string | null {
  if (!isOpen(r.status)) return null;
  if (r.release_state === "future") {
    const at = releaseDay(r.release_date);
    if (!at) return es ? "Aún no está en ninguna plataforma. Sin fecha de estreno." : "Not on any platform yet. No release date.";
    const day = at.toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
    const where = premiereOf(r);
    const cinemas = where?.cinema ? (es ? " en cines" : " in cinemas") : "";
    if (daysTo(at, now) < 0) {
      return es ? `Se estrenó${cinemas} el ${day} y aún no está en ninguna plataforma.` : `Came out${cinemas} on ${day}, not on any platform yet.`;
    }
    if (where && !where.cinema) {
      const list = listOf(where.platforms, es);
      return es ? `Se estrena en ${list} el ${day}.` : `Comes out on ${list} on ${day}.`;
    }
    if (where) {
      return es
        ? `Se estrena en cines el ${day}. Todavía no se sabe a qué plataforma llegará después.`
        : `Comes out in cinemas on ${day}. Nobody knows yet which platform it will reach afterwards.`;
    }
    return es
      ? `Se estrena el ${day}. Todavía no se sabe cuándo llegará a una plataforma.`
      : `Comes out on ${day}. Nobody knows yet when it will reach a platform.`;
  }
  if (r.release_state === "none") return es ? "Ahora mismo no está en ninguna plataforma." : "Not on any platform right now.";
  const places = placesOf(r.platforms, r.platforms_at);
  if (places.length === 0) return null;
  const list = listOf(places, es);
  if (r.release_state === "rent") return es ? `Para alquilar o comprar en ${list}.` : `To rent or buy on ${list}.`;
  return es ? `En ${list}.` : `On ${list}.`;
}

/** Each FTP's server numbers its own requests: this is unique across them. */
export function requestKey(r: Pick<Peticion, "account_id" | "id">): string {
  return `${r.account_id}:${r.id}`;
}

/** The links to show requests from: the connected ones, and each server once
 *  when two FTP accounts share it. */
export function connectedLinks(links: PeticionesStatus[]): PeticionesStatus[] {
  const seen = new Set<string>();
  return links.filter((l) => l.connected && !seen.has(l.server_url) && seen.add(l.server_url));
}

/** The connected ones that are the caller's own: lists, statistics and
 *  Telegram need that, and an admin's account doesn't serve. */
export function ownLinks(links: PeticionesStatus[]): PeticionesStatus[] {
  return connectedLinks(links).filter((l) => !l.through);
}

/** Once an admin said yes, a vote can be taken back but not changed. */
export function isVoteFixed(r: Pick<Peticion, "voted_by_me" | "waiting">, through: PeticionesThrough | undefined): boolean {
  return Boolean(through?.approval) && r.voted_by_me && !r.waiting;
}

/** Lists of several servers as one, in the order each server uses: open
 *  requests first, then `sort`. A single list stays as the server sent it. */
export function mergeRequests(lists: Peticion[][], sort: PeticionesSort): Peticion[] {
  if (lists.length < 2) return lists[0] ?? [];
  const closed = (r: Peticion) => (isOpen(r.status) ? 0 : 1);
  const oldest = (a: Peticion, b: Peticion) => a.created_at - b.created_at;
  const by: Record<PeticionesSort, (a: Peticion, b: Peticion) => number> = {
    votes: (a, b) => b.votes - a.votes || oldest(a, b),
    oldest,
    newest: (a, b) => oldest(b, a),
  };
  return lists.flat().sort((a, b) => closed(a) - closed(b) || by[sort](a, b));
}

/** The FTP accounts to offer signing in on: each server once, and none the
 *  caller is already in through another FTP account. */
export function linksToOffer(links: PeticionesStatus[]): number[] {
  const seen = new Set(links.filter((l) => l.connected).map((l) => l.server_url));
  return links.filter((l) => !l.guest && !seen.has(l.server_url) && seen.add(l.server_url)).map((l) => l.account_id);
}

/** Everywhere they ask through an admin: nothing about signing in is for them. */
export function isGuest(links: PeticionesStatus[]): boolean {
  return links.length > 0 && links.every((l) => l.guest);
}

/** Why a guest can't ask yet. */
export const GUEST_WAITS = {
  es: "Falta que quien administra BoxTeam conecte su cuenta de peticiones.",
  en: "Whoever runs BoxTeam still has to connect their requests account.",
};

/** The FTP accounts where this person still has no Telegram: those to sign in
 *  on, and those in use through a password. Staff do it in the dashboard. */
export function linksWithoutTelegram(
  links: PeticionesStatus[],
  profiles: ReadonlyMap<number, PeticionesProfile>,
): number[] {
  const byPassword = connectedLinks(links)
    .filter((l) => {
      const me = profiles.get(l.account_id);
      return me?.telegram_linked === false && !isStaffRole(me.role);
    })
    .map((l) => l.account_id);
  return [...linksToOffer(links), ...byPassword];
}

/** What people chose, as badges: "UHD" when they agree, "UHD 2" and "HD 1"
 *  when they don't, nothing when nobody said. */
export function qualityBadges(
  r: Pick<Peticion, "votes_hd" | "votes_uhd">,
): { quality: PeticionQuality; count: number; label: string }[] {
  const all = (
    [
      { quality: "uhd", count: r.votes_uhd ?? 0 },
      { quality: "hd", count: r.votes_hd ?? 0 },
    ] as const
  ).filter((b) => b.count > 0);
  return all.map((b) => ({ ...b, label: `${b.quality.toUpperCase()}${all.length > 1 ? ` ${b.count}` : ""}` }));
}

/** Platforms by TMDB id, for their logos. The server sends TMDB's names; the
 *  ones nobody knows are left out. `known`: TMDB's list first, then the bundled
 *  one, so every name has its logo before TMDB's list has loaded. */
export function platformIds(names: string[], known: Iterable<{ id: number; name: string }>): number[] {
  const key = (s: string) => platformName(s).toLowerCase();
  const byName = new Map<string, number>();
  for (const p of known) if (!byName.has(key(p.name))) byName.set(key(p.name), p.id);
  return [...new Set(names.flatMap((n) => byName.get(key(n)) ?? []))];
}

/** The open requests that are out, for the menu's number and «Abiertas». */
export function filterRequests<T extends Pick<Peticion, "status" | "voted_by_me" | "release_state">>(
  requests: T[],
  filter: PeticionesFilter,
): T[] {
  if (filter === "open") return requests.filter((r) => isOpen(r.status) && !isFuture(r));
  if (filter === "future") return requests.filter(isFuture);
  if (filter === "mine") return requests.filter((r) => r.voted_by_me);
  return requests;
}

export type PeticionesTabId = "open" | "future" | "resolved";

/** The requests one tab shows; every request is in exactly one. «Resueltas»
 *  (uploaded and rejected) go latest first. `mine`: only the ones I voted. */
export function tabRequests<T extends Pick<Peticion, "status" | "voted_by_me" | "release_state" | "updated_at" | "uploaded_at">>(
  requests: T[],
  tab: PeticionesTabId,
  mine = false,
): T[] {
  const own = mine ? requests.filter((r) => r.voted_by_me) : requests;
  if (tab !== "resolved") return filterRequests(own, tab);
  const at = (r: T) => r.uploaded_at ?? r.updated_at;
  return own.filter((r) => !isOpen(r.status)).sort((a, b) => at(b) - at(a));
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}
