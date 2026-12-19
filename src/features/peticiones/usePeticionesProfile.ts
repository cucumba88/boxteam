import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import type { PeticionesProfile } from "./types";
import { PETICIONES_ACCOUNT_EVENT } from "./usePeticionesAccount";

/** The linked account as the request server sees it now (Telegram, approval).
 *  `null` until it answers; an error leaves the last answer. */
export function usePeticionesProfile(connected: boolean): PeticionesProfile | null {
  const [profile, setProfile] = useState<PeticionesProfile | null>(null);

  const refresh = useCallback(async () => {
    try {
      setProfile(await call<PeticionesProfile>("get_peticiones_profile"));
    } catch {
      /* the list and Settings already say what is wrong */
    }
  }, []);

  useEffect(() => {
    if (!connected) {
      setProfile(null);
      return;
    }
    void refresh();
    // Coming back from Telegram, or from the admin's OK.
    const onFocus = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onChange = () => void refresh();
    window.addEventListener("focus", onFocus);
    window.addEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(PETICIONES_ACCOUNT_EVENT, onChange);
    };
  }, [connected, refresh]);

  return profile;
}
