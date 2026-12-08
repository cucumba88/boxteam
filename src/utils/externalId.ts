/**
 * Recognises an IMDb or TMDB id pasted into a search box, so every search in
 * the app can look a title up by id as well as by name.
 *
 * Accepted forms:
 * - IMDb: `tt0133093`, or any IMDb URL containing it
 *   (`https://www.imdb.com/title/tt0133093/`, `m.imdb.com/...`).
 * - TMDB: a themoviedb.org URL (`/movie/603-the-matrix`, `/tv/1399`), which
 *   also says whether it is a film or a series; `tmdb-603`, `tmdb:603`,
 *   `{tmdb-603}` (the tag in file names); or a bare number (`603`).
 *
 * A bare number is ambiguous: "1917", "300" or "2012" are also film titles,
 * so callers keep searching by name too and only add the id hit (`explicit`
 * is false for it).
 */
export type ExternalId =
  | { kind: "imdb"; id: string }
  | {
      kind: "tmdb";
      id: number;
      /** Set when the URL names it (`/movie/` or `/tv/`). */
      mediaType?: "movie" | "tv";
      /** False for a bare number, which may just be a numeric title. */
      explicit: boolean;
    };

export function parseExternalId(raw: string): ExternalId | null {
  const query = raw.trim();
  if (!query) return null;

  const imdb = query.match(/(?:^|[^a-z0-9])(tt\d{6,10})(?![0-9])/i);
  if (imdb && (isImdbUrl(query) || /^tt\d{6,10}$/i.test(query))) {
    return { kind: "imdb", id: imdb[1].toLowerCase() };
  }

  const tmdbUrl = query.match(
    /themoviedb\.org\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movie|tv)\/(\d+)/i,
  );
  if (tmdbUrl) {
    return {
      kind: "tmdb",
      id: Number(tmdbUrl[2]),
      mediaType: tmdbUrl[1].toLowerCase() as "movie" | "tv",
      explicit: true,
    };
  }

  const tag = query.match(/^\{?tmdb(?:id)?[-:= ]?(\d+)\}?$/i);
  if (tag) return { kind: "tmdb", id: Number(tag[1]), explicit: true };

  if (/^\d{1,9}$/.test(query)) {
    return { kind: "tmdb", id: Number(query), explicit: false };
  }
  return null;
}

function isImdbUrl(query: string): boolean {
  return /(^|\/\/|\.)imdb\.com\//i.test(query) || /^imdb\.com/i.test(query);
}

/** Does a library/watchlist entry carry this id? */
export function matchesExternalId(
  id: ExternalId,
  item: { tmdb_id?: number | null; imdb_id?: string | null; tmdb_type?: string | null },
): boolean {
  if (id.kind === "imdb") {
    return (item.imdb_id ?? "").trim().toLowerCase() === id.id;
  }
  if (item.tmdb_id == null || item.tmdb_id !== id.id) return false;
  if (!id.mediaType || !item.tmdb_type) return true;
  // Documentaries are TMDB films.
  const type = item.tmdb_type === "tv" ? "tv" : "movie";
  return type === id.mediaType;
}

/** Search tokens for an entry's ids, for text-key searches (command palette). */
export function externalIdSearchTokens(item: {
  tmdb_id?: number | null;
  imdb_id?: string | null;
}): string {
  return [
    item.tmdb_id != null ? `tmdb:${item.tmdb_id}` : "",
    item.imdb_id ? item.imdb_id.trim().toLowerCase() : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The token `externalIdSearchTokens` writes for this id. */
export function externalIdToken(id: ExternalId): string {
  return id.kind === "imdb" ? id.id : `tmdb:${id.id}`;
}
