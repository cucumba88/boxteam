import { useCallback, useEffect, useMemo, useState } from "react";
import { call } from "../../lib/transport";
import { FTP_CONFIG_SAVED_EVENT } from "../../components/FtpPermissionsPanel";
import { forgetPostponed } from "./telegramPrompt";
import { connectedLinks, errorMessage, type PeticionesStatus } from "./types";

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
  /** Signs in with the FTP this BoxTeam uses (desktop only). */
  connectFtp: () => Promise<boolean>;
  disconnect: () => Promise<void>;
  /** Checks that there is a request server at `url` (not saved yet). */
  testServer: (url: string) => Promise<string>;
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
    window.addEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
    return () => window.removeEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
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
  const connectFtp = useCallback(
    () => signIn(() => call<PeticionesStatus>("connect_peticiones_ftp", { accountId })),
    [signIn, accountId],
  );

  const disconnect = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await call("disconnect_peticiones", { accountId });
      announce();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [accountId]);

  const testServer = useCallback(
    (url: string) => call<string>("test_peticiones_server", { url }),
    [],
  );

  return { status, loading, busy, error, refresh, connect, connectFtp, disconnect, testServer };
}

export interface UsePeticionesLinksReturn {
  /** The link of every FTP account that has a request server. */
  links: PeticionesStatus[];
  /** FTP accounts to take requests from. Same array while they don't change. */
  connected: number[];
  loading: boolean;
}

/** The caller's accounts on every FTP, for the screens that show them all. */
export function usePeticionesLinks(): UsePeticionesLinksReturn {
  const [links, setLinks] = useState<PeticionesStatus[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      call<PeticionesStatus[]>("list_peticiones_accounts")
        .then((list) => {
          if (alive) setLinks(list);
        })
        .catch((e: unknown) => console.error("[peticiones] accounts failed:", errorMessage(e)))
        .finally(() => {
          if (alive) setLoading(false);
        });
    };
    refresh();
    const events = [PETICIONES_ACCOUNT_EVENT, FTP_CONFIG_SAVED_EVENT];
    for (const name of events) window.addEventListener(name, refresh);
    return () => {
      alive = false;
      for (const name of events) window.removeEventListener(name, refresh);
    };
  }, []);

  const key = connectedLinks(links)
    .map((l) => l.account_id)
    .join(",");
  const connected = useMemo(() => (key ? key.split(",").map(Number) : []), [key]);
  return { links, connected, loading };
}

/** Lets the tab report a session that ended on the server. */
export function announcePeticionesAccountChange(): void {
  announce();
}
