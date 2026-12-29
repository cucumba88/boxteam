import { keepAnswer, lastAnswer } from "../../lib/lastAnswers";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import type { TmdbSeason } from "../watchlist/types";
import { announcePeticionesAccountChange } from "./usePeticionesAccount";
import { announceOpenCount } from "./usePeticionesOpenCount";
import { pushToast } from "../../components/Toaster";
import { refreshFtpAccounts } from "../accounts/accountsStore";
import { setPeticionAutodl } from "./autodl";
import { HOUSEHOLD_EVENT } from "./household";
import {
  errorMessage,
  filterRequests,
  mergeRequests,
  requestKey,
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
  /** `requestKey` of the request an action is running on. */
  busyKey: string | null;
  refresh: () => Promise<void>;
  /** `accountId`: the FTP account to ask through. */
  ask: (accountId: number, mediaType: "movie" | "tv", tmdbId: number, season: number | null, wish: PeticionWish) => Promise<AskResult>;
  /** Votes it, or changes the quality and note of the vote already there. */
  vote: (r: Peticion, wish: PeticionWish) => Promise<AskResult | null>;
  unvote: (r: Peticion) => Promise<void>;
  setStatus: (r: Peticion, status: PeticionStatus, reason?: string) => Promise<boolean>;
  /** Staff: sets (or with "" clears) the note everyone sees. */
  setNote: (r: Peticion, note: string) => Promise<boolean>;
  search: (query: string, mediaType: "movie" | "tv") => Promise<TmdbSearchResult[]>;
  seasons: (tmdbId: number) => Promise<TmdbSeason[]>;
}

/** "Amigo: no responde": says which FTP failed when there are several. */
async function failureText(failures: { accountId: number; message: string }[], several: boolean): Promise<string> {
  if (!several) return failures[0].message;
  const names = new Map((await refreshFtpAccounts()).map((a) => [a.id, a.name]));
  return failures.map((f) => `${names.get(f.accountId) ?? "FTP"}: ${f.message}`).join(" ");
}

/** Every request of the linked servers, one per FTP account, in one order. The tabs (open, my votes,
 * all) are filtered from this list, so each one's count is known up front. */
export function usePeticiones(
  accounts: number[],
  sort: PeticionesSort = "votes",
): UsePeticionesReturn {
  const enabled = accounts.length > 0;
  const key = `requests:${accounts.join()}:${sort}`;
  const [requests, setRequests] = useState<Peticion[]>(() => lastAnswer<Peticion[]>(key) ?? []);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(() => lastAnswer(key) !== undefined);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** Last list of each account, to keep showing the one that fails. */
  const lists = useRef(new Map<number, Peticion[]>());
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
    const answers = await Promise.allSettled(
      accounts.map((accountId) => call<Peticion[]>("list_peticiones", { accountId, filter: "all", sort })),
    );
    if (id !== latest.current) return;
    const failures: { accountId: number; message: string }[] = [];
    answers.forEach((answer, i) => {
      if (answer.status === "fulfilled") lists.current.set(accounts[i], answer.value);
      else failures.push({ accountId: accounts[i], message: errorMessage(answer.reason) });
    });
    const known = accounts.flatMap((a) => {
      const list = lists.current.get(a);
      return list ? [list] : [];
    });
    if (known.length > 0) {
      keyLoaded.current = key;
      setRequests(mergeRequests(known, sort));
      setLoaded(true);
    }
    const text = failures.length > 0 ? await failureText(failures, accounts.length > 1) : "";
    if (id !== latest.current) return;
    if (text) fail(text);
    else setError("");
    setLoading(false);
  }, [enabled, accounts, key, sort, fail]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The navigation menu shows how many are open.
  useEffect(() => {
    if (loaded) announceOpenCount(filterRequests(requests, "open").length);
  }, [loaded, requests]);

  // Votes and other changes included. Not while these are the requests of the
  // accounts there were before.
  const keyLoaded = useRef(key);
  useEffect(() => {
    if (loaded && keyLoaded.current === key) keepAnswer(key, requests);
  }, [key, loaded, requests]);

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
    const onHousehold = () => void refresh();
    window.addEventListener(HOUSEHOLD_EVENT, onHousehold);
    return () => {
      window.removeEventListener(HOUSEHOLD_EVENT, onHousehold);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled, refresh]);

  const replace = useCallback((updated: Peticion) => {
    setRequests((prev) => prev.map((r) => (requestKey(r) === requestKey(updated) ? updated : r)));
  }, []);

  const ask = useCallback(
    async (accountId: number, mediaType: "movie" | "tv", tmdbId: number, season: number | null, wish: PeticionWish) => {
      const result = await call<AskResult>("ask_peticion", {
        accountId,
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
      setBusyKey(requestKey(r));
      try {
        const result = await call<AskResult>("ask_peticion", {
          accountId: r.account_id,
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
        setBusyKey(null);
      }
    },
    [replace, fail],
  );

  const unvote = useCallback(
    async (r: Peticion) => {
      setBusyKey(requestKey(r));
      try {
        const outcome = await call<string>("unvote_peticion", { accountId: r.account_id, id: r.id });
        if (outcome === "request_deleted") {
          setRequests((prev) => prev.filter((x) => requestKey(x) !== requestKey(r)));
          // A withdrawn request will never be uploaded: drop its mark too.
          void setPeticionAutodl(r, false).catch(() => undefined);
          pushToast({ kind: "info", title: "Petición retirada", subject: r.title });
          // Someone in the group may have asked for the same title.
          if (r.waiting) await refresh();
        } else {
          // Who is left in each quality comes from the server.
          await refresh();
        }
      } catch (e) {
        fail(e);
      } finally {
        setBusyKey(null);
      }
    },
    [refresh, fail],
  );

  const setStatus = useCallback(
    async (r: Peticion, status: PeticionStatus, reason?: string) => {
      setBusyKey(requestKey(r));
      try {
        const updated = await call<Peticion>("set_peticion_status", {
          accountId: r.account_id,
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
        setBusyKey(null);
      }
    },
    [replace, fail],
  );

  const setNote = useCallback(
    async (r: Peticion, note: string) => {
      setBusyKey(requestKey(r));
      try {
        const updated = await call<Peticion>("set_peticion_note", { accountId: r.account_id, id: r.id, note });
        replace(updated);
        return true;
      } catch (e) {
        fail(e);
        return false;
      } finally {
        setBusyKey(null);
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

  return { requests, loading, loaded, error, clearError, busyKey, refresh, ask, vote, unvote, setStatus, setNote, search, seasons };
}
