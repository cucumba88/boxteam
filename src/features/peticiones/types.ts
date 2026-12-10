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
}

/** The caller's link to the request server (Settings → Peticiones). */
export interface PeticionesStatus {
  /** "" = no server set up. */
  server_url: string;
  connected: boolean;
  username: string | null;
  role: string | null;
}

export interface AskResult {
  outcome: "created" | "voted" | "already_voted";
  request: Peticion;
}

export type PeticionesFilter = "open" | "mine" | "all";

/** Admin and owner manage requests (accept, uploaded, reject, reopen). */
export function isStaffRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "owner";
}

export function isOpen(status: PeticionStatus): boolean {
  return status === "pending" || status === "accepted";
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}
