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
  /** Only the owner and admins get it. */
  voters?: PeticionVoter[];
}

/** How the caller can sign in on the request server. */
export interface PeticionesLoginOptions {
  /** The server takes FTP users. */
  ftp: boolean;
  /** FTP user this BoxTeam can sign in with by itself (desktop, same FTP). */
  own_ftp_user: string | null;
}

/** The account as the request server has it now. */
export interface PeticionesProfile {
  username: string;
  role: string;
  /** null: a server from before Telegram links doesn't say. */
  telegram_linked: boolean | null;
  /** Asking and voting need Telegram linked first. */
  telegram_required: boolean;
  pending_approval: boolean;
  signed_in_with: "ftp" | "password" | null;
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

/** The caller's link to the request server (Settings → Cuenta BoxTeam). */
export interface PeticionesStatus {
  /** "" = no server set up. */
  server_url: string;
  connected: boolean;
  username: string | null;
  role: string | null;
}

export interface AskResult {
  outcome: "created" | "voted" | "already_voted" | "updated";
  request: Peticion;
}

export type PeticionesFilter = "open" | "mine" | "all";

/** votes = most voted (ties to the oldest), oldest = waiting longest, newest. */
export type PeticionesSort = "votes" | "oldest" | "newest";

/** Admin and owner manage requests (accept, uploaded, reject, reopen). */
export function isStaffRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "owner";
}

export function isOpen(status: PeticionStatus): boolean {
  return status === "pending" || status === "accepted";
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

/** The requests one tab shows, same rules as the request server's filters. */
export function filterRequests<T extends Pick<Peticion, "status" | "voted_by_me">>(
  requests: T[],
  filter: PeticionesFilter,
): T[] {
  if (filter === "open") return requests.filter((r) => isOpen(r.status));
  if (filter === "mine") return requests.filter((r) => r.voted_by_me);
  return requests;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}
