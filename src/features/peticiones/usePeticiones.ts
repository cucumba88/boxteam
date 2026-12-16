import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import type { TmdbSeason } from "../watchlist/types";
import { announcePeticionesAccountChange } from "./usePeticionesAccount";
import { announceOpenCount } from "./usePeticionesOpenCount";
import { pushToast } from "../../components/Toaster";
import { setPeticionAutodl } from "./autodl";
import {
  errorMessage,
  filterRequests,
  type AskResult,
  type Peticion,
  type PeticionStatus,
  type PeticionWish,
  type PeticionesSort,
} from "./types";


/** How often an open Peticiones tab reloads the list. */
const REFRESH_MS = 60_000;
export interface TmdbSearchResult {
  id: number;
  title: string;
  title_en?: string;
  release_date?: string;
  poster_path?: string;
  vote_average?: number;
  media_type?: "movie" | "tv";
}

export interface UsePeticionesReturn {
  /** Every request, in the chosen order (open ones first). */
  requests: Peticion[];
  loading: boolean;
  /** False until the first list arrives: there is nothing to count yet. */
  loaded: boolean;
  error: string;
  clearError: () => void;
  /** Id of the request an action is running on. */
  busyId: number | null;
  refresh: () => Promise<void>;
  ask: (mediaType: "movie" | "tv", tmdbId: number, season: number | null, wish: PeticionWish) => Promise<AskResult>;
  /** Votes it, or changes the quality and note of the vote already there. */
  vote: (r: Peticion, wish: PeticionWish) => Promise<AskResult | null>;
  unvote: (r: Peticion) => Promise<void>;
  setStatus: (r: Peticion, status: PeticionStatus, reason?: string) => Promise<boolean>;
  /** Staff: sets (or with "" clears) the note everyone sees. */
  setNote: (r: Peticion, note: string) => Promise<boolean>;
  search: (query: string, mediaType: "movie" | "tv") => Promise<TmdbSearchResult[]>;
  seasons: (tmdbId: number) => Promise<TmdbSeason[]>;
}

/** Every request of the linked server, in one order. The tabs (open, my votes,
 * all) are filtered from this list, so each one's count is known up front. */
export function usePeticiones(
  enabled: boolean,
  sort: PeticionesSort = "votes",
): UsePeticionesReturn {
  const [requests, setRequests] = useState<Peticion[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const latest = useRef(0);

  /** An ended session drops the link on the backend: tell Settings. */
  const fail = useCallback((e: unknown) => {
    const message = errorMessage(e);
    setError(message);
    if (message.includes("Ajustes")) announcePeticionesAccountChange();
    return message;
  }, []);

  const clearError = useCallback(() => setError(""), []);

  const refresh = useCallback(async () => {
    if (!enabled) {
      setRequests([]);
      setLoaded(false);
      setLoading(false);
      return;
    }
    const id = ++latest.current;
    setLoading(true);
    try {
      const list = await call<Peticion[]>("list_peticiones", { filter: "all", sort });
      if (id !== latest.current) return;
      setRequests(list);
      setLoaded(true);
      setError("");
    } catch (e) {
      if (id === latest.current) fail(e);
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [enabled, sort, fail]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The navigation menu shows how many are open.
  useEffect(() => {
    if (loaded) announceOpenCount(filterRequests(requests, "open").length);
  }, [loaded, requests]);

  // Keep the list current while the tab is open: every minute when the
  // page is visible, and right away when the window comes back.
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled, refresh]);

  const replace = useCallback((updated: Peticion) => {
    setRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  }, []);

  const ask = useCallback(
    async (mediaType: "movie" | "tv", tmdbId: number, season: number | null, wish: PeticionWish) => {
      const result = await call<AskResult>("ask_peticion", {
        mediaType,
        tmdbId,
        season,
        quality: wish.quality,
        note: wish.note,
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const vote = useCallback(
    async (r: Peticion, wish: PeticionWish) => {
      setBusyId(r.id);
      try {
        const result = await call<AskResult>("ask_peticion", {
          mediaType: r.media_type,
          tmdbId: r.tmdb_id,
          season: r.season,
          quality: wish.quality,
          note: wish.note,
        });
        replace(result.request);
        return result;
      } catch (e) {
        fail(e);
        return null;
      } finally {
        setBusyId(null);
      }
    },
    [replace, fail],
  );

  const unvote = useCallback(
    async (r: Peticion) => {
      setBusyId(r.id);
      try {
        const outcome = await call<string>("unvote_peticion", { id: r.id });
        if (outcome === "request_deleted") {
          setRequests((prev) => prev.filter((x) => x.id !== r.id));
          // A withdrawn request will never be uploaded: drop its mark too.
          void setPeticionAutodl(r, false).catch(() => undefined);
          pushToast({ kind: "info", title: "Petición retirada", subject: r.title });
        } else {
          // Who is left in each quality comes from the server.
          await refresh();
        }
      } catch (e) {
        fail(e);
      } finally {
        setBusyId(null);
      }
    },
    [refresh, fail],
  );

  const setStatus = useCallback(
    async (r: Peticion, status: PeticionStatus, reason?: string) => {
      setBusyId(r.id);
      try {
        const updated = await call<Peticion>("set_peticion_status", {
          id: r.id,
          status,
          reason: reason ?? null,
        });
        replace(updated);
        return true;
      } catch (e) {
        fail(e);
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [replace, fail],
  );

  const setNote = useCallback(
    async (r: Peticion, note: string) => {
      setBusyId(r.id);
      try {
        const updated = await call<Peticion>("set_peticion_note", { id: r.id, note });
        replace(updated);
        return true;
      } catch (e) {
        fail(e);
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [replace, fail],
  );

  const search = useCallback(
    (query: string, mediaType: "movie" | "tv") =>
      call<TmdbSearchResult[]>("search_tmdb", { query, mediaType }),
    [],
  );

  const seasons = useCallback(
    (tmdbId: number) => call<TmdbSeason[]>("get_tv_seasons", { tmdbId }),
    [],
  );

  return { requests, loading, loaded, error, clearError, busyId, refresh, ask, vote, unvote, setStatus, setNote, search, seasons };
}
