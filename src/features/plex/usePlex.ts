import { useCallback, useEffect, useRef, useState } from "react";
import { onBackendChange } from "../../lib/backendEvents";
import { call } from "../../lib/transport";
import { errorMessage } from "../peticiones/types";
import type { PlexLogin, PlexLoginState, PlexOptions, PlexStatus, PlexTitle } from "./types";

const LOGIN_POLL_MS = 2000;
const CHANGED = "plex:changed";

/** Tells the other mounted hooks; the backend tells the other windows. */
const ACCOUNT_EVENT = "boxteam:plex-account";
const announce = () => window.dispatchEvent(new Event(ACCOUNT_EVENT));

function onPlexChange(reload: () => void): () => void {
  const stop = onBackendChange(CHANGED, reload);
  window.addEventListener(ACCOUNT_EVENT, reload);
  return () => {
    stop();
    window.removeEventListener(ACCOUNT_EVENT, reload);
  };
}

/** The caller's Plex account. Its session never reaches the frontend. */
export function usePlexStatus(): PlexStatus | null {
  const [status, setStatus] = useState<PlexStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const reload = () => {
      call<PlexStatus>("get_plex_account")
        .then((s) => alive && setStatus(s))
        .catch((e: unknown) => console.error("[plex] account failed:", errorMessage(e)));
    };
    reload();
    const stop = onPlexChange(reload);
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return status;
}

export interface UsePlexAccountReturn {
  status: PlexStatus | null;
  busy: boolean;
  error: string;
  /** A sign-in waiting for the person at Plex. */
  login: PlexLogin | null;
  /** The address to sign in at, or null if it couldn't start. */
  connect: () => Promise<string | null>;
  cancel: () => void;
  disconnect: () => Promise<void>;
  /** False if it couldn't be saved. */
  setOptions: (options: PlexOptions) => Promise<boolean>;
}

export function usePlexAccount(expiredText: string): UsePlexAccountReturn {
  const status = usePlexStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [login, setLogin] = useState<PlexLogin | null>(null);

  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError("");
    try {
      return await work();
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const connect = useCallback(async () => {
    const started = await run(() => call<PlexLogin>("start_plex_login"));
    setLogin(started);
    return started?.url ?? null;
  }, [run]);

  // Signing in happens at Plex: notice it here without a button.
  useEffect(() => {
    if (!login) return;
    let alive = true;
    let checking = false;
    const timer = window.setInterval(() => {
      if (checking) return;
      checking = true;
      call<PlexLoginState>("poll_plex_login")
        .then((state) => {
          if (!alive || state === "waiting") return;
          alive = false;
          setLogin(null);
          if (state === "ok") announce();
          else setError(expiredText);
        })
        // Without network for a moment: the next try may get through.
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    }, LOGIN_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [login, expiredText]);

  const disconnect = useCallback(async () => {
    await run(() => call<void>("disconnect_plex"));
    announce();
  }, [run]);

  const setOptions = useCallback(
    async (options: PlexOptions) => {
      const saved = await run(() => call<PlexStatus>("set_plex_options", { ...options }));
      announce();
      return saved != null;
    },
    [run],
  );

  return { status, busy, error, login, connect, cancel: () => setLogin(null), disconnect, setOptions };
}

export interface UsePlexTitlesReturn {
  /** The first answer has arrived, or failed. */
  loaded: boolean;
  titles: PlexTitle[];
  /** Chosen or let go: one, or without `id` all that were there on connecting. */
  answer: (id?: number) => Promise<void>;
  /** First season on air the library has nothing of; null if unknown. */
  missingSeason: (tmdbId: number) => Promise<number | null>;
}

/** What the Plex list left to choose. `onChange` runs when it changes. */
export function usePlexTitles(onChange: () => void): UsePlexTitlesReturn {
  const [titles, setTitles] = useState<PlexTitle[]>([]);
  const [loaded, setLoaded] = useState(false);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  const reload = useCallback(async () => {
    try {
      setTitles(await call<PlexTitle[]>("list_plex_titles"));
    } catch (e) {
      console.error("[plex] titles failed:", errorMessage(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void reload();
    return onPlexChange(() => {
      void reload();
      changed.current();
    });
  }, [reload]);

  const answer = useCallback(
    async (id?: number) => {
      await call<void>("answer_plex_title", { id: id ?? null });
      await reload();
    },
    [reload],
  );

  const missingSeason = useCallback(
    (tmdbId: number) => call<number | null>("plex_missing_season", { tmdbId }).catch(() => null),
    [],
  );

  return { titles, loaded, answer, missingSeason };
}
