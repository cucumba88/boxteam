import type { TabId } from "../utils/tabs";
import { DEFAULT_MENU, type MenuMode, type MenuPrefs } from "./menuPrefs";

/** The kinds of the library: tabs inside «Biblioteca». */
export const LIBRARY_TABS: TabId[] = ["all", "movie", "classic", "tv", "classic_tv", "documentary"];
const TRANSFER_TABS: TabId[] = ["downloads", "uploads"];
const MENU_ORDER: TabId[] = ["home", ...LIBRARY_TABS, "discover", "peticiones", "lists", "stats", "watchlist", ...TRANSFER_TABS];

/** How many sections fit in the phone bar, next to «Más». */
export const BAR_SIZE = 4;

export const isLibraryTab = (id: TabId) => LIBRARY_TABS.includes(id);
export const isTransferTab = (id: TabId) => TRANSFER_TABS.includes(id);
export const isKind = (id: TabId) => id !== "all" && isLibraryTab(id);

/** One menu entry. `tabs` are the ones it stands for (the first is the
 *  usual way in); the entry is lit while any of them is open. */
export interface NavEntry {
  id: "library" | "transfers" | "more" | TabId;
  tabs: TabId[];
  /** «Más» on the desktop: what it unfolds. */
  children?: NavEntry[];
}

export interface NavGroup {
  id: "main" | "group" | "mine";
  entries: NavEntry[];
}

const single = (id: TabId): NavEntry => ({ id, tabs: [id] });

/** The saved order, with what it doesn't mention (a section added by a later
 *  version) at the end. */
function complete(saved: TabId[], base: TabId[]): TabId[] {
  return [...saved, ...base.filter((id) => !saved.includes(id))];
}

/** Desktop: every section in the order of «A mi gusto». */
export const desktopOrder = (menu: MenuPrefs) => complete(menu.order, MENU_ORDER);

/** Phone: the same, for the bar and «Más». */
export function phoneOrder(visible: TabId[], menu: MenuPrefs, startsHome = false): TabId[] {
  const { bar, more } = mobileNav(visible, DEFAULT_MENU, startsHome);
  const usual = [...bar, ...more].map((entry) => (entry.id === "library" ? "all" : entry.tabs[0]));
  return complete(menu.phoneOrder, complete(usual, MENU_ORDER));
}

/** «A mi gusto» starts from the menu that was on screen. */
export function startCustom(from: MenuMode, menu: MenuPrefs): Partial<MenuPrefs> {
  if (menu.order.length > 0) return { mode: "custom" };
  return { mode: "custom", order: MENU_ORDER, hidden: from === "full" ? [] : MENU_ORDER.filter(isKind) };
}

/** What changes when one of the three menus is chosen. */
export function pickMode(mode: MenuMode, menu: MenuPrefs): Partial<MenuPrefs> {
  if (mode === menu.mode) return {};
  return mode === "custom" ? startCustom(menu.mode, menu) : { mode };
}

/** `id` one place up or down among the `shown` ones; the rest stay put. */
export function moveInOrder(order: TabId[], shown: TabId[], id: TabId, by: 1 | -1): TabId[] {
  const inView = order.filter((other) => shown.includes(other));
  const other = inView[inView.indexOf(id) + by];
  if (!other) return order;
  return order.map((entry) => (entry === id ? other : entry === other ? id : entry));
}

/** Desktop menu, from the tabs this install shows. */
export function sidebarGroups(visible: TabId[], menu: MenuPrefs = DEFAULT_MENU): NavGroup[] {
  const shown = (ids: TabId[]) => ids.filter((id) => visible.includes(id));
  // «Biblioteca» stands for the kinds that have no entry of their own.
  const library = (apart: TabId[]): NavEntry => ({
    id: "library",
    tabs: shown(LIBRARY_TABS).filter((id) => !apart.includes(id)),
  });

  if (menu.mode === "custom") {
    const order = shown(desktopOrder(menu));
    const listed = order.filter((id) => !menu.hidden.includes(id));
    const rest = order.filter((id) => menu.hidden.includes(id) && !isKind(id));
    const entries = listed.map((id) => (id === "all" ? library(listed.filter(isKind)) : single(id)));
    if (rest.length > 0) entries.push({ id: "more", tabs: rest, children: rest.map(single) });
    return [{ id: "main", entries }];
  }

  const full = menu.mode === "full";
  const kinds = full ? shown(LIBRARY_TABS).filter(isKind) : [];
  const withRequests = visible.includes("peticiones");
  const transfers = shown(TRANSFER_TABS);
  const groups: NavGroup[] = [
    { id: "main", entries: [...shown(["home"]).map(single), library(kinds), ...[...kinds, ...shown(["discover"])].map(single)] },
    // Without a request server there is no group: statistics are just yours.
    { id: "group", entries: withRequests ? shown(["peticiones", "lists", "stats"]).map(single) : [] },
    {
      id: "mine",
      entries: [
        ...shown(withRequests ? ["watchlist"] : ["watchlist", "stats"]).map(single),
        ...(!full && transfers.length > 1 ? [{ id: "transfers" as const, tabs: transfers }] : transfers.map(single)),
      ],
    },
  ];
  return groups.filter((group) => group.entries.length > 0);
}

/** Phone: the bottom bar (its last place is «Más») and what «Más» lists.
 *  «Inicio» is optional: it only takes a place in the bar of those who chose
 *  it as their first page (`startsHome`). */
export function mobileNav(visible: TabId[], menu: MenuPrefs = DEFAULT_MENU, startsHome = false): { bar: NavEntry[]; more: NavEntry[] } {
  let bar: TabId[];
  let more: TabId[];
  if (menu.mode === "custom") {
    const order = phoneOrder(visible, menu, startsHome).filter((id) => visible.includes(id));
    bar = order.slice(0, BAR_SIZE);
    more = order.slice(BAR_SIZE);
  } else {
    const third: TabId = visible.includes("peticiones") ? "peticiones" : "watchlist";
    bar = startsHome ? ["home", "all", "discover", "downloads"] : ["all", "discover", third, "downloads"];
    const kinds = menu.mode === "full" ? LIBRARY_TABS.filter(isKind) : [];
    const order: TabId[] = ["home", ...kinds, "peticiones", "watchlist", "lists", "stats", "uploads"];
    more = order.filter((id) => visible.includes(id) && !bar.includes(id));
  }
  // «Biblioteca» keeps its tabs on the phone, so it stays lit in any kind
  // that has no place of its own in the bar.
  const library = visible.filter((id) => id === "all" || (isKind(id) && !bar.includes(id)));
  const entry = (id: TabId): NavEntry => (id === "all" ? { id: "library", tabs: library } : single(id));
  return { bar: bar.map(entry), more: more.map(entry) };
}
