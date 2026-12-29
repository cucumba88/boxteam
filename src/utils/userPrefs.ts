import { useEffect, useState } from "react";
import { personalChanged } from "../lib/personalChanged";
import { DEFAULT_HOME, homeOf, type HomePrefs } from "../features/home/homeBlocks";
import { GENRE_MAP } from "./genres";
import { PROVIDER_BY_ID } from "./providers";
import type { SortableTab, TabId } from "./tabs";

export type SortKey =
  | "release-desc"
  | "added-desc"
  | "rating-desc"
  | "title-asc"
  | "year-desc";

export const POSTER_SIZES = ["small", "medium", "large"] as const;
export type PosterSize = (typeof POSTER_SIZES)[number];

/** The app's colour; `index.css` has the values. */
export const ACCENTS = ["violet", "blue", "teal", "green", "orange", "pink"] as const;
export type Accent = (typeof ACCENTS)[number];

/** What goes under a poster; all off = only the cover. */
export interface PosterInfo {
  title: boolean;
  year: boolean;
  rating: boolean;
  /** Size and languages: only where they fit. */
  extra: boolean;
}

/** Descubrir starts with these. TMDB ids (genres as films have them). */
export interface Tastes {
  genres: number[];
  platforms: number[];
}

/** Kinds of the library, as `media_type` names them. */
export const LIBRARY_KINDS = ["movie", "classic", "tv", "classic_tv", "documentary"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** Left out of Biblioteca and Descubrir; searching still finds them. */
export interface Excluded {
  genres: number[];
  kinds: LibraryKind[];
}

export interface UserPrefs {
  defaultTab: TabId;
  defaultSort: Record<SortableTab, SortKey>;
  defaultMovieView: "grouped" | "files";
  defaultTvView: "shows" | "episodes";
  /** Trailer button on detail pages; off = no trailer lookups at all. */
  showTrailers: boolean;
  posterSize: PosterSize;
  posterInfo: PosterInfo;
  accent: Accent;
  tastes: Tastes;
  excluded: Excluded;
  /** Descubrir without the titles that are already in the library. */
  hideOwned: boolean;
  /** What «Inicio» shows. */
  home: HomePrefs;
  /** Titles they said they already have ("movie:5"): Estadísticas doesn't
   *  offer them again. The oldest go first past `MAX_HAVE`. */
  have: string[];
}

export const MAX_HAVE = 300;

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
  posterSize: "medium",
  posterInfo: { title: true, year: true, rating: true, extra: true },
  accent: "violet",
  tastes: { genres: [], platforms: [] },
  excluded: { genres: [], kinds: [] },
  hideOwned: false,
  home: DEFAULT_HOME,
  have: [],
};

const STORAGE_KEY = "boxteam.prefs.v1";

const VALID_TABS: TabId[] = [
  "home",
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

function oneOf<T extends string>(options: readonly T[], value: unknown, fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

function posterInfo(raw: unknown): PosterInfo {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Partial<PosterInfo>;
  const on = (key: keyof PosterInfo) => stored[key] !== false;
  return { title: on("title"), year: on("year"), rating: on("rating"), extra: on("extra") };
}

function idsOf(raw: unknown, known: (id: number) => boolean): number[] {
  return Array.isArray(raw) ? raw.filter((id): id is number => typeof id === "number" && known(id)) : [];
}

function titleKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const keys = raw.filter((key): key is string => typeof key === "string" && /^(movie|tv):\d{1,12}$/.test(key));
  return [...new Set(keys)].slice(-MAX_HAVE);
}

/** Never all of them: that would leave an empty library. */
function kindsOf(value: unknown): LibraryKind[] {
  const kinds = Array.isArray(value) ? LIBRARY_KINDS.filter((kind) => value.includes(kind)) : [];
  return kinds.length < LIBRARY_KINDS.length ? kinds : [];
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
      posterSize: oneOf(POSTER_SIZES, parsed.posterSize, DEFAULT_PREFS.posterSize),
      posterInfo: posterInfo(parsed.posterInfo),
      accent: oneOf(ACCENTS, parsed.accent, DEFAULT_PREFS.accent),
      tastes: {
        genres: idsOf(parsed.tastes?.genres, (id) => id in GENRE_MAP),
        platforms: idsOf(parsed.tastes?.platforms, (id) => PROVIDER_BY_ID.has(id)),
      },
      excluded: {
        genres: idsOf(parsed.excluded?.genres, (id) => id in GENRE_MAP),
        kinds: kindsOf(parsed.excluded?.kinds),
      },
      hideOwned: parsed.hideOwned === true,
      home: homeOf(parsed.home),
      have: titleKeys(parsed.have),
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
    personalChanged();
  } catch {
    // ignore quota / unavailable storage
  }
  return next;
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
export const LANGUAGE_KEY = "boxteam.language";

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
    personalChanged();
  } catch {
    // ignore quota / unavailable storage
  }
}
