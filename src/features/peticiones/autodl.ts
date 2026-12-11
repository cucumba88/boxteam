import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import { errorMessage, type Peticion } from "./types";

/** The ask modal's switch remembers its last value: that is the default
 *  for the next request. */
const DEFAULT_KEY = "boxteam.peticiones.autodl";
/** Fired after a change so every open view reloads the marked ids. */
const CHANGED_EVENT = "boxteam:peticion-autodl";

export function savedAutodlDefault(): boolean {
  try {
    return localStorage.getItem(DEFAULT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveAutodlDefault(on: boolean): void {
  try {
    localStorage.setItem(DEFAULT_KEY, on ? "1" : "0");
  } catch {
    /* storage off */
  }
}

/** A rejected request will never be uploaded: nothing to wait for. */
export function canAutodl(r: Pick<Peticion, "status">): boolean {
  return r.status !== "rejected";
}

/** Marks or unmarks a request to download by itself once it is on the FTP. */
export async function setPeticionAutodl(r: Peticion, enabled: boolean): Promise<void> {
  await call("set_peticion_autodl", {
    id: r.id,
    mediaType: r.media_type,
    tmdbId: r.tmdb_id,
    season: r.media_type === "tv" ? r.season : null,
    title: r.title,
    enabled,
  });
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export interface UsePeticionAutodlReturn {
  /** Ids of the requests marked to download by themselves. */
  ids: Set<number>;
  toggle: (r: Peticion) => Promise<boolean>;
  /** Id being changed. */
  busyId: number | null;
  error: string;
}

export function usePeticionAutodl(enabled: boolean): UsePeticionAutodlReturn {
  const [ids, setIds] = useState<Set<number>>(new Set());
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!enabled) {
      setIds(new Set());
      return;
    }
    try {
      const list = await call<number[]>("list_peticion_autodl");
      setIds(new Set(list));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [enabled]);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, [load]);

  const toggle = useCallback(
    async (r: Peticion) => {
      const next = !ids.has(r.id);
      setBusyId(r.id);
      setError("");
      try {
        await setPeticionAutodl(r, next);
        setIds((prev) => {
          const s = new Set(prev);
          if (next) s.add(r.id);
          else s.delete(r.id);
          return s;
        });
        return next;
      } catch (e) {
        setError(errorMessage(e));
        throw e;
      } finally {
        setBusyId(null);
      }
    },
    [ids],
  );

  return { ids, toggle, busyId, error };
}
