import { useEffect, useState } from "react";
import { call, isTauri } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { Trailer, TrailerMediaType } from "./types";
import { embedUrl } from "./youtube";

const NONE: Trailer[] = [];

/** Trailers of a title, best language first. Empty while loading, when there
 *  are none, when TMDB fails and when `enabled` is off. */
export function useTrailers(
  mediaType: TrailerMediaType,
  tmdbId: number,
  language: AppLanguage,
  enabled: boolean,
): Trailer[] {
  const [trailers, setTrailers] = useState<Trailer[]>(NONE);
  useEffect(() => {
    setTrailers(NONE);
    if (!enabled) return;
    let stale = false;
    call<Trailer[]>("get_trailers", { mediaType, tmdbId, language })
      .then((list) => {
        if (!stale) setTrailers(list);
      })
      .catch((e) => console.error("[trailers] lookup failed", e));
    return () => {
      stale = true;
    };
  }, [mediaType, tmdbId, language, enabled]);
  return trailers;
}

/** Address to frame for a video: YouTube itself in the browser, the app's
 *  local player page on desktop (see trailer_player.rs). */
export function usePlayerUrl(
  key: string,
  language: AppLanguage,
): { url: string | null; failed: boolean } {
  const [local, setLocal] = useState<{ key: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let stale = false;
    call<string>("get_trailer_player_url", { key, language })
      .then((url) => {
        if (!stale) setLocal({ key, url });
      })
      .catch((e) => {
        console.error("[trailers] player failed", e);
        if (!stale) setLocal({ key, url: null });
      });
    return () => {
      stale = true;
    };
  }, [key, language]);
  if (!isTauri()) return { url: embedUrl(key, language), failed: false };
  // The answer for the previous video doesn't count for this one.
  const current = local?.key === key ? local : null;
  return { url: current?.url ?? null, failed: current !== null && current.url === null };
}
