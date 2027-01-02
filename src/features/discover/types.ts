import type { Countries } from "../../utils/countries";

export type DiscoverMediaType = "movie" | "tv";
/** The Todo / Películas / Series switch. */
export type DiscoverMediaFilter = "all" | DiscoverMediaType;

/** One title of a Descubrir row, as `get_discover` returns it. */
export interface DiscoverItem {
  id: number;
  media_type: DiscoverMediaType;
  title: string;
  original_title?: string | null;
  /** Release date (movie) or first air date (series), `YYYY-MM-DD`. */
  release_date?: string | null;
  /** The date the row is about: release, or the episode's air date. */
  event_date?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number | null;
  overview?: string | null;
  popularity?: number;
  /** Subscription platforms (TMDB provider ids): Spain's, or other countries'
   *  when Spain has none. */
  providers?: number[];
  /** Countries of each of them, by id. */
  countries?: Record<string, Countries>;
  /** Series: the episode the row is about (last aired / next to air). */
  season?: number | null;
  episode?: number | null;
  /** Series premiering (S01E01) in the upcoming row. */
  new_series?: boolean;
  /** As films have them: a series' joint genres come split. */
  genres?: number[];
}

/** `library`: the «Porque descargaste X» rows, which `get_recommendations`
 *  fills instead of `get_discover`. */
export type DiscoverKind = "recent" | "trending" | "upcoming" | "top_rated" | "library";

/** One «Porque descargaste X» row, as `get_recommendations` returns it. */
export interface Recommendation {
  seed: {
    /** `mediaKey()` of the title the row is about. */
    key: string;
    /** Empty for a title only the interface knows (asked for or followed). */
    title: string;
    poster_path?: string | null;
    downloaded: boolean;
  };
  /** Genres most of the row shares with it. */
  genres: number[];
  items: DiscoverItem[];
}

/** What one row asks the backend for. */
export interface DiscoverQuery {
  kind: DiscoverKind;
  mediaType: DiscoverMediaFilter;
  provider?: number | null;
}

/** Where a title stands for this user. */
export interface DiscoverStatus {
  inLibrary: boolean;
  /** An open request (pending / accepted) exists for it. */
  requested: boolean;
  /** Marked uploaded on the request server. */
  uploaded: boolean;
  following: boolean;
  /** Watchlist row id, to stop following. */
  watchlistId: number | null;
}

/** A platform as TMDB lists it (`get_discover_providers`). */
export interface DiscoverProvider {
  provider_id: number;
  provider_name: string;
  logo_path?: string | null;
}

/** Platform chips, in this order (TMDB ids); the last three aren't in Spain. */
export const DISCOVER_PLATFORMS: number[] = [8, 119, 1899, 337, 350, 149, 1773, 63, 15, 386, 531];

export const TMDB_POSTER = "https://image.tmdb.org/t/p/w342";
export const TMDB_BACKDROP = "https://image.tmdb.org/t/p/w1280";
export const TMDB_BACKDROP_PHONE = "https://image.tmdb.org/t/p/w780";
export const TMDB_LOGO = "https://image.tmdb.org/t/p/w92";
