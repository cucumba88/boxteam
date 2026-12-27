import { useSyncExternalStore } from "react";
import { onStored, personalChanged } from "./personalChanged";

// ── "Marcar pósters 4K" preference ─────────────────────────────────────────
// Per device (localStorage), on by default. Same live-store approach as the
// rating order in `ratingSource.ts`: every poster re-renders as soon as the
// switch in Ajustes › Apariencia changes, without threading a prop through
// the grids.

const STORAGE_KEY = "boxteam_mark_4k_posters";
const listeners = new Set<() => void>();

function read(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

let current = read();

export function setMark4kPosters(value: boolean): void {
  if (value === current) return;
  current = value;
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
    } catch {
      // Quota or private-mode storage error — the live store is still updated.
    }
  }
  for (const fn of listeners) fn();
  personalChanged();
}

if (typeof window !== "undefined") {
  onStored(STORAGE_KEY, () => {
    current = read();
    for (const fn of listeners) fn();
  });
}

/** React hook: true when 4K posters get the gold badge. */
export function useMark4kPosters(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => current,
  );
}
