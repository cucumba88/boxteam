import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import { requestKey, type Peticion } from "./types";

/** The ask modal's switch remembers its last value: that is the default
 *  for the next request. */
const DEFAULT_KEY = "boxteam.peticiones.autodl";
/** Quality profile last chosen for an auto-download. */
const PROFILE_KEY = "boxteam.peticiones.autodl.profile";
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

export function savedAutodlProfile(): number | null {
  try {
    const n = Number(localStorage.getItem(PROFILE_KEY));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function saveAutodlProfile(id: number): void {
  try {
    localStorage.setItem(PROFILE_KEY, String(id));
  } catch {
    /* storage off */
  }
}

/** The profile to preselect: the remembered one while it exists, else the
 *  first (the backend's default too). */
export function pickProfile(ids: number[], wanted: number | null): number | null {
  if (wanted != null && ids.includes(wanted)) return wanted;
  return ids[0] ?? null;
}

/** One marked request as the backend lists it. */
export interface PeticionAutodl {
  account_id: number;
  peticion_id: number;
  profile_id: number;
}

/** A rejected request will never be uploaded: nothing to wait for. */
export function canAutodl(r: Pick<Peticion, "status">): boolean {
  return r.status !== "rejected";
}

/** Marks or unmarks a request to download by itself once it is on the FTP. */
export async function setPeticionAutodl(
  r: Peticion,
  enabled: boolean,
  profileId: number | null = null,
): Promise<void> {
  await call("set_peticion_autodl", {
    accountId: r.account_id,
    id: r.id,
    mediaType: r.media_type,
    tmdbId: r.tmdb_id,
    season: r.media_type === "tv" ? r.season : null,
    title: r.title,
    enabled,
    profileId,
  });
  if (enabled && profileId != null) saveAutodlProfile(profileId);
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export interface UsePeticionAutodlReturn {
  /** Marked requests: `requestKey` → quality profile. */
  marks: Map<string, number>;
  /** Turns it on (or changes the profile) with a profile, or off with null. */
  save: (r: Peticion, profileId: number | null) => Promise<void>;
  /** `requestKey` being changed. */
  busyKey: string | null;
}

export function usePeticionAutodl(enabled: boolean): UsePeticionAutodlReturn {
  const [marks, setMarks] = useState<Map<string, number>>(new Map());
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!enabled) {
      setMarks(new Map());
      return;
    }
    try {
      const list = await call<PeticionAutodl[]>("list_peticion_autodl");
      setMarks(new Map(list.map((m) => [requestKey({ account_id: m.account_id, id: m.peticion_id }), m.profile_id])));
    } catch {
      /* the list keeps its last value; the request list shows the error */
    }
  }, [enabled]);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, [load]);

  const save = useCallback(async (r: Peticion, profileId: number | null) => {
    setBusyKey(requestKey(r));
    try {
      await setPeticionAutodl(r, profileId != null, profileId);
      setMarks((prev) => {
        const m = new Map(prev);
        if (profileId != null) m.set(requestKey(r), profileId);
        else m.delete(requestKey(r));
        return m;
      });
    } finally {
      setBusyKey(null);
    }
  }, []);

  return { marks, save, busyKey };
}
