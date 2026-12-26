import { useEffect, useState } from "react";
import type { SortableTab, TabId } from "./tabs";

export type SortKey =
  | "release-desc"
  | "added-desc"
  | "rating-desc"
  | "title-asc"
  | "year-desc";

export interface UserPrefs {
  defaultTab: TabId;
  defaultSort: Record<SortableTab, SortKey>;
  defaultMovieView: "grouped" | "files";
  defaultTvView: "shows" | "episodes";
  /** Trailer button on detail pages; off = no trailer lookups at all. */
  showTrailers: boolean;
}

export const DEFAULT_PREFS: UserPrefs = {
  defaultTab: "all",
  defaultSort: {
    all: "added-desc",
    movie: "added-desc",
    classic: "added-desc",
    tv: "added-desc",
    classic_tv: "added-desc",
    documentary: "added-desc",
    watchlist: "added-desc",
  },
  defaultMovieView: "grouped",
  defaultTvView: "shows",
  showTrailers: true,
};

const STORAGE_KEY = "boxteam.prefs.v1";

const VALID_TABS: TabId[] = [
  "all",
  "movie",
  "classic",
  "tv",
  "classic_tv",
  "documentary",
  "discover",
  "downloads",
  "watchlist",
  "peticiones",
  "stats",
  "lists",
  "uploads",
];

const VALID_SORTS: SortKey[] = [
  "release-desc",
  "added-desc",
  "rating-desc",
  "title-asc",
  "year-desc",
];

function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && VALID_SORTS.includes(value as SortKey);
}

function isTabId(value: unknown): value is TabId {
  return typeof value === "string" && VALID_TABS.includes(value as TabId);
}

export function readPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPrefs> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULT_PREFS;
    const storedSort = (parsed.defaultSort ?? {}) as Partial<
      Record<SortableTab, SortKey>
    >;
    const mergedSort: Record<SortableTab, SortKey> = {
      all: isSortKey(storedSort.all)
        ? storedSort.all
        : DEFAULT_PREFS.defaultSort.all,
      movie: isSortKey(storedSort.movie)
        ? storedSort.movie
        : DEFAULT_PREFS.defaultSort.movie,
      classic: isSortKey(storedSort.classic)
        ? storedSort.classic
        : DEFAULT_PREFS.defaultSort.classic,
      tv: isSortKey(storedSort.tv)
        ? storedSort.tv
        : DEFAULT_PREFS.defaultSort.tv,
      classic_tv: isSortKey(storedSort.classic_tv)
        ? storedSort.classic_tv
        : DEFAULT_PREFS.defaultSort.classic_tv,
      documentary: isSortKey(storedSort.documentary)
        ? storedSort.documentary
        : DEFAULT_PREFS.defaultSort.documentary,
      watchlist: isSortKey(storedSort.watchlist)
        ? storedSort.watchlist
        : DEFAULT_PREFS.defaultSort.watchlist,
    };
    return {
      defaultTab: isTabId(parsed.defaultTab)
        ? parsed.defaultTab
        : DEFAULT_PREFS.defaultTab,
      defaultSort: mergedSort,
      defaultMovieView:
        parsed.defaultMovieView === "files" ||
        parsed.defaultMovieView === "grouped"
          ? parsed.defaultMovieView
          : DEFAULT_PREFS.defaultMovieView,
      defaultTvView:
        parsed.defaultTvView === "episodes" ||
        parsed.defaultTvView === "shows"
          ? parsed.defaultTvView
          : DEFAULT_PREFS.defaultTvView,
      showTrailers:
        typeof parsed.showTrailers === "boolean"
          ? parsed.showTrailers
          : DEFAULT_PREFS.showTrailers,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writePrefs(patch: Partial<UserPrefs>): UserPrefs {
  const current = readPrefs();
  const next: UserPrefs = {
    ...current,
    ...patch,
    defaultSort: {
      ...current.defaultSort,
      ...(patch.defaultSort ?? {}),
    },
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    // Notify same-tab listeners — the `storage` event only fires cross-tab.
    window.dispatchEvent(new Event("boxteam-prefs-changed"));
  } catch {
    // ignore quota / unavailable storage
  }
  return next;
}

export function resetPrefs(): UserPrefs {
  try {
    localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event("boxteam-prefs-changed"));
  } catch {
    // ignore
  }
  return DEFAULT_PREFS;
}

export function usePrefs(): UserPrefs {
  const [prefs, setPrefs] = useState<UserPrefs>(() => readPrefs());
  useEffect(() => {
    const onChange = () => setPrefs(readPrefs());
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setPrefs(readPrefs());
    };
    window.addEventListener("boxteam-prefs-changed", onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("boxteam-prefs-changed", onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return prefs;
}

// ── Interface language (ES/EN switch) ───────────────────────────────────
// Kept per browser, apart from the server-wide `default_language` in
// Settings, which only applies until the user picks a language here.
const LANGUAGE_KEY = "boxteam.language";

export function readLanguagePref(): "es" | "en" | null {
  try {
    const value = localStorage.getItem(LANGUAGE_KEY);
    return value === "es" || value === "en" ? value : null;
  } catch {
    return null;
  }
}

export function writeLanguagePref(language: "es" | "en"): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // ignore quota / unavailable storage
  }
}
