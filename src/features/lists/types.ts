import type { Peticion } from "../peticiones/types";
import { isOpen } from "../peticiones/types";

export interface ListItem {
  id: number;
  media_type: "movie" | "tv";
  tmdb_id: number;
  title: string;
  year: number | null;
  poster_path: string | null;
  genres: number[];
  added_by: string | null;
  votes: number;
  voted_by_me: boolean;
  voters: string[];
  can_remove: boolean;
}

export interface SharedList {
  id: number;
  name: string;
  /** Last day to add and vote, "2027-01-06". */
  until: string | null;
  closed: boolean;
  created_by: string | null;
  created_at: number;
  can_manage: boolean;
  /** It is in the Telegram group. */
  shared: boolean;
  /** Most voted first. */
  items: ListItem[];
}

export interface ListCard {
  id: number;
  name: string;
  until: string | null;
  closed: boolean;
  created_by: string | null;
  created_at: number;
  titles: number;
  votes: number;
  posters: string[];
  people: string[];
}

export interface ListIndex {
  lists: ListCard[];
  /** That server has a Telegram group to share them in. */
  telegram: boolean;
}

export const MAX_LIST_NAME = 60;

/** "6 de enero"; with the year when it isn't this one. */
export function dayText(date: string, es: boolean, today = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(es ? "es-ES" : "en-GB", {
    day: "numeric",
    month: "long",
    ...(y === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** "6 títulos, 18 votos. La creó ana. Hasta el 6 de enero." */
export function describeList(
  l: Pick<ListCard, "titles" | "votes" | "created_by" | "until" | "closed">,
  es: boolean,
  today = new Date(),
): string {
  const titles = es ? `${l.titles} ${l.titles === 1 ? "título" : "títulos"}` : `${l.titles} ${l.titles === 1 ? "title" : "titles"}`;
  const votes = es ? `${l.votes} ${l.votes === 1 ? "voto" : "votos"}` : `${l.votes} ${l.votes === 1 ? "vote" : "votes"}`;
  const parts = [l.titles === 0 ? (es ? "Sin títulos todavía" : "No titles yet") : `${titles}, ${votes}`];
  if (l.created_by) parts.push(es ? `La creó ${l.created_by}` : `Created by ${l.created_by}`);
  if (l.closed) parts.push(es ? "Cerrada" : "Closed");
  else if (l.until) parts.push(es ? `Hasta el ${dayText(l.until, es, today)}` : `Until ${dayText(l.until, es, today)}`);
  return `${parts.join(". ")}.`;
}

export const itemKey = (i: Pick<ListItem, "media_type" | "tmdb_id">) => `${i.media_type}:${i.tmdb_id}`;

export type ItemState = "downloaded" | "ftp" | "requested" | "missing";

/** What a title of a list is for this person. Series are never "downloaded":
 *  having one episode doesn't mean having it all. */
export function itemState(i: ListItem, library: Set<string>, downloaded: Set<string>, requests: Peticion[]): ItemState {
  if (library.has(itemKey(i))) return i.media_type === "movie" && downloaded.has(itemKey(i)) ? "downloaded" : "ftp";
  return requests.some((r) => r.media_type === i.media_type && r.tmdb_id === i.tmdb_id && isOpen(r.status)) ? "requested" : "missing";
}

/** One of the six avatar colours, always the same for a name. */
export function personTone(name: string): number {
  let sum = 0;
  for (const c of name.toLowerCase()) sum = (sum * 31 + (c.codePointAt(0) ?? 0)) % 9973;
  return sum % 6;
}
