import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import type { PeticionesProfile } from "./types";
import { PETICIONES_ACCOUNT_EVENT } from "./usePeticionesAccount";

/** FTP account → the caller's account there, as its server sees it now. */
export type PeticionesProfiles = ReadonlyMap<number, PeticionesProfile>;

/** The linked accounts as the request servers see them now (Telegram,
 *  approval). One is missing until it answers; an error leaves its last answer. */
export function usePeticionesProfiles(accounts: number[]): PeticionesProfiles {
  const [profiles, setProfiles] = useState<PeticionesProfiles>(new Map());

  const refresh = useCallback(() => {
    for (const accountId of accounts) {
      call<PeticionesProfile>("get_peticiones_profile", { accountId })
        .then((profile) => setProfiles((prev) => new Map(prev).set(accountId, profile)))
        .catch(() => {
          /* the list and Settings already say what is wrong */
        });
    }
  }, [accounts]);

  useEffect(() => {
    setProfiles((prev) => new Map([...prev].filter(([id]) => accounts.includes(id))));
    if (accounts.length === 0) return;
    refresh();
    // Coming back from Telegram, or from the admin's OK.
    const onFocus = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener(PETICIONES_ACCOUNT_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(PETICIONES_ACCOUNT_EVENT, refresh);
    };
  }, [accounts, refresh]);

  return profiles;
}
