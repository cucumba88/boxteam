import { useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import type { DiscoverMediaFilter, Recommendation } from "./types";

export interface RecommendationsState {
  rows: Recommendation[];
  loading: boolean;
}

/** «Porque descargaste X». `extra`: comma-separated keys of what they asked
 *  for or follow; null while that is still loading. A failure just leaves
 *  the rows out: the rest of Descubrir doesn't depend on them. */
export function useRecommendations(mediaType: DiscoverMediaFilter, provider: number | null, extra: string | null): RecommendationsState {
  const [state, setState] = useState<RecommendationsState>({ rows: [], loading: true });
  const latest = useRef(0);
  useEffect(() => {
    if (extra == null) return;
    const id = ++latest.current;
    call<Recommendation[]>("get_recommendations", { mediaType, provider, extra })
      .then((rows) => (Array.isArray(rows) ? rows : []))
      .catch(() => [])
      .then((rows) => {
        if (id === latest.current) setState({ rows, loading: false });
      });
  }, [mediaType, provider, extra]);
  return state;
}
