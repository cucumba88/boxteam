import type { AppLanguage } from "../../utils/mediaLanguage";
import { shortName } from "../peticiones/household";

export type NoticeTopic = "requests" | "new_requests" | "followed" | "downloads" | "download_errors" | "plex" | "approvals";

/** Facts about what happened; which ones come depends on the kind. */
export interface NoticeData {
  account_id?: number;
  request_id?: number;
  media_type?: "movie" | "tv";
  tmdb_id?: number;
  season?: number | null;
  /** TMDB path or whole address. */
  poster?: string | null;
  /** Reason of a rejection, or the staff note. */
  text?: string | null;
  episodes?: number[];
  resolutions?: string[];
  /** It was already there in another resolution. */
  version?: boolean;
  ftp_path?: string;
  filename?: string;
  error?: string | null;
  count?: number;
  /** Email of the user of this install who asks. */
  who?: string;
  /** Plex: the library has it. */
  has?: boolean;
  /** Plex: it also downloads by itself. */
  download?: boolean;
  /** Plex: not identified for certain. */
  unknown?: boolean;
}

export interface Notice {
  id: number;
  kind: string;
  title: string;
  data: NoticeData;
  /** Unix seconds. */
  created_at: number;
  read: boolean;
}

export interface NoticeList {
  unread: number;
  notices: Notice[];
  off: NoticeTopic[];
}

/** What happened, in one line, and the detail under the title if there is one. */
export function noticeText(n: Notice, language: AppLanguage): { what: string; detail: string | null } {
  const es = language === "es";
  const d = n.data;
  const season = d.season ?? null;
  const count = d.count ?? 1;
  switch (n.kind) {
    case "request_new":
      return { what: es ? "Petición nueva" : "New request", detail: null };
    case "request_accepted":
      return { what: es ? "Petición aceptada" : "Request accepted", detail: null };
    case "request_uploaded":
      return { what: es ? "Tu petición ya está subida" : "Your request is up", detail: null };
    case "request_rejected":
      return { what: es ? "Petición rechazada" : "Request rejected", detail: d.text ?? null };
    case "request_note":
      return { what: es ? "Nota nueva en tu petición" : "New note on your request", detail: d.text ?? null };
    case "household_waiting": {
      const who = d.who ? shortName(d.who) : es ? "Alguien" : "Someone";
      return { what: es ? `${who} quiere pedir un título` : `${who} wants to request a title`, detail: es ? "Necesita tu aprobación" : "Needs your approval" };
    }
    case "household_approved":
      return { what: es ? "Tu petición está aprobada y enviada" : "Your request was approved and sent", detail: null };
    case "household_rejected":
      return { what: es ? "Tu petición no se ha aprobado" : "Your request was not approved", detail: d.text ?? null };
    case "followed":
      return { what: followedText(d, season, es), detail: null };
    case "download_done":
      return count > 1
        ? { what: es ? `${count} descargas terminadas` : `${count} downloads finished`, detail: null }
        : { what: es ? "Descarga terminada" : "Download finished", detail: d.filename ?? null };
    case "download_failed":
      return {
        what:
          count > 1
            ? es ? `${count} descargas han fallado` : `${count} downloads failed`
            : es ? "Una descarga ha fallado" : "A download failed",
        detail: d.error ?? null,
      };
    case "plex_new":
      return {
        what: es ? "Novedad en tu lista de Plex" : "New in your Plex watchlist",
        detail: d.unknown
          ? es ? "No sabemos con seguridad qué título es" : "We can't tell for sure which title this is"
          : d.has
            ? es ? "Ya está en BoxTeam: ¿lo sigues?" : "BoxTeam has it: follow it?"
            : es ? "No está en BoxTeam" : "Not in BoxTeam",
      };
    case "plex_followed":
      return { what: es ? "De tu lista de Plex: en seguimiento" : "From your Plex watchlist: now followed", detail: d.download ? (es ? "Se descarga automáticamente." : "It downloads by itself.") : null };
    case "plex_asked":
      return { what: es ? "De tu lista de Plex: petición enviada" : "From your Plex watchlist: requested", detail: d.download ? (es ? "Se descargará cuando la suban." : "It will download once it's uploaded.") : null };
    case "plex_voted":
      return { what: es ? "De tu lista de Plex: voto añadido" : "From your Plex watchlist: voted", detail: d.download ? (es ? "Se descargará cuando la suban." : "It will download once it's uploaded.") : null };
    case "plex_waiting":
      return {
        what: es ? "De tu lista de Plex: esperando hueco" : "From your Plex watchlist: waiting",
        detail: es
          ? "Tienes el máximo de peticiones abiertas. Se pedirá sola cuando se libere una."
          : "You have the most open requests allowed. It will be requested when one closes.",
      };
    case "stats_share":
      return {
        what: es ? "Estadísticas del grupo" : "Group statistics",
        detail: es
          ? "Tus próximas descargas se suman sin tu nombre. Toca para verlo o desactivarlo."
          : "Your next downloads are added without your name. Tap to see it or switch it off.",
      };
    case "plex_ended":
      return {
        what: es ? "Tu sesión de Plex ha terminado" : "Your Plex session ended",
        detail: es ? "Vuelve a conectar en Ajustes para seguir." : "Connect again in Settings to go on.",
      };
    default:
      return { what: es ? "Aviso" : "Notice", detail: d.text ?? null };
  }
}

