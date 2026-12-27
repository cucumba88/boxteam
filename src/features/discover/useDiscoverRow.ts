import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import { errorMessage } from "../peticiones/types";
import { todayIso } from "./discoverState";
import { readRow, rowKey, sameTitles, saveRow } from "./rowCache";
import type { DiscoverItem, DiscoverProvider, DiscoverQuery } from "./types";

export interface DiscoverRowState {
  items: DiscoverItem[];
  loading: boolean;
  error: string;
  retry: () => void;
}

const NONE: DiscoverItem[] = [];

interface Row {
  key: string;
  /** null: nothing to show yet. */
  items: DiscoverItem[] | null;
  error: string;
}

/** One row's titles: the ones of last time at once, if any, then today's.
 *  Nothing is fetched until `enabled` (the row is near the viewport), so
 *  opening the page asks for the first rows only. */
export function useDiscoverRow(query: DiscoverQuery, enabled: boolean): DiscoverRowState {
  const { kind, mediaType, provider } = query;
  const key = rowKey(query);
  const start = (): Row => ({ key, items: readRow(key, todayIso()), error: "" });
  const [state, setState] = useState<Row>(start);
  const [attempt, setAttempt] = useState(0);
  let row = state;
  if (row.key !== key) {
    // Another filter: never show the titles of the previous one.
    row = start();
    setState(row);
  }

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    call<DiscoverItem[]>("get_discover", { kind, mediaType, provider: provider ?? null })
      .then((list) => {
        saveRow(key, list);
        // The same titles again: keep the array, so nothing is drawn twice.
        if (current) setState((now) => (now.items && sameTitles(now.items, list) ? now : { key, items: list, error: "" }));
      })
      .catch((e: unknown) => {
        // The titles of last time are better than an error.
        if (current) setState((now) => (now.items ? now : { key, items: null, error: errorMessage(e) }));
      });
    return () => {
      current = false;
    };
  }, [key, kind, mediaType, provider, enabled, attempt]);

  const retry = useCallback(() => {
    setState((now) => ({ ...now, error: "" }));
    setAttempt((n) => n + 1);
  }, []);
  return { items: row.items ?? NONE, loading: row.items === null && !row.error, error: row.error, retry };
}

/** True once the element has come within `margin` of the viewport. */
export function useNearViewport<T extends Element>(margin = "700px"): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: margin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, margin]);
  return [ref, near];
}

let lastProviders: Map<number, DiscoverProvider> = new Map();

/** TMDB's platforms (name + logo) by id. Empty until loaded or if TMDB
 *  fails: the rows then fall back to the built-in names and glyphs. */
export function useDiscoverProviders(): Map<number, DiscoverProvider> {
  const [byId, setById] = useState(lastProviders);
  useEffect(() => {
    let alive = true;
    call<DiscoverProvider[]>("get_discover_providers")
      .then((list) => {
        lastProviders = new Map(list.map((p) => [p.provider_id, p]));
        if (alive) setById(lastProviders);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return byId;
}
