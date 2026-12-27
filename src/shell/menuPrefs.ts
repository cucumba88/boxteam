import { useSyncExternalStore } from "react";
import { TABS, type TabId } from "../utils/tabs";

// ── The menu of this device ────────────────────────────────────────────────
// Per device (localStorage), like the theme and the first tab: a phone and a
// computer rarely want the same menu. "all" stands for «Biblioteca».

export type MenuMode = "compact" | "full" | "custom";

export interface MenuPrefs {
  mode: MenuMode;
  /** Desktop, in «A mi gusto». Empty = never customised. */
  order: TabId[];
  /** Desktop: sections left out of the menu. */
  hidden: TabId[];
  /** Phone: the first four go in the bar, the rest in «Más». */
  phoneOrder: TabId[];
}

export const DEFAULT_MENU: MenuPrefs = { mode: "compact", order: [], hidden: [], phoneOrder: [] };

const STORAGE_KEY = "boxteam.menu.v1";
const MODES: MenuMode[] = ["compact", "full", "custom"];
const listeners = new Set<() => void>();

const tabList = (value: unknown): TabId[] =>
  Array.isArray(value) ? TABS.map((tab) => tab.id).filter((id) => value.includes(id)).sort((a, b) => value.indexOf(a) - value.indexOf(b)) : [];

/** What was stored, without anything this version doesn't know. */
export function parseMenu(raw: string | null): MenuPrefs {
  try {
    const stored = JSON.parse(raw ?? "null") as Partial<Record<keyof MenuPrefs, unknown>> | null;
    if (!stored || typeof stored !== "object") return DEFAULT_MENU;
    return {
      mode: MODES.find((mode) => mode === stored.mode) ?? "compact",
      order: tabList(stored.order),
      hidden: tabList(stored.hidden).filter((id) => id !== "all"),
      phoneOrder: tabList(stored.phoneOrder),
    };
  } catch {
    return DEFAULT_MENU;
  }
}

function read(): MenuPrefs {
  try {
    return parseMenu(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_MENU;
  }
}

let current = read();

function publish(next: MenuPrefs): void {
  current = next;
  for (const fn of listeners) fn();
}

export function setMenu(patch: Partial<MenuPrefs>): void {
  const next = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage off: the menu still changes until the app is closed.
  }
  publish(next);
}

if (typeof window !== "undefined") {
  // Changed in another tab of the browser.
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) publish(read());
  });
}

export function useMenu(): MenuPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => current,
  );
}
