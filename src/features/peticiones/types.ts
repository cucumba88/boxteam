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
  return at != null && at <= now;
}

function daysTo(at: Date, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((at.getTime() - today.getTime()) / 86_400_000);
}

/** How long is left, or since then, next to a date that is already in sight. */
export function releaseCountdown(r: Pick<Peticion, "release_date">, es: boolean, now = new Date()): string {
  const at = releaseDay(r.release_date);
  if (!at) return es ? "Aún sin anunciar" : "Not announced yet";
  const days = daysTo(at, now);
  if (days === 0) return es ? "Se estrena hoy" : "Out today";
  if (days === -1) return es ? "Se estrenó ayer" : "Out since yesterday";
  if (days < 0) return es ? `Se estrenó hace ${-days} días` : `Out for ${-days} days`;
  if (days === 1) return es ? "Se estrena mañana" : "Out tomorrow";
  return es ? `Se estrena en ${days} días` : `Out in ${days} days`;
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

/** When a future one comes out, short enough for its poster. */
export function releaseShort(r: Pick<Peticion, "release_date">, es: boolean, now = new Date()): string {
  const at = releaseDay(r.release_date);
  if (!at) return es ? "Sin fecha de estreno" : "No release date";
  if (at <= now) return es ? "Estrenada, sin plataforma" : "Released, no platform";
  if (daysTo(at, now) <= 30) return releaseCountdown(r, es, now);
  const day = at.toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
  return es ? `Estreno: ${day}` : `Out ${day}`;
}

/** Soonest release first, the ones without a date last. */
export function byRelease<T extends Pick<Peticion, "release_date">>(requests: T[]): T[] {
  const key = (r: T) => r.release_date || "9999";
  return [...requests].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** When an open request comes out, or where it already is. null = nothing to say. */
export function releaseText(
  r: Pick<Peticion, "status" | "release_state" | "release_date" | "platforms">,
  es: boolean,
  now = new Date(),
): string | null {
  if (!isOpen(r.status)) return null;
  if (r.release_state === "future") {
    const at = releaseDay(r.release_date);
    if (!at) return es ? "Aún no está en ninguna plataforma. Sin fecha de estreno." : "Not on any platform yet. No release date.";
    const day = at.toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
    if (at > now) return es ? `Se estrena el ${day}.` : `Comes out on ${day}.`;
    return es ? `Se estrenó el ${day} y aún no está en ninguna plataforma.` : `Came out on ${day}, not on any platform yet.`;
  }
  if (r.release_state === "none") return es ? "Ahora mismo no está en ninguna plataforma." : "Not on any platform right now.";
  const names = r.platforms ?? [];
  if (names.length === 0) return null;
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} ${es ? "y" : "and"} ${names[names.length - 1]}` : names[0];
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
 *  ones nobody knows are left out. */
export function platformIds(names: string[], known: Iterable<{ id: number; name: string }>): number[] {
  const key = (s: string) => s.trim().toLowerCase();
  const byName = new Map<string, number>();
  for (const p of known) if (!byName.has(key(p.name))) byName.set(key(p.name), p.id);
  return [...new Set(names.flatMap((n) => byName.get(key(n)) ?? []))];
}

/** The requests one tab shows. «Abiertas» leaves out the ones that aren't out
 *  yet: they have their own tab. */
export function filterRequests<T extends Pick<Peticion, "status" | "voted_by_me" | "release_state">>(
  requests: T[],
  filter: PeticionesFilter,
): T[] {
  if (filter === "open") return requests.filter((r) => isOpen(r.status) && !isFuture(r));
  if (filter === "future") return requests.filter(isFuture);
  if (filter === "mine") return requests.filter((r) => r.voted_by_me);
  return requests;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}
