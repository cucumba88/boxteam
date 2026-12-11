import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import { errorMessage } from "../peticiones/types";
import type { DiscoverItem, DiscoverQuery } from "./types";

export interface DiscoverRowState {
  items: DiscoverItem[];
  loading: boolean;
  error: string;
  retry: () => void;
}

/** One row's titles. Nothing is fetched until `enabled` (the row is near
 *  the viewport), so opening the page asks TMDB for the first rows only. */
export function useDiscoverRow(query: DiscoverQuery, enabled: boolean): DiscoverRowState {
  const [items, setItems] = useState<DiscoverItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const { kind, mediaType, provider } = query;

  useEffect(() => {
    if (!enabled) return;
    const id = ++latest.current;
    setLoading(true);
    setError("");
    call<DiscoverItem[]>("get_discover", { kind, mediaType, provider: provider ?? null })
      .then((list) => {
        if (id === latest.current) setItems(list);
      })
      .catch((e: unknown) => {
        if (id === latest.current) {
          setItems([]);
          setError(errorMessage(e));
        }
      })
      .finally(() => {
        if (id === latest.current) setLoading(false);
      });
  }, [kind, mediaType, provider, enabled, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { items, loading, error, retry };
}

/** True once the element has come within `margin` of the viewport. */
export function useNearViewport<T extends Element>(margin = "300px"): [React.RefObject<T | null>, boolean] {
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
