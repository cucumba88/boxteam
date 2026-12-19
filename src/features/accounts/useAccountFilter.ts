import { useCallback, useState } from "react";
import type { FtpAccountSummary } from "./types";

const STORAGE_KEY = "boxteam:account-filter";

function stored(): number | null {
  try {
    const id = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/** The account the library is narrowed to (null = all). Remembered on this
 *  device; ignored when that account is gone or there is only one. */
export function useAccountFilter(accounts: FtpAccountSummary[]) {
  const [selected, setSelected] = useState<number | null>(stored);
  const select = useCallback((id: number | null) => {
    setSelected(id);
    try {
      if (id == null) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, String(id));
    } catch {
      // Blocked storage: the choice lasts until the app closes.
    }
  }, []);
  const valid = accounts.length > 1 && accounts.some((a) => a.id === selected);
  return [valid ? selected : null, select] as const;
}
