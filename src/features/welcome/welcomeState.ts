import { useSyncExternalStore } from "react";
import { onStored, personalChanged } from "../../lib/personalChanged";

// The welcome of v0.30: asks once per device how the menu, the start and the
// theme should be. Per device because that is where those choices are kept.

const STORAGE_KEY = "boxteam.welcome.v1";
const listeners = new Set<() => void>();

function pending(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === null;
  } catch {
    // Storage off: it could not be remembered and would come back every time.
    return false;
  }
}

let open = pending();

function set(next: boolean): void {
  open = next;
  for (const fn of listeners) fn();
}

/** From Ajustes, to go through it again. */
export const openWelcome = () => set(true);

export function finishWelcome(): void {
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Closed until the app is opened again.
  }
  set(false);
  personalChanged();
}

// Answered on another device: the same person is not asked twice.
if (typeof window !== "undefined") onStored(STORAGE_KEY, () => set(pending()));

export function useWelcomeOpen(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => open,
    () => open,
  );
}
