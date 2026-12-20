import type { AppLanguage } from "../../utils/mediaLanguage";
import type { Peticion, PeticionQuality } from "../peticiones/types";

export type PlexMode = "ask" | "auto";

export interface PlexStatus {
  connected: boolean;
  /** Plex ended the session: connect again to go on. */
  ended: boolean;
  username: string | null;
  mode: PlexMode;
  /** FTP account the automatic mode asks through; null = the first one. */
  account_id: number | null;
  quality: PeticionQuality;
  /** Automatic mode also downloads, with this quality profile. */
  auto_download?: boolean;
  profile_id?: number | null;
}

export interface PlexOptions {
  mode: PlexMode;
  accountId: number | null;
  quality: PeticionQuality;
  /** Left out: as it was. */
  autoDownload?: boolean;
  profileId?: number;
}

export interface PlexLogin {
  url: string;
  expires_in: number;
}

export type PlexLoginState = "waiting" | "ok" | "expired";

/** A title of the Plex list waiting for the person to choose. */
export interface PlexTitle {
  id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  /** null: not identified for certain. */
  tmdb_id: number | null;
  /** TMDB path. */
  poster: string | null;
  /** The library has it (some of it, for a series). */
  has: boolean;
  followed: boolean;
  /** Automatic mode, over the limit of open requests. */
  waiting: boolean;
  /** Was in the list on connecting. */
  first: boolean;
}

export type PlexAction = "follow" | "ask" | "vote" | "search" | "none";

export interface PlexOffer {
  text: string;
  action: PlexAction;
}

/** What to say about a title and what to offer for it. `canAsk`: there is a
 *  request server connected; `requests`: what is already asked there. */
export function plexOffer(t: PlexTitle, canAsk: boolean, requests: Peticion[], language: AppLanguage): PlexOffer {
  const es = language === "es";
  if (t.tmdb_id == null) {
    return { text: es ? "No sabemos con seguridad qué título es" : "We can't tell for sure which title this is", action: "search" };
  }
  if (t.has) return { text: es ? "Ya está en BoxTeam" : "Already in BoxTeam", action: "follow" };
  if (!canAsk) {
    const text = es ? "No está en BoxTeam" : "Not in BoxTeam";
    return { text, action: t.followed ? "none" : "follow" };
  }
  const open = requests.filter(
    (r) => r.media_type === t.media_type && r.tmdb_id === t.tmdb_id && (r.status === "pending" || r.status === "accepted"),
  );
  if (open.length === 0) {
    return {
      text: t.waiting
        ? es ? "Esperando hueco: tienes el máximo de peticiones abiertas" : "Waiting: you have the most open requests allowed"
        : es ? "No está en BoxTeam" : "Not in BoxTeam",
      action: "ask",
    };
  }
  if (open.some((r) => r.voted_by_me)) {
    return { text: es ? "Ya la has pedido o votado" : "You already asked or voted for it", action: "none" };
  }
  return { text: es ? "Ya está pedida" : "Already requested", action: "vote" };
}
