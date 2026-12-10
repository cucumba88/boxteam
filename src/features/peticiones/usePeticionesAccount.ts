import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import { errorMessage, type PeticionesStatus } from "./types";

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
  /** Checks that there is a request server at `url` (not saved yet). */
  testServer: (url: string) => Promise<string>;
}

/** The caller's request-server account. The token never reaches the
 *  frontend: BoxTeam's backend keeps it and makes every call. */
export function usePeticionesAccount(): UsePeticionesAccountReturn {
  const [status, setStatus] = useState<PeticionesStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      setStatus(await call<PeticionesStatus>("get_peticiones_status"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
    return () => window.removeEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
  }, [refresh]);

  const connect = useCallback(async (username: string, password: string) => {
    setBusy(true);
    setError("");
    try {
      setStatus(
        await call<PeticionesStatus>("connect_peticiones", { username, password }),
      );
      announce();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await call("disconnect_peticiones");
      announce();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const testServer = useCallback(
    (url: string) => call<string>("test_peticiones_server", { url }),
    [],
  );

  return { status, loading, busy, error, refresh, connect, disconnect, testServer };
}

/** Lets the tab report a session that ended on the server. */
export function announcePeticionesAccountChange(): void {
  announce();
}
