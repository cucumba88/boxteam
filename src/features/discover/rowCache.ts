import type { DiscoverItem, DiscoverQuery } from "./types";

/** The last titles of each row, kept on this device: Descubrir opens with
 *  them at once while the new ones arrive. TMDB data only, nothing personal. */
const STORE_KEY = "boxteam.discover.rows";
const MAX_AGE_MS = 7 * 86_400_000;
/** Rows kept, newest first: a few filters of the four rows. */
const MAX_ROWS = 16;

type Stored = Record<string, { at: number; items: DiscoverItem[] }>;
let memory: Stored | null = null;

export const rowKey = ({ kind, mediaType, provider }: DiscoverQuery) => `${kind}|${mediaType}|${provider ?? ""}`;

function load(): Stored {
  if (memory) return memory;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}");
    memory = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Stored) : {};
  } catch {
    memory = {};
  }
  return memory;
}

/** null: never loaded, or too long ago to show. */
export function readRow(key: string, today: string, now = Date.now()): DiscoverItem[] | null {
  const row = load()[key];
  if (!row || !Array.isArray(row.items) || now - row.at > MAX_AGE_MS) return null;
  // What was coming may be out by now.
  if (key.startsWith("upcoming|")) return row.items.filter((i) => !i.event_date || i.event_date > today);
  return row.items;
}

export function saveRow(key: string, items: DiscoverItem[], now = Date.now()) {
  const rows = Object.entries({ ...load(), [key]: { at: now, items } })
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_ROWS);
  memory = Object.fromEntries(rows);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(memory));
  } catch {
    // Full or private mode: it still lasts until the app closes.
  }
}

export const sameTitles = (a: DiscoverItem[], b: DiscoverItem[]) => JSON.stringify(a) === JSON.stringify(b);

/** Forgets the copy in memory (tests). */
export function forgetRows() {
  memory = null;
}
