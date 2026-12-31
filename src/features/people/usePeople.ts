import { useEffect, useMemo, useState } from "react";
import type { MediaItem } from "../../hooks/useIndexing";
import { call } from "../../lib/transport";
import { titleKey, titleKind } from "./titleKey";
import type { Person, PersonRef, TitleCredits } from "./types";

const credits = new Map<string, TitleCredits>();

/** Cast and direction of a title. `loading` only until the first answer. */
export function useTitleCredits(item: MediaItem): { credits: TitleCredits | null; loading: boolean } {
  const key = titleKey(item);
  const mediaType = titleKind(item);
  const tmdbId = item.tmdb_id;
  // Which title has been answered, also when the answer was a failure.
  const [answered, setAnswered] = useState<string | null>(null);
  useEffect(() => {
    if (key == null || credits.has(key)) return;
    let stale = false;
    call<TitleCredits>("get_title_credits", { mediaType, tmdbId })
      .then((found) => {
        // An empty one may still be on its way: ask again next time.
        if (found.cast.length > 0 || found.directors.length > 0) credits.set(key, found);
      })
      .catch((e) => console.error("[people] credits failed", e))
      .finally(() => {
        if (!stale) setAnswered(key);
      });
    return () => {
      stale = true;
    };
  }, [key, mediaType, tmdbId]);
  const known = key == null ? undefined : credits.get(key);
  return { credits: known ?? null, loading: key != null && !known && answered !== key };
}

/** Names already seen, so that a click on someone names them at once. */
const seen = new Map<string, PersonRef>();

export function rememberPerson({ id, name, photo }: PersonRef) {
  seen.set(String(id), { id, name, photo });
}

export interface PersonFilter {
  /** Null until their name is known. */
  person: PersonRef | null;
  /** Their titles in the library. Null while they load. */
  titles: Set<string> | null;
}

/** The person the library is filtered by (`filters.person`), "" for nobody. */
export function usePersonFilter(id: string): PersonFilter {
  const [found, setFound] = useState<{ id: string; person: Person | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    let stale = false;
    call<Person | null>("get_person", { id: Number(id) })
      .then((person) => {
        if (person) rememberPerson(person);
        if (!stale) setFound({ id, person });
      })
      .catch((e) => {
        console.error("[people] person failed", e);
        if (!stale) setFound({ id, person: null });
      });
    return () => {
      stale = true;
    };
  }, [id]);
  const current = found?.id === id ? found : null;
  return useMemo(
    () => ({
      person: id ? (current?.person ?? seen.get(id) ?? null) : null,
      titles: id && current ? new Set(current.person?.titles ?? []) : null,
    }),
    [id, current],
  );
}

/** People of a library section by name; without one, those with the most
 *  titles. While a new answer comes, the last one stays. */
export function usePeopleSearch(
  query: string,
  section: string | null,
  enabled = true,
): { people: Person[] | null; pending: boolean } {
  const [answer, setAnswer] = useState<{ key: string; people: Person[] } | null>(null);
  const text = query.trim();
  const key = `${section}\n${text}`;
  useEffect(() => {
    if (!enabled) {
      setAnswer(null);
      return;
    }
    let stale = false;
    const timer = window.setTimeout(
      () => {
        call<Person[]>("search_people", { query: text, section })
          .then((people) => {
            if (!stale) setAnswer({ key, people });
          })
          .catch((e) => {
            console.error("[people] search failed", e);
            if (!stale) setAnswer({ key, people: [] });
          });
      },
      text ? 150 : 0,
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [key, text, section, enabled]);
  return { people: enabled ? (answer?.people ?? null) : null, pending: enabled && answer?.key !== key };
}