function followedText(d: NoticeData, season: number | null, es: boolean): string {
  const episodes = d.episodes ?? [];
  const quality = (d.resolutions ?? []).map((r) => r.replace(/P$/, "p")).join(" + ");
  const where =
    season == null
      ? ""
      : episodes.length === 1
        ? ` · ${es ? "T" : "S"}${season} E${episodes[0]}`
        : ` · ${es ? "Temporada" : "Season"} ${season}`;
  if (d.version) {
    const base = es ? "Versión nueva" : "New version";
    return `${base}${quality ? (es ? ` en ${quality}` : ` in ${quality}`) : ""}${where}`;
  }
  if (d.media_type === "movie") return es ? "Ya está disponible" : "Now available";
  if (episodes.length > 1) return `${episodes.length} ${es ? "episodios nuevos" : "new episodes"}${where}`;
  return `${episodes.length === 1 ? (es ? "Episodio nuevo" : "New episode") : es ? "Contenido nuevo" : "New content"}${where}`;
}

const isRequestKind = (kind: string) => kind.startsWith("request_") || kind.startsWith("household_") || kind === "plex_asked" || kind === "plex_voted";

/** The title, with the season a request is about. */
export function noticeTitle(n: Notice, language: AppLanguage): string {
  if (n.kind === "stats_share") return language === "es" ? "Lo más descargado, entre todos" : "Most downloaded, all together";
  const isRequest = isRequestKind(n.kind);
  if (!isRequest || n.data.season == null) return n.title;
  return `${n.title} · ${language === "es" ? "T" : "S"}${n.data.season}`;
}

/** Where a click on it goes. */
export type NoticeTarget =
  | { to: "request"; key: string }
  /** What waits for a yes, on top of Peticiones. */
  | { to: "approvals" }
  | { to: "title"; tmdbId: number; mediaType: "movie" | "tv" }
  | { to: "file"; accountId: number; ftpPath: string }
  | { to: "downloads" }
  /** What the Plex list left to choose, on top of Seguimiento. */
  | { to: "plex" }
  | { to: "plex_settings" }
  | { to: "stats" };

export function noticeTarget(n: Notice): NoticeTarget | null {
  const d = n.data;
  if (n.kind === "household_waiting") return { to: "approvals" };
  if (isRequestKind(n.kind) && d.account_id != null && d.request_id != null) {
    return { to: "request", key: `${d.account_id}:${d.request_id}` };
  }
  if ((n.kind === "followed" || n.kind === "plex_followed") && d.tmdb_id != null && d.media_type) {
    return { to: "title", tmdbId: d.tmdb_id, mediaType: d.media_type };
  }
  if (n.kind === "download_done" && d.account_id != null && d.ftp_path) {
    return { to: "file", accountId: d.account_id, ftpPath: d.ftp_path };
  }
  if (n.kind === "stats_share") return { to: "stats" };
  if (n.kind === "plex_ended") return { to: "plex_settings" };
  if (n.kind.startsWith("plex_")) return { to: "plex" };
  return n.kind.startsWith("download_") ? { to: "downloads" } : null;
}

/** "ahora", "hace 5 min", "hace 3 h", "ayer", "hace 4 días", then the date. */
export function noticeAge(createdAt: number, now: number, language: AppLanguage): string {
  const es = language === "es";
  const minutes = Math.floor((now - createdAt) / 60);
  if (minutes < 1) return es ? "ahora" : "now";
  if (minutes < 60) return es ? `hace ${minutes} min` : `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return es ? `hace ${hours} h` : `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return es ? "ayer" : "yesterday";
  if (days < 7) return es ? `hace ${days} días` : `${days} days ago`;
  return new Date(createdAt * 1000).toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "short" });
}

/** The unread ones that arrived after `lastId`, oldest first. */
export function arrivedSince(notices: Notice[], lastId: number): Notice[] {
  return notices.filter((n) => !n.read && n.id > lastId).sort((a, b) => a.id - b.id);
}
