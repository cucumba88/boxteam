import {
  BarChart3,
  Bookmark,
  Clapperboard,
  Compass,
  Download,
  FileText,
  Film,
  House,
  Inbox,
  LayoutGrid,
  List,
  Tv,
  Tv2,
  Upload,
  type LucideIcon,
} from "lucide-react";

export type TabId =
  | "home"
  | "all"
  | "movie"
  | "classic"
  | "tv"
  | "classic_tv"
  | "documentary"
  | "discover"
  | "downloads"
  | "watchlist"
  | "peticiones"
  | "stats"
  | "lists"
  | "uploads";

export type SortableTab = "all" | "movie" | "classic" | "tv" | "classic_tv" | "documentary" | "watchlist";

export const SORTABLE_TABS: SortableTab[] = [
  "all",
  "movie",
  "classic",
  "tv",
  "classic_tv",
  "documentary",
  "watchlist",
];

export interface TabDef {
  id: TabId;
  labelKey: string;
  icon: LucideIcon;
}

export const TABS: TabDef[] = [
  { id: "home", labelKey: "nav.home", icon: House },
  { id: "all", labelKey: "nav.all", icon: LayoutGrid },
  { id: "movie", labelKey: "nav.movies", icon: Clapperboard },
  { id: "classic", labelKey: "nav.classics", icon: Film },
  { id: "tv", labelKey: "nav.tv", icon: Tv2 },
  { id: "classic_tv", labelKey: "nav.classicTv", icon: Tv },
  { id: "documentary", labelKey: "nav.docs", icon: FileText },
  { id: "discover", labelKey: "nav.discover", icon: Compass },
  { id: "lists", labelKey: "nav.lists", icon: List },
  { id: "watchlist", labelKey: "nav.watchlist", icon: Bookmark },
  { id: "peticiones", labelKey: "nav.peticiones", icon: Inbox },
  { id: "stats", labelKey: "nav.stats", icon: BarChart3 },
  { id: "downloads", labelKey: "nav.downloads", icon: Download },
  // Shown when there is something to show (see Library's uploadsTabVisible);
  // on the web only to admins of a desktop app that serves its web GUI.
  { id: "uploads", labelKey: "nav.uploads", icon: Upload },
];

export const TAB_SLUGS: Record<TabId, string> = {
  home: "/inicio",
  all: "/",
  movie: "/peliculas",
  classic: "/peliculas-clasicas",
  tv: "/series",
  classic_tv: "/series-clasicas",
  documentary: "/documentales",
  discover: "/descubrir",
  downloads: "/descargas",
  watchlist: "/watchlist",
  peticiones: "/peticiones",
  stats: "/estadisticas",
  lists: "/listas",
  uploads: "/subidas",
};

export const SLUG_TO_TAB: Record<string, TabId> = {
  ...(Object.fromEntries(
    Object.entries(TAB_SLUGS).map(([k, v]) => [v, k as TabId]),
  ) as Record<string, TabId>),
  "/cine-clasico": "classic", // its address in v0.27.0
};
