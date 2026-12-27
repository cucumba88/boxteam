import type { TabId } from "../utils/tabs";

/** The kinds of the library: tabs inside «Biblioteca», not menu entries. */
export const LIBRARY_TABS: TabId[] = ["all", "movie", "classic", "tv", "classic_tv", "documentary"];
const TRANSFER_TABS: TabId[] = ["downloads", "uploads"];

export const isLibraryTab = (id: TabId) => LIBRARY_TABS.includes(id);
export const isTransferTab = (id: TabId) => TRANSFER_TABS.includes(id);

/** One menu entry. `tabs` are the ones it stands for (the first is the
 *  usual way in); the entry is lit while any of them is open. */
export interface NavEntry {
  id: "library" | "transfers" | TabId;
  tabs: TabId[];
}

export interface NavGroup {
  id: "main" | "group" | "mine";
  entries: NavEntry[];
}

const single = (id: TabId): NavEntry => ({ id, tabs: [id] });

/** Desktop menu, from the tabs this install shows. */
export function sidebarGroups(visible: TabId[]): NavGroup[] {
  const shown = (ids: TabId[]) => ids.filter((id) => visible.includes(id));
  const withRequests = visible.includes("peticiones");
  const transfers = shown(TRANSFER_TABS);
  const groups: NavGroup[] = [
    {
      id: "main",
      entries: [{ id: "library", tabs: shown(LIBRARY_TABS) }, ...shown(["discover"]).map(single)],
    },
    // Without a request server there is no group: statistics are just yours.
    { id: "group", entries: withRequests ? shown(["peticiones", "lists", "stats"]).map(single) : [] },
    {
      id: "mine",
      entries: [
        ...shown(withRequests ? ["watchlist"] : ["watchlist", "stats"]).map(single),
        transfers.length > 1 ? { id: "transfers", tabs: transfers } : single("downloads"),
      ],
    },
  ];
  return groups.filter((group) => group.entries.length > 0);
}

/** Phone: the bottom bar (its last place is «Más») and what «Más» lists. */
export function mobileNav(visible: TabId[]): { bar: NavEntry[]; more: NavEntry[] } {
  // Without requests their place goes to the watchlist.
  const third: TabId = visible.includes("peticiones") ? "peticiones" : "watchlist";
  const bar: NavEntry[] = [
    { id: "library", tabs: visible.filter(isLibraryTab) },
    single("discover"),
    single(third),
    single("downloads"),
  ];
  const inBar = new Set(bar.flatMap((entry) => entry.tabs));
  const order: TabId[] = ["watchlist", "lists", "stats", "uploads"];
  return { bar, more: order.filter((id) => visible.includes(id) && !inBar.has(id)).map(single) };
}
