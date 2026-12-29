import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../lib/AuthContext";
import { onBackendChange } from "../../lib/backendEvents";
import { call, isTauri } from "../../lib/transport";
import { errorMessage, type PeticionQuality } from "./types";

/** Asking through an admin's account, for the users of this install. Only in web mode: the desktop app has no users. */
export const HOUSEHOLD_EVENT = "boxteam:household";

/** "off" = with their own Telegram; the others ask in the admin's name. */
export type HouseholdMode = "off" | "approval" | "direct";

export interface HouseholdPermission {
  user_id: number;
  mode: HouseholdMode;
  /** Email of the admin in whose name they ask; "" when there is none. */
  granted_by: string;
  /** false: that admin has no account connected, so nothing can be asked. */
  connected: boolean;
}

/** An ask that waits for an admin's yes. */
export interface WaitingPeticion {
  id: number;
  account_id: number;
  /** Email of whoever asks. */
  who: string;
  media_type: "movie" | "tv";
  tmdb_id: number;
  season: number | null;
  title: string;
  year: number | null;
  poster_path: string | null;
  quality: PeticionQuality | null;
  note: string | null;
  /** Unix seconds. */
  created_at: number;
}

/** "marta@example.com" → "marta". */
export function shortName(email: string): string {
  return email.split("@")[0] || email;
}

/** How a new user asks when nobody chooses: as the backend does. */
export function defaultMode(role: string): HouseholdMode {
  return role === "admin" ? "off" : "approval";
}

/** Mounted once: every open view hears that an ask or a permission changed. */
export function useHouseholdEvents(): void {
  useEffect(() => {
    if (isTauri()) return;
    return onBackendChange("household:changed", () => window.dispatchEvent(new Event(HOUSEHOLD_EVENT)));
  }, []);
}

/** Who can say yes: an admin of this install. */
export function useIsHouseholdAdmin(): boolean {
  const { user } = useAuth();
  return !isTauri() && !!user && user.role === "admin";
}

export interface UseWaitingReturn {
  waiting: WaitingPeticion[];
  /** The one being answered. */
  busyId: number | null;
  /** Why the last answer failed, and on which one. */
  failed: { id: number; message: string } | null;
  /** Resolves to whether it was answered. */
  answer: (id: number, approve: boolean, reason?: string) => Promise<boolean>;
}

export function useWaitingPeticiones(): UseWaitingReturn {
  const [waiting, setWaiting] = useState<WaitingPeticion[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [failed, setFailed] = useState<UseWaitingReturn["failed"]>(null);

  const reload = useCallback(async () => {
    try {
      setWaiting(await call<WaitingPeticion[]>("list_waiting_peticiones"));
    } catch (e) {
      // The list of requests below shows what is wrong.
      console.error("[peticiones] waiting failed:", errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(HOUSEHOLD_EVENT, onChange);
    return () => window.removeEventListener(HOUSEHOLD_EVENT, onChange);
  }, [reload]);

  const answer = useCallback(
    async (id: number, approve: boolean, reason?: string) => {
      setBusyId(id);
      setFailed(null);
      try {
        await call("answer_waiting_peticion", { id, approve, reason: reason?.trim() || null });
        setWaiting((prev) => prev.filter((w) => w.id !== id));
        return true;
      } catch (e) {
        setFailed({ id, message: errorMessage(e) });
        void reload();
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [reload],
  );

  return { waiting, busyId, failed, answer };
}
