import { forgetAnswers } from "../../lib/lastAnswers";
import { useCallback, useEffect, useMemo, useState } from "react";
import { call } from "../../lib/transport";
import { FTP_CONFIG_SAVED_EVENT } from "../../components/FtpPermissionsPanel";
import { forgetPostponed, postpone } from "./telegramPrompt";
import { HOUSEHOLD_EVENT } from "./household";
import { connectedLinks, errorMessage, ownLinks, type PeticionesStatus } from "./types";

export const PETICIONES_ACCOUNT_EVENT = "boxteam:peticiones-account";

/** Tells every mounted hook (tab, Settings) that the link changed. */
function announce(): void {
  window.dispatchEvent(new Event(PETICIONES_ACCOUNT_EVENT));
}

export interface UsePeticionesAccountReturn {
  status: PeticionesStatus | null;
  loading: boolean;
  busy: boolean;
  error: string;
  refresh: () => Promise<void>;
  connect: (username: string, password: string) => Promise<boolean>;
  disconnect: () => Promise<void>;
}

/** The caller's request-server account on one FTP account. The token never reaches the
 *  frontend: BoxTeam's backend keeps it and makes every call. */
export function usePeticionesAccount(accountId: number): UsePeticionesAccountReturn {
  const [status, setStatus] = useState<PeticionesStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      setStatus(await call<PeticionesStatus>("get_peticiones_status", { accountId }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    const events = [PETICIONES_ACCOUNT_EVENT, FTP_CONFIG_SAVED_EVENT, HOUSEHOLD_EVENT];
    for (const name of events) window.addEventListener(name, onChange);
    return () => {
      for (const name of events) window.removeEventListener(name, onChange);
    };
  }, [refresh]);

  const signIn = useCallback(async (login: () => Promise<PeticionesStatus>) => {
    setBusy(true);
    setError("");
    try {
      setStatus(await login());
      forgetPostponed(accountId);
      announce();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, [accountId]);

  const connect = useCallback(
    (username: string, password: string) =>
      signIn(() => call<PeticionesStatus>("connect_peticiones", { accountId, username, password })),
    [signIn, accountId],
  );
  const disconnect = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await call("disconnect_peticiones", { accountId });
      postpone(accountId);
      announce();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [accountId]);

  return { status, loading, busy, error, refresh, connect, disconnect };
}

export interface UsePeticionesLinksReturn {
  /** The link of every FTP account that has a request server. */
  links: PeticionesStatus[];
  /** FTP accounts to take requests from. Same array while they don't change. */
  connected: number[];
  /** Of those, the ones with an account of their own (see `ownLinks`). */
  own: number[];
  /** Until they are read for the first time, failures included. */
  loading: boolean;
  /** Why they could not be read; "" once they are. */
  failed: string;
  refresh: () => void;
}

/** Their FTP accounts, as the same array while they don't change. */
function useIds(links: PeticionesStatus[]): number[] {
  const key = links.map((l) => l.account_id).join(",");
  return useMemo(() => (key ? key.split(",").map(Number) : []), [key]);
}

/** The caller's accounts on every FTP, for the screens that show them all. */
export function usePeticionesLinks(): UsePeticionesLinksReturn {
  const [links, setLinks] = useState<PeticionesStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const again = useCallback(() => {
    setFailed("");
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      call<PeticionesStatus[]>("list_peticiones_accounts")
        .then((list) => {
          if (!alive) return;
          setLinks(list);
          setFailed("");
          setLoading(false);
        })
        .catch((e: unknown) => {
          console.error("[peticiones] accounts failed:", errorMessage(e));
          if (alive) setFailed(errorMessage(e));
        });
    };
    refresh();
    const events = [PETICIONES_ACCOUNT_EVENT, FTP_CONFIG_SAVED_EVENT, HOUSEHOLD_EVENT];
    for (const name of events) window.addEventListener(name, refresh);
    return () => {
      alive = false;
      for (const name of events) window.removeEventListener(name, refresh);
    };
  }, [attempt]);

  const connected = useIds(connectedLinks(links));
  const own = useIds(ownLinks(links));
  // Tries again by itself: the menu depends on it.
  useEffect(() => {
    if (!loading || !failed) return;
    const timer = window.setTimeout(() => setAttempt((n) => n + 1), 10_000);
    return () => window.clearTimeout(timer);
  }, [loading, failed, attempt]);
  return { links, connected, own, loading, failed: loading ? failed : "", refresh: again };
}

/** Lets the tab report a session that ended on the server. */
export function announcePeticionesAccountChange(): void {
  forgetAnswers();
  announce();
}
