/** What each person can make their own, and is the same on all their devices.
 *  Mirrors `KEYS` in `src-tauri/src/personal.rs`. */
export const PERSONAL_KEYS = [
  "boxteam.prefs.v1",
  "boxteam.menu.v1",
  "boxteam.welcome.v1",
  "boxteam.language",
  "boxteam-theme",
  "boxteam-all-view",
  "boxteam_mark_4k_posters",
] as const;

export const PERSONAL_CHANGED = "boxteam-personal-changed";

/** Call after storing one of them: `personalSync` takes it to the account. */
export function personalChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PERSONAL_CHANGED));
}

/** Runs when another tab or device changed `key`. Returns the clean-up. */
export function onStored(key: string, changed: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === key) changed();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
