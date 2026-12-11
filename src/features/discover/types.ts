export type DiscoverMediaType = "movie" | "tv";

/** One title of a Descubrir row, as `get_discover` returns it. */
export interface DiscoverItem {
  id: number;
  media_type: DiscoverMediaType;
  title: string;
  original_title?: string | null;
  /** Release date (movie) or first air date (series), `YYYY-MM-DD`. */
  release_date?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number | null;
  overview?: string | null;
}

export type DiscoverKind =
  | "trending_day"
  | "trending_week"
  | "upcoming"
  | "popular"
  | "top_rated"
  | "provider";

/** What one row asks the backend for. */
export interface DiscoverQuery {
  kind: DiscoverKind;
  mediaType: DiscoverMediaType;
  provider?: number;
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

/** Streaming platforms with their own row, in this order (TMDB ids, region ES). */
export const DISCOVER_PLATFORMS: number[] = [8, 119, 337, 1899, 350, 149, 1773, 63];

export const TMDB_POSTER = "https://image.tmdb.org/t/p/w342";
export const TMDB_BACKDROP = "https://image.tmdb.org/t/p/w1280";

/** A platform as TMDB lists it for Spain (`get_discover_providers`). */
export interface DiscoverProvider {
  provider_id: number;
  provider_name: string;
  logo_path?: string | null;
}

export const TMDB_LOGO = "https://image.tmdb.org/t/p/w92";
