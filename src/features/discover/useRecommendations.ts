import { useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import type { DiscoverMediaFilter, Recommendation } from "./types";

export interface RecommendationsState {
  rows: Recommendation[];
  loading: boolean;
}

/** The rows of each filter since the app opened: back on the page they are
 *  there at once. Personal, so never written to the device. */
const last = new Map<string, Recommendation[]>();

/** «Porque descargaste X». `extra`: comma-separated keys of what they asked
 *  for or follow; null while that is still loading. A failure just leaves
 *  the rows out: the rest of Descubrir doesn't depend on them. */
export function useRecommendations(mediaType: DiscoverMediaFilter, provider: number | null, extra: string | null): RecommendationsState {
  const [state, setState] = useState<RecommendationsState>(() => {
    const rows = last.get(`${mediaType}|${provider}`);
    return { rows: rows ?? [], loading: !rows };
  });
  const latest = useRef(0);
  useEffect(() => {
    if (extra == null) return;
    const id = ++latest.current;
    const known = last.get(`${mediaType}|${provider}`);
    if (known) setState({ rows: known, loading: false });
    call<Recommendation[]>("get_recommendations", { mediaType, provider, extra })
      .then((rows) => (Array.isArray(rows) ? rows : []))
      .catch(() => [])
      .then((rows) => {
        last.set(`${mediaType}|${provider}`, rows);
        if (id === latest.current) setState({ rows, loading: false });
      });
  }, [mediaType, provider, extra]);
  return state;
}
