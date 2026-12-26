import AccountFilter from "../features/accounts/AccountFilter";
import { accountOf, accountsByTitle, compareVersions, fileKey, titleGroupKey } from "../features/accounts/accountItems";
import { checkWritableAccounts, useFtpAccounts } from "../features/accounts/accountsStore";
import { useAccountFilter } from "../features/accounts/useAccountFilter";
import { MAIN_ACCOUNT } from "../features/accounts/types";
import { matchesHdrFilter } from "../utils/techTags";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FTP_CONFIG_SAVED_EVENT } from "../components/FtpPermissionsPanel";
import { createPortal } from "react-dom";
import {
  Activity,
  CheckSquare,
  ChevronRight,
  Clapperboard,
  FileText,
  Filter,
  Layers,
  LayoutGrid,
  List,
  Languages,
  Menu,
  Pencil,
  Plus,
  Trash2,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Tv2,
  X,
} from "lucide-react";
import { call, isTauri } from "../lib/transport";
import { getConfig, prefetchConfig } from "../lib/configCache";
import { prefetchMedia } from "../lib/mediaCache";
import AppShell from "../shell/AppShell";
import AppSidebar, {
  type SidebarSection,
} from "../shell/AppSidebar";
import AppStatusBar from "../shell/AppStatusBar";
import CommandPalette, {
  type CommandItem,
} from "../shell/CommandPalette";
import { useCommandKey } from "../shell/usePlatform";
import { useIsMobile } from "../hooks/useIsMobile";
import { useIndexing, MediaItem } from "../hooks/useIndexing";
import { useDownload } from "../hooks/useDownload";
import DuplicateDownloadDialog from "../features/mediaServers/DuplicateDownloadDialog";
import { useDuplicateDownloadGuard } from "../features/mediaServers/useDuplicateDownloadGuard";
import {
  fromBadgeResult,
  toBadgeQuery,
  type MediaBadge,
  type MediaBadgeResult,
} from "../features/mediaServers/presence";
import {
  localCopyOf,
  needsDownload,
  type DownloadOptions,
} from "../features/downloads/localCopy";
import ConfirmDialog from "../components/ConfirmDialog";
import { useDownloads } from "../hooks/useDownloads";
import FilterBar, { type Filters } from "../components/FilterBar";
import FilterChipRow from "../components/FilterChipRow";
import FilterSheet from "../components/FilterSheet";
import {
  normalizeReleaseType,
  normalizeResolution,
  normalizeCodec,
} from "../utils/filterUtils";
import { foldForSearch } from "../utils/textSearch";
import {
  externalIdSearchTokens,
  matchesExternalId,
  parseExternalId,
} from "../utils/externalId";
// Lazy-load the two content-area takeover pages — Settings is 4 000+ lines
// (the biggest single module in the bundle) and WebUsers is admin-only.
// Splitting them out shaves ~30 KB gzipped off the Library hot path.
const Settings = lazy(() => import("./Settings"));
const WebUsers = lazy(() => import("./WebUsers"));
const ListsTab = lazy(() => import("../features/lists/ListsTab"));
const DiscoverTab = lazy(() => import("../features/discover/DiscoverTab"));
const StatsTab = lazy(() => import("../features/stats/StatsTab"));
import ActivityLog from "../components/ActivityLog";
import DetailPage from "../components/DetailPage";
import TVShowPage from "../components/TVShowPage";
import { isFilmType, isShowItem, isTvType } from "../utils/mediaKind";
import FixMatchModal from "../components/FixMatchModal";
import DownloadsTab from "../components/DownloadsTab";
import WatchlistTab from "../features/watchlist/WatchlistTab";
import PlexInbox from "../features/plex/PlexInbox";
import WatchlistAddModal from "../features/watchlist/WatchlistAddModal";
import { useWatchlist } from "../features/watchlist/useWatchlist";
import type {
  AddWatchlistParams,
  QualityProfile,
} from "../features/watchlist/types";
import UploadsTab from "../features/uploads/UploadsTab";
import NoticesBell from "../features/notices/NoticesBell";
import { useNotices } from "../features/notices/useNotices";
import { noticeTarget, type Notice } from "../features/notices/types";
import PeticionesTab from "../features/peticiones/PeticionesTab";
import TelegramLinkPrompt from "../features/peticiones/TelegramLinkPrompt";
import TelegramReminder, { useTelegramPending } from "../features/peticiones/TelegramReminder";
import { openTelegramLink } from "../features/peticiones/telegramPrompt";
import { libraryKeys as buildLibraryKeys } from "../features/discover/discoverState";
import { usePeticionesLinks } from "../features/peticiones/usePeticionesAccount";
import { usePeticionesOpenCount } from "../features/peticiones/usePeticionesOpenCount";
import { useUploads } from "../features/uploads/useUploads";
import { useAuth } from "../lib/AuthContext";
import Toaster, { pushToast } from "../components/Toaster";
import IndexErrorToast from "../components/IndexErrorToast";
import UpdateToast from "../features/updates/UpdateToast";
import { useAutoUpdateCheck } from "../features/updates/useAutoUpdateCheck";
import { useQuitHandler } from "../hooks/useQuitHandler";
import VirtualMediaGrid, {
  type JumpRequest,
} from "../components/VirtualMediaGrid";
import SkeletonGrid from "../components/SkeletonGrid";
import AlphaJumpRail from "../components/AlphaJumpRail";
import { buildAlphaIndex, titleSortKey } from "../utils/alphaJump";
import ThemeToggle from "../components/ThemeToggle";
import BoxTeamMark from "../components/BoxTeamMark";
import MobileProgressStrip from "../components/MobileProgressStrip";
import { AppLanguage, getLocalizedTitle } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";
import { formatBytes, formatQuality } from "../lib/format";
import {
  resolveRating,
  setRatingOrder,
  useRatingOrder,
} from "../lib/ratingSource";
import { useRatingsRefresh } from "../lib/ratingsRefreshState";
import {
  completionSublabel,
  formatCount,
  indexingView,
} from "../lib/progressFormat";
import {
  SLUG_TO_TAB,
  TAB_SLUGS,
  TABS,
  type SortableTab,
  type TabId,
} from "../utils/tabs";
import {
  readLanguagePref,
  usePrefs,
  writeLanguagePref,
  type UserPrefs,
} from "../utils/userPrefs";

function isSortableTab(tab: TabId): tab is SortableTab {
  return (
    tab === "all" ||
    tab === "movie" ||
    tab === "classic" ||
    tab === "tv" ||
    tab === "classic_tv" ||
    tab === "documentary" ||
    tab === "watchlist"
  );
}

function tabFromPathname(prefs: UserPrefs): TabId {
  if (isTauri()) return prefs.defaultTab;
  const path = window.location.pathname || "/";
  // Exact match first (covers "/"). Then fall back to the first path segment
  // so nested URLs like "/watchlist/12345" still map to the watchlist tab.
  // For "/" with no slug match we honour the user's default-tab preference.
  if (SLUG_TO_TAB[path]) {
    return path === "/" ? prefs.defaultTab : SLUG_TO_TAB[path];
  }
  const first = "/" + (path.split("/").filter(Boolean)[0] ?? "");
  return SLUG_TO_TAB[first] ?? prefs.defaultTab;
}

/** Parses a library section's detail URL (`/peliculas/<id>`, `/series-clasicas/<id>`…)
 *  and returns the numeric id (tmdb_id). Returns null for list-only URLs
 *  or when running inside Tauri (no URL bar there). */
function detailIdFromPath(): number | null {
  if (isTauri()) return null;
  if (typeof window === "undefined") return null;
  const parts = window.location.pathname.split("/").filter(Boolean);
  const tabSlug = "/" + (parts[0] ?? "");
  const tab = SLUG_TO_TAB[tabSlug];
  if (!isFilmType(tab) && !isTvType(tab) && tab !== "documentary") return null;
  if (!parts[1]) return null;
  const id = Number(parts[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

const defaultFilters = (tab: TabId, prefs: UserPrefs): Filters => ({
  search: "",
  releaseType: "",
  resolution: "",
  hdr: "",
  codec: "",
  genre: "",
  platform: "",
  sort: isSortableTab(tab) ? prefs.defaultSort[tab] : "added-desc",
});

// ─── URL ↔ filter helpers (web mode only) ─────────────────────────────────────
function filtersFromSearchParams(fallbackSort: string): Filters {
  const p = new URLSearchParams(window.location.search);
  return {
    search: p.get("q") ?? "",
    releaseType: p.get("type") ?? "",
    resolution: p.get("res") ?? "",
    hdr: p.get("hdr") ?? "",
    codec: p.get("codec") ?? "",
    genre: p.get("genre") ?? "",
    platform: p.get("platform") ?? "",
    sort: p.get("sort") ?? fallbackSort,
  };
}
function filtersToSearchParams(filters: Filters, defaultSort: string): string {
  const p = new URLSearchParams();
  if (filters.search) p.set("q", filters.search);
  if (filters.releaseType) p.set("type", filters.releaseType);
  if (filters.resolution) p.set("res", filters.resolution);
  if (filters.hdr) p.set("hdr", filters.hdr);
  if (filters.codec) p.set("codec", filters.codec);
  if (filters.genre) p.set("genre", filters.genre);
  if (filters.platform) p.set("platform", filters.platform);
  if (filters.sort && filters.sort !== defaultSort) p.set("sort", filters.sort);
  const qs = p.toString();
  return qs ? "?" + qs : "";
}

function tabFilter(item: MediaItem, tab: TabId): boolean {
  if (tab === "all") return true;
  return item.media_type === tab;
}

function EpisodeListView({
  items,
  onSelect,
  resetKey,
  language,
}: {
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  resetKey: string;
  language: AppLanguage;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // On phones the 3-column row squeezed the title to nothing; there the
  // quality moves under the filename and only size + chevron stay right.
  const compact = useIsMobile();

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [resetKey]);

  return (
    <div
      ref={scrollRef}
      style={{
        height: "100%",
        overflowY: "auto",
        padding: compact ? "0.75rem 0.875rem 6.5rem" : "1.5rem 1.5rem 6.5rem",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: compact ? 8 : 10,
        }}
      >
        {items.map((item) => {
          const title = getLocalizedTitle(item, language);
          const episodeLabel =
            item.season != null || item.episode != null
              ? `${language === "es" ? "T" : "S"}${String(item.season ?? 0).padStart(2, "0")}E${String(item.episode ?? 0).padStart(2, "0")}${item.episode_end != null && item.episode_end !== item.episode ? `-E${String(item.episode_end).padStart(2, "0")}` : ""}`
              : t(language, "tv.episode");

          const quality = formatQuality(item.release_type, item.resolution);

          return (
            <button
              key={item.id}
              onClick={() => onSelect(item)}
              style={{
                display: "grid",
                gridTemplateColumns: compact
                  ? "64px minmax(0, 1fr) auto"
                  : "110px minmax(0, 1fr) auto",
                alignItems: "center",
                gap: compact ? 10 : 14,
                width: "100%",
                padding: compact ? "12px 12px" : "14px 16px",
                borderRadius: "var(--radius-lg)",
                border:
                  "1px solid color-mix(in srgb, var(--color-border) 78%, transparent)",
                background:
                  "color-mix(in srgb, var(--color-surface) 92%, transparent)",
                color: "var(--color-text)",
                textAlign: "left",
                cursor: "pointer",
                boxShadow:
                  "0 10px 24px color-mix(in srgb, black 16%, transparent)",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: "0.05em",
                    color: "var(--color-primary)",
                  }}
                >
                  {episodeLabel}
                </span>
                <span
                  style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                >
                  {item.year ?? "—"}
                </span>
              </div>

              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 14,
                    fontWeight: 700,
                    color: "var(--color-text)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {title}
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--color-text-muted)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {item.filename}
                </div>
                {compact && quality && (
                  <div
                    style={{
                      marginTop: 2,
                      fontSize: 11.5,
                      color: "var(--color-text-muted)",
                    }}
                  >
                    {quality}
                  </div>
                )}
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  color: "var(--color-text-muted)",
                  fontSize: 12,
                }}
              >
                {!compact && quality && <span>{quality}</span>}
                {item.size_bytes != null && item.size_bytes > 0 && (
                  <span style={{ fontWeight: 600 }}>
                    {formatBytes(item.size_bytes)}
                  </span>
                )}
                <ChevronRight
                  size={16}
                  strokeWidth={2.2}
                  aria-hidden="true"
                  style={{ display: "block", flexShrink: 0 }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── Module-level pure helpers (stable references — safe in useMemo dep arrays) ─
function getAddedTimestamp(item: MediaItem): number {
  const indexed = item.indexed_at ? Date.parse(item.indexed_at) : NaN;
  if (!Number.isNaN(indexed)) {
    // Guard against bad future timestamps in imported or external metadata.
    return Math.min(indexed, Date.now());
  }
  return item.id;
}

// Shared collator: `Intl.Collator#compare` is several times faster than
// `String#localeCompare`, which builds a collator on every call.
const TITLE_COLLATOR = new Intl.Collator();

/** The item a link to a TMDB id opens: a film's best version, a show's first
 *  episode found. */
function findByTmdbId(
  items: MediaItem[],
  tmdbId: number,
  defaultAccount: number,
): MediaItem | undefined {
  const matches = items.filter((i) => i.tmdb_id === tmdbId);
  if (matches.length < 2 || isShowItem(matches[0])) return matches[0];
  return [...matches].sort((a, b) => compareVersions(a, b, defaultAccount))[0];
}

/**
 * One entry per title for the grouped views. Films keep their best version
 * (resolution, then HDR / Dolby Vision, source…) so the poster badge and the
 * detail page's "Actual" row show the best quality on hand, not whatever was
 * uploaded last; between equal ones, the default FTP account's. Shows keep
 * their newest episode.
 */
function deduplicateByTitle(entries: MediaItem[], defaultAccount: number): MediaItem[] {
  // The winner's timestamp is cached next to it so a 60-episode show parses
  // each `indexed_at` once instead of twice per collision.
  const seen = new Map<string, { item: MediaItem; addedAt: number }>();
  for (const entry of entries) {
    const key = titleGroupKey(entry);
    const current = seen.get(key);
    const entryAddedAt = getAddedTimestamp(entry);
    if (!current) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
      continue;
    }
    if (!isShowItem(entry) && !isShowItem(current.item)) {
      const byQuality = compareVersions(entry, current.item, defaultAccount);
      if (byQuality < 0) {
        seen.set(key, { item: entry, addedAt: entryAddedAt });
        continue;
      }
      if (byQuality > 0) continue;
    }
    if (entryAddedAt > current.addedAt) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
      continue;
    }
    if (
      entryAddedAt === current.addedAt &&
      entry.tmdb_poster &&
      !current.item.tmdb_poster
    ) {
      seen.set(key, { item: entry, addedAt: entryAddedAt });
    }
  }
  return Array.from(seen.values(), (v) => v.item);
}

export default function Library({
  startIndexingOnMount = false,
  headerSlot,
  showUsers = false,
  onCloseUsers,
  onLeaveUsers,
}: {
  startIndexingOnMount?: boolean;
  headerSlot?: React.ReactNode;
  /** Web mode only — render the user-management page as a content-area
   *  takeover instead of swapping out the whole shell. Keeps the sidebar
   *  + status bar around the users page. */
  showUsers?: boolean;
  /** WebUsers "Volver" button — pushes URL back to "/". */
  onCloseUsers?: () => void;
  /** State-only close for when the user is navigating elsewhere (sidebar
   *  click, command palette) — the new destination will push its own URL,
   *  so we must NOT push "/" first or history gets duplicate entries. */
  onLeaveUsers?: () => void;
}) {
  useAutoUpdateCheck();
  const showDevLog = import.meta.env.DEV;
  const {
    items,
    isIndexing,
    progress,
    tmdbProgress,
    metaRefreshProgress,
    watchProvidersProgress,
    completionSummary,
    dismissCompletion,
    indexError,
    clearIndexError,
    retryIndexing,
    requestIndexing,
    log,
    appendLog,
    clearLog,
    initialLoading,
    resetItems,
  } = useIndexing();

  // Drive the brand-mark animation from a body data-attribute so both the
  // sidebar wordmark and the mobile header logo react without prop drilling.
  // CSS in shell.css listens for `body[data-boxteam-indexing="true"]` and
  // accelerates the ring rotation.
  useEffect(() => {
    if (isIndexing) {
      document.body.setAttribute("data-boxteam-indexing", "true");
    } else {
      document.body.removeAttribute("data-boxteam-indexing");
    }
    return () => {
      document.body.removeAttribute("data-boxteam-indexing");
    };
  }, [isIndexing]);
  const { quitDialogVisible, activeCount, confirmQuit, cancelQuit } =
    useQuitHandler();
  const { startDownload, isDownloadPending } = useDownload();
  const {
    downloads,
    cancelDownload,
    pauseDownload,
    clearCompleted,
    retryDownload,
    openDownloadFolder,
    deleteDownload,
  } = useDownloads();
  const watchlist = useWatchlist();
  // Descubrir marks titles already on the FTP.
  const discoverLibraryKeys = useMemo(() => buildLibraryKeys(items), [items]);
  // null = not checked yet. One probe per app start / FTP settings save; the
  // Uploads tab reuses this result instead of running its own write test
  // (MKD + STOR + RETR + DELE) every time it is opened.
  const [ftpWriteState, setFtpWriteState] = useState<boolean | null>(null);
  const ftpWriteOk = ftpWriteState === true;
  const downloadMap = useMemo(
    () => new Map(downloads.map((d) => [fileKey(d), d])),
    [downloads],
  );
  const accounts = useFtpAccounts();
  const [accountFilter, setAccountFilter] = useAccountFilter(accounts);
  const defaultAccount = accounts.find((a) => a.is_default)?.id ?? MAIN_ACCOUNT;
  // Everything the tabs list and count comes from here, so narrowing to an
  // account happens before titles are grouped: a film in two accounts shows
  // the version the chosen one has. With a single account it is `items`.
  const accountItems = useMemo(
    () =>
      accountFilter == null
        ? items
        : items.filter((item) => accountOf(item) === accountFilter),
    [items, accountFilter],
  );
  const titleAccounts = useMemo(
    () =>
      accounts.length > 1
        ? accountsByTitle(accountItems, accounts.map((a) => a.id))
        : undefined,
    [accountItems, accounts],
  );
  const prefs = usePrefs();
  // Capture a stable snapshot of prefs at mount so the initial state lookups
  // below match the values we'll read in switchTab / popstate. `usePrefs`
  // keeps the live ref updated; we only need a one-shot read at mount.
  const initialPrefsRef = useRef<UserPrefs>(prefs);
  const [activeTab, setActiveTab] = useState<TabId>(() =>
    tabFromPathname(initialPrefsRef.current),
  );
  // Uploads live in the desktop app. Its web GUI shows the queue to admins
  // so it can be steered from a phone; other web users never poll it.
  const { user: webUser } = useAuth();
  const canSeeUploads = isTauri() || (!!webUser && webUser.role === "admin");
  const {
    uploads,
    paused: uploadsPaused,
    queueMode: uploadQueueMode,
    setQueueMode: setUploadQueueMode,
    ready: uploadsReady,
    cancelUpload,
    retryUpload,
    retryGroup,
    retryAllFailed,
    pauseUpload,
    resumeUpload,
    pauseAll: pauseAllUploads,
    resumeAll: resumeAllUploads,
    reorderUploads,
    deleteUpload,
    clearCompleted: clearCompletedUploads,
  } = useUploads({ enabled: canSeeUploads, watching: activeTab === "uploads" });
  // Keep the tab while there are uploads to show: a server that is briefly
  // unreachable at startup must not hide running or failed uploads. On the
  // web it only appears in queue mode, when the desktop app hosting it has
  // uploads (without queue mode the web has no uploads, as before).
  const uploadsTabVisible = isTauri()
    ? ftpWriteState === true || uploads.length > 0
    : canSeeUploads && uploadQueueMode && uploads.length > 0;
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const isMobile = useIsMobile();
  const [filters, setFilters] = useState<Filters>(() => {
    const initialPrefs = initialPrefsRef.current;
    const initialTab = tabFromPathname(initialPrefs);
    const tabDefaultSort = isSortableTab(initialTab)
      ? initialPrefs.defaultSort[initialTab]
      : "added-desc";
    return isTauri()
      ? defaultFilters(initialTab, initialPrefs)
      : filtersFromSearchParams(tabDefaultSort);
  });
  // Badge on the mobile filter button. Search has its own visible box on
  // mobile, so it isn't counted here (same rule as FilterChipRow).
  const mobileFilterCount = [
    filters.releaseType,
    filters.resolution,
    filters.hdr,
    filters.codec,
    filters.genre,
    filters.platform,
  ].filter(Boolean).length;
  const [showSettings, setShowSettings] = useState<boolean>(
    () => !isTauri() && typeof window !== "undefined" && window.location.pathname === "/ajustes",
  );
  // Section Settings should open on (e.g. the Uploads tab's Telegram guide).
  const [settingsFocus, setSettingsFocus] = useState<"telegram" | "peticiones" | "notices" | "plex" | null>(null);
  useEffect(() => {
    if (!showSettings) setSettingsFocus(null);
  }, [showSettings]);
  const [showLog, setShowLog] = useState(false);
  const [selected, setSelected] = useState<MediaItem | null>(null);
  const [selectedGroupedView, setSelectedGroupedView] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());

  // Watchlist has its own selecting state — IDs reference watchlist rows
  // (not media items) and the bulk action is "remove from watchlist", not
  // "fix match". Lifted here so the Library toolbar can render the
  // controls in the same place as the Movies/TV tabs.
  const [watchlistSelecting, setWatchlistSelecting] = useState(false);
  // Ids the Watchlist tab currently shows (after its search/filters). "Select
  // all" must only pick these — selecting hidden rows made "Remove (N)"
  // silently delete titles the user couldn't see.
  const [watchlistVisibleIds, setWatchlistVisibleIds] = useState<number[]>([]);
  const handleWatchlistVisibleIds = useCallback((ids: number[]) => {
    setWatchlistVisibleIds(ids);
    // Drop checks on rows a filter just hid, for the same reason.
    const visible = new Set(ids);
    setWatchlistCheckedIds((prev) => {
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, []);
  const [watchlistShowAdd, setWatchlistShowAdd] = useState(false);
  // Title being added from a detail page while there is no quality profile
  // yet: the add modal opens on its "Nuevo perfil" step for it.
  const [watchlistAddPreset, setWatchlistAddPreset] =
    useState<AddWatchlistParams | null>(null);
  const [watchlistCheckedIds, setWatchlistCheckedIds] = useState<Set<number>>(
    new Set(),
  );
  const exitWatchlistSelect = () => {
    setWatchlistSelecting(false);
    setWatchlistCheckedIds(new Set());
  };
  const toggleWatchlistCheck = (id: number) =>
    setWatchlistCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [showBulkFix, setShowBulkFix] = useState(false);
  const [refreshingLibrary, setRefreshingLibrary] = useState(false);
  const [tvShow, setTvShow] = useState<MediaItem | null>(null);
  const [fixMatchRequest, setFixMatchRequest] = useState<{
    itemIds: number[];
    initialQuery: string;
    initialMediaType: "movie" | "tv" | "documentary";
  } | null>(null);
  const [movieView, setMovieView] = useState<"grouped" | "files">(
    () => initialPrefsRef.current.defaultMovieView,
  );
  const [tvView, setTvView] = useState<"shows" | "episodes">(
    () => initialPrefsRef.current.defaultTvView,
  );
  // "Todo" groups by title too (one card per film / show) so a series with
  // ten new episodes no longer fills the first rows with the same poster.
  const [allView, setAllView] = useState<"grouped" | "files">(() => {
    try {
      const v = localStorage.getItem("boxteam-all-view");
      return v === "files" ? "files" : "grouped";
    } catch {
      return "grouped";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("boxteam-all-view", allView);
    } catch {
      /* storage unavailable — view just won't persist */
    }
  }, [allView]);
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | undefined>(
    undefined,
  );
  const [visibleRange, setVisibleRange] = useState<{
    start: number;
    end: number;
  }>({ start: 0, end: 0 });
  // Ref, not state — updated by the grid on every scroll tick. Keeping
  // this out of React state avoids re-rendering the entire Library tree
  // every time the user moves the scroll by one row (kills perf on iOS).
  const firstVisibleIndexRef = useRef(0);
  // Active rail letter — updated by the grid only when the bucket actually
  // changes (~once per row of scroll), so this state change fires a few
  // times per second of scrolling instead of every frame.
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  // Saved grid scroll position so that closing a detail / TV-show takeover
  // returns the user to roughly the same row instead of snapping to the top.
  // Set by handleCardSelect, cleared by switchTab and after the grid consumes
  // it via onInitialScrollConsumed.
  const [restoreGridIndex, setRestoreGridIndex] = useState(0);
  // After a rail click we lock the highlight to the clicked letter so the
  // user always sees their click confirmed. Auto-clears after 1.5s — long
  // enough to cover the smooth-scroll animation, short enough that genuine
  // user scrolling takes over quickly.
  const [pinnedLetter, setPinnedLetter] = useState<string | null>(null);
  const pinTimerRef = useRef<number | null>(null);
  const [showMobileNavMenu, setShowMobileNavMenu] = useState(false);
  const mobileNavMenuRef = useRef<HTMLDivElement>(null);
  // The ES/EN switch is remembered in this browser; without a stored choice
  // the server's default language (loaded below) applies.
  const [language, setLanguageState] = useState<AppLanguage>(
    () => readLanguagePref() ?? "es",
  );
  const setLanguage = useCallback((next: AppLanguage) => {
    setLanguageState(next);
    writeLanguagePref(next);
  }, []);
  const ratingOrder = useRatingOrder();
  const ratingsRefresh = useRatingsRefresh();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [ftpHost, setFtpHost] = useState<string | null>(null);
  const [badgeMap, setBadgeMap] = useState<Record<number, MediaBadge>>({});
  const [badgeRefreshTick, setBadgeRefreshTick] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const hasStartedInitialIndexRef = useRef(false);
  const badgeRequestIdRef = useRef(0);

  // Pre-fetch config so Settings opens instantly when the user clicks the button.
  // Pre-fetch the library so cold loads don't flash the empty state.
  useEffect(() => {
    prefetchConfig();
    prefetchMedia();
  }, []);

  // Fetch FTP host once to populate the status bar.
  useEffect(() => {
    let cancelled = false;
    getConfig<{ ftp?: { host?: string } | null } | null>()
      .then((cfg) => {
        if (cancelled) return;
        const host = cfg?.ftp?.host;
        if (typeof host === "string" && host.trim()) {
          setFtpHost(host.trim());
        }
      })
      .catch(() => {
        // No config or unauthenticated — leave host null.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Cmd/Ctrl+K opens the command palette globally.
  useCommandKey(() => setCommandPaletteOpen((open) => !open));

  // Global Esc handler: close the topmost open panel in z-order so users can
  // always back out without hunting for an × button. Order matches stacking:
  // bulk fix > fix match > settings > tv show > detail > filter sheet > command
  // palette. Skip when typing in an input so it doesn't steal expected behavior.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (showBulkFix) {
        setShowBulkFix(false);
      } else if (fixMatchRequest) {
        setFixMatchRequest(null);
      } else if (showSettings) {
        setShowSettings(false);
      } else if (tvShow) {
        setTvShow(null);
      } else if (selected) {
        setSelected(null);
      } else if (filterSheetOpen) {
        setFilterSheetOpen(false);
      } else if (commandPaletteOpen) {
        setCommandPaletteOpen(false);
      } else if (showLog) {
        setShowLog(false);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    showBulkFix,
    fixMatchRequest,
    showSettings,
    tvShow,
    selected,
    filterSheetOpen,
    commandPaletteOpen,
    showLog,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    const check = () => {
      checkWritableAccounts()
        .then((ok) => setFtpWriteState(ok))
        .catch(() => setFtpWriteState(false));
    };
    check();
    // Re-check when FTP settings are saved, so the Uploads tab appears or
    // disappears without restarting the app.
    window.addEventListener(FTP_CONFIG_SAVED_EVENT, check);
    return () => window.removeEventListener(FTP_CONFIG_SAVED_EVENT, check);
  }, []);

  useEffect(() => {
    if (activeTab !== "uploads") return;
    // Desktop: once the write probe answered. Web: only users who may not
    // see the queue (an admin keeps the page, e.g. after clearing it).
    const hide = isTauri()
      ? ftpWriteState !== null && !uploadsTabVisible
      : !!webUser && (!canSeeUploads || (uploadsReady && !uploadQueueMode));
    if (hide) switchTab("all");
  }, [ftpWriteState, uploadsTabVisible, activeTab, webUser, canSeeUploads, uploadsReady, uploadQueueMode]);

  // Sync activeTab with browser back/forward in web mode.
  useEffect(() => {
    if (isTauri()) return;
    const handlePop = () => {
      // /ajustes deep-link → show settings overlay. Any other path closes it.
      const onSettingsUrl = window.location.pathname === "/ajustes";
      setShowSettings(onSettingsUrl);
      if (onSettingsUrl) return;
      // /usuarios is handled by the outer WebRouter; don't reset library
      // state (tab/filters/selection) while the users takeover is active.
      if (window.location.pathname === "/usuarios") return;
      const tab = tabFromPathname(prefs);
      setActiveTab(tab);
      // Resolve any detail segment in the URL to the matching item — leaves
      // selected/tvShow null when the URL is a list view.
      const detailId = detailIdFromPath();
      if (detailId != null) {
        const match = findByTmdbId(items, detailId, defaultAccount);
        if (match) {
          const isTV = isShowItem(match);
          if (isTV) {
            setTvShow(match);
            setSelected(null);
          } else {
            setSelected(match);
            setTvShow(null);
            setSelectedGroupedView(false);
          }
        } else {
          setSelected(null);
          setTvShow(null);
        }
      } else {
        setSelected(null);
        setSelectedGroupedView(false);
        setTvShow(null);
      }
      setSelecting(false);
      setCheckedIds(new Set());
      const fallbackSort = isSortableTab(tab)
        ? prefs.defaultSort[tab]
        : "added-desc";
      setFilters(filtersFromSearchParams(fallbackSort));
      setMovieView(prefs.defaultMovieView);
      setTvView(prefs.defaultTvView);
      setFilterDrawerOpen(false);
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, [items, prefs]);

  // Initial deep link — when the URL contains a detail id but items haven't
  // resolved yet, this effect fires once they do and opens the right page.
  useEffect(() => {
    if (isTauri()) return;
    if (selected || tvShow) return;
    const detailId = detailIdFromPath();
    if (detailId == null) return;
    const match = findByTmdbId(items, detailId, defaultAccount);
    if (!match) return;
    const isTV = isShowItem(match);
    if (isTV) {
      setTvShow(match);
    } else {
      setSelected(match);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // Sync filters + page into URL query string (web mode only, replaceState so
  // the tab pushState history is not polluted with every filter keystroke).
  useEffect(() => {
    if (isTauri()) return;
    // Don't pollute /ajustes or /usuarios with filter query strings —
    // neither page has filter state of its own.
    if (window.location.pathname === "/ajustes") return;
    if (window.location.pathname === "/usuarios") return;
    const tabDefaultSort = isSortableTab(activeTab)
      ? prefs.defaultSort[activeTab]
      : "added-desc";
    const qs = filtersToSearchParams(filters, tabDefaultSort);
    window.history.replaceState({}, "", window.location.pathname + qs);
  }, [filters, activeTab, prefs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync showSettings state → URL (web mode). Opening pushes /ajustes;
  // closing pops back to the previous entry so the browser back button
  // returns to wherever the user came from.
  useEffect(() => {
    if (isTauri()) return;
    const onSettingsUrl = window.location.pathname === "/ajustes";
    if (showSettings && !onSettingsUrl) {
      window.history.pushState({}, "", "/ajustes");
    } else if (!showSettings && onSettingsUrl) {
      // We were on /ajustes and someone closed Settings without using the
      // back button — restore the active tab in the URL.
      const tabDefaultSort = isSortableTab(activeTab)
        ? prefs.defaultSort[activeTab]
        : "added-desc";
      const target =
        TAB_SLUGS[activeTab] +
        filtersToSearchParams(filters, tabDefaultSort);
      window.history.pushState({}, "", target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings]);

  useEffect(() => {
    if (!startIndexingOnMount || hasStartedInitialIndexRef.current) {
      return;
    }

    // Mark it started only when the timer fires: StrictMode (dev) mounts,
    // cleans up and re-runs this effect, and marking it before would cancel
    // the first timer and skip the second.
    const timer = window.setTimeout(() => {
      hasStartedInitialIndexRef.current = true;
      requestIndexing().catch(console.error);
    }, 0);

    return () => window.clearTimeout(timer);
  }, [startIndexingOnMount]);

  const getTvEpisodes = (show: MediaItem): MediaItem[] => {
    return items.filter((ep) =>
      isShowItem(ep)
        ? show.tmdb_id
          ? ep.tmdb_id === show.tmdb_id
          : (ep.title ?? ep.filename) === (show.title ?? show.filename)
        : false,
    );
  };

  // Manual refresh runs the same cycle as the automatic 15-minute one: the
  // backend re-indexes, then tops up missing metadata, ratings and
  // streaming platforms (see `start_indexing`).
  const libraryBusy = isIndexing || refreshingLibrary;
  const refreshLibrary = async () => {
    if (libraryBusy) return;
    setRefreshingLibrary(true);
    try {
      // If a pass is already running (often the scheduler's, right after
      // launch) this returns at once and the button follows that pass.
      await requestIndexing();
    } catch (error) {
      console.error("Failed to refresh library:", error);
    } finally {
      setRefreshingLibrary(false);
    }
  };

  // Add from a detail page. Without any quality profile the title can't be
  // followed properly, so invite the user to create one first (same modal
  // as "Agregar" in Seguimiento, already on that title).
  const addToWatchlistFromItem = async (params: AddWatchlistParams) => {
    const profiles = await call<QualityProfile[]>("get_quality_profiles");
    if (profiles.length === 0) {
      setWatchlistAddPreset(params);
      return;
    }
    await watchlist.add(params);
  };

  const removeFromWatchlistByTmdb = async (tmdbId: number) => {
    const entry = watchlist.items.find((i) => i.tmdb_id === tmdbId);
    if (entry) await watchlist.remove(entry.id);
  };

  const switchTab = (tab: TabId) => {
    // Close any takeovers first — Settings / user-management paint on top
    // of the library content, so without this the new tab would render
    // underneath and the click would look like a no-op.
    if (showSettings) setShowSettings(false);
    if (showUsers && onLeaveUsers) onLeaveUsers();
    setActiveTab(tab);
    if (!isTauri()) {
      window.history.pushState({}, "", TAB_SLUGS[tab]);
    }
    setSelected(null);
    setSelectedGroupedView(false);
    setTvShow(null);
    setSelecting(false);
    setCheckedIds(new Set());
    exitWatchlistSelect();
    setFilters(defaultFilters(tab, prefs));
    setMovieView(prefs.defaultMovieView);
    setTvView(prefs.defaultTvView);
    setFilterDrawerOpen(false);
    // Reset jump + active-letter state so the next grid mounts at the top
    // instead of re-running a stale scrollToIndex from the previous tab.
    setJumpRequest(undefined);
    setPinnedLetter(null);
    if (pinTimerRef.current) {
      window.clearTimeout(pinTimerRef.current);
      pinTimerRef.current = null;
    }
    setActiveLetter(null);
    firstVisibleIndexRef.current = 0;
    setVisibleRange({ start: 0, end: 0 });
    setRestoreGridIndex(0);
  };

  const handleCardSelect = useCallback(
    (item: MediaItem) => {
      // Remember the grid's current scroll position so we can return to the
      // same row when the user closes the detail / TV-show takeover. Captured
      // before any state mutation that triggers re-render.
      setRestoreGridIndex(firstVisibleIndexRef.current);
      const isTV = isShowItem(item);
      if (isTV) {
        setTvShow(item);
      } else {
        setSelectedGroupedView(
          (isFilmType(activeTab) && movieView === "grouped") ||
            (activeTab === "all" && allView === "grouped"),
        );
        setSelected(item);
      }
      // Push a deep-linkable URL when we have a tmdb_id (web mode only —
      // Tauri has no URL bar so it's a no-op). Falls back to the file's db
      // id under `/file/<n>` when there's no tmdb match.
      if (!isTauri() && item.tmdb_id) {
        const slug =
          item.media_type === "documentary"
            ? TAB_SLUGS.documentary
            : isTV
              ? TAB_SLUGS[item.media_type === "classic_tv" ? "classic_tv" : "tv"]
              : TAB_SLUGS[item.media_type === "classic" ? "classic" : "movie"];
        const target = `${slug}/${item.tmdb_id}`;
        if (window.location.pathname !== target) {
          window.history.pushState({}, "", target);
        }
      }
    },
    [activeTab, movieView, allView],
  );

  /** Pop the detail segment off the URL back to the tab list (web mode). */
  const popDetailFromUrl = () => {
    if (isTauri()) return;
    const tabSlug = TAB_SLUGS[activeTab];
    if (window.location.pathname !== tabSlug) {
      window.history.pushState({}, "", tabSlug);
    }
  };

  /** Descubrir → the title's page in the library (with the tab's URL). */
  const handleOpenFromDiscover = (tmdbId: number, mediaType: "movie" | "tv") => {
    const found = items.find(
      (item) => item.tmdb_id === tmdbId && (item.tmdb_type === "tv" ? "tv" : "movie") === mediaType,
    );
    const targetTab: TabId =
      found?.media_type === "documentary" || found?.media_type === "classic" || found?.media_type === "classic_tv"
        ? found.media_type
        : mediaType === "movie" ? "movie" : "tv";
    switchTab(targetTab);
    if (found) handleCardSelect(found);
  };

  /** Request the Peticiones tab has to open (from the bell). */
  const [peticionToOpen, setPeticionToOpen] = useState<string | null>(null);
  /** The bell's notice about the totals leads to its switch. */
  const [showStatsShare, setShowStatsShare] = useState(false);
  const clearPeticionToOpen = useCallback(() => setPeticionToOpen(null), []);

  /** Bell → the request, the title's page or the downloads. */
  const openNotice = (notice: Notice) => {
    const target = noticeTarget(notice);
    if (target?.to === "request") {
      switchTab("peticiones");
      setPeticionToOpen(target.key);
    } else if (target?.to === "title") {
      handleOpenFromDiscover(target.tmdbId, target.mediaType);
    } else if (target?.to === "file") {
      const found = items.find((i) => i.ftp_path === target.ftpPath && i.account_id === target.accountId);
      if (found?.tmdb_id) handleOpenFromDiscover(found.tmdb_id, found.tmdb_type === "tv" ? "tv" : "movie");
      else switchTab("downloads");
    } else if (target?.to === "plex") {
      switchTab("watchlist");
    } else if (target?.to === "stats") {
      switchTab("stats");
      setShowStatsShare(true);
    } else if (target?.to === "plex_settings") {
      setSettingsFocus("plex");
      setShowSettings(true);
    } else if (target) {
      switchTab("downloads");
    }
  };
  const peticiones = usePeticionesLinks();
  const telegramPending = useTelegramPending(peticiones.links, peticiones.connected);
  const notices = useNotices(language, openNotice);
  const bell = (
    <NoticesBell
      language={language}
      notices={notices}
      onOpen={openNotice}
      onOpenSettings={() => {
        setSettingsFocus("notices");
        setShowSettings(true);
      }}
      onLinkTelegram={telegramPending == null ? undefined : () => openTelegramLink(telegramPending)}
    />
  );

  const handleNavigateFromWatchlist = (tmdbId: number, mediaType: string) => {
    const found = findByTmdbId(items, tmdbId, defaultAccount);
    setActiveTab(
      found?.media_type === "classic" || found?.media_type === "classic_tv"
        ? found.media_type
        : mediaType !== "movie" ? "tv" : "movie",
    );
    if (found) handleCardSelect(found);
  };

  const mergeBadges = useCallback((fresh: Record<number, MediaBadge>) => {
    setBadgeMap((prev) => ({ ...prev, ...fresh }));
  }, []);
  const { confirmDownload, dialogRequest, chooseDuplicate } =
    useDuplicateDownloadGuard({ badgeMap, onBadges: mergeBadges });

  /** A complete copy the user asked to download again, awaiting confirmation. */
  const [redownloadItem, setRedownloadItem] = useState<MediaItem | null>(null);

  /**
   * Download one item, asking first if it is already on Plex/Emby. With
   * `replace` (the file is already downloaded) it asks to confirm instead.
   */
  const guardedDownload = async (
    item: MediaItem,
    options?: DownloadOptions,
  ): Promise<number> => {
    if (isDownloadPending(fileKey(item))) return -1;
    if (options?.replace) {
      setRedownloadItem(item);
      return -1;
    }
    const [confirmed] = await confirmDownload([item]);
    if (!confirmed) return -1;
    return startDownload(confirmed);
  };

  const copyOf = (ep: MediaItem) =>
    localCopyOf(downloadMap.get(fileKey(ep)), badgeMap[ep.id], isDownloadPending(fileKey(ep)));

  const handleDownloadSeason = async (seasonEpisodes: MediaItem[]) => {
    // Complete copies are skipped; broken ones (wrong size) are fetched again.
    const pending = seasonEpisodes.filter((ep) => needsDownload(copyOf(ep)));
    const episodes = await confirmDownload(pending);
    for (const ep of episodes) {
      if (!needsDownload(copyOf(ep))) continue;
      await startDownload(ep);
    }
  };

  const toggleCheck = useCallback((id: number) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);

  const exitSelect = () => {
    setSelecting(false);
    setCheckedIds(new Set());
  };

  const isSeriesTab = isTvType(activeTab) || activeTab === "documentary";
  const useGroupedMovies =
    (isFilmType(activeTab) && movieView === "grouped") ||
    (activeTab === "all" && allView === "grouped");
  const useEpisodeList = isTvType(activeTab) && tvView === "episodes";

  // Pre-parse tmdb_genres once per items change so filter() never calls JSON.parse.
  const parsedGenreMap = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const item of items) {
      const gs = item.tmdb_genres;
      map.set(
        item.id,
        gs
          ? typeof gs === "string"
            ? (JSON.parse(gs) as number[])
            : gs
          : [],
      );
    }
    return map;
  }, [items]);

  // Same trick for tmdb_watch_providers (filter-by-platform).
  const parsedPlatformMap = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const item of items) {
      const ps = item.tmdb_watch_providers;
      map.set(
        item.id,
        ps
          ? typeof ps === "string"
            ? (JSON.parse(ps) as number[])
            : ps
          : [],
      );
    }
    return map;
  }, [items]);

  // Best version first, so «Versiones disponibles» lists them by quality.
  const getMovieVersions = (movie: MediaItem): MediaItem[] =>
    items
      .filter(
        (entry) =>
          isFilmType(entry.media_type) &&
          (movie.tmdb_id
            ? entry.tmdb_id === movie.tmdb_id
            : (entry.title ?? entry.filename) ===
              (movie.title ?? movie.filename)),
      )
      .sort((a, b) => compareVersions(a, b, defaultAccount));

  // Memoised so the memos that depend on it (sidebar, command palette)
  // don't rebuild on every Library render.
  // Peticiones and Listas only show once a request server is set up in Settings.
  const peticionesTabVisible = peticiones.links.length > 0;
  const peticionesOpen = usePeticionesOpenCount(peticiones.connected);
  const visibleTabs = useMemo(
    () =>
      TABS.filter(
        (tab) =>
          (tab.id !== "uploads" || uploadsTabVisible) &&
          ((tab.id !== "peticiones" && tab.id !== "lists") || peticionesTabVisible),
      ),
    [uploadsTabVisible, peticionesTabVisible],
  );
  useEffect(() => {
    if ((activeTab === "peticiones" || activeTab === "lists") && !peticiones.loading && !peticionesTabVisible) {
      switchTab("all");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, peticiones.loading, peticionesTabVisible]);
  const mobileBottomTabs = visibleTabs.filter((tab) =>
    (["all", "movie", "tv", "watchlist", "downloads"] as TabId[]).includes(
      tab.id,
    ),
  );

  // Library-tab counts only depend on the items, so they live in their own
  // memo: the combined one below re-runs on every download progress tick,
  // and de-duplicating 20 000 titles four times per tick was the main cost
  // of the Library while a download was running.
  const libraryTabCounts = useMemo(() => {
    const byTab: Record<"movie" | "classic" | "tv" | "classic_tv" | "documentary", MediaItem[]> = {
      movie: [],
      classic: [],
      tv: [],
      classic_tv: [],
      documentary: [],
    };
    for (const item of accountItems) {
      for (const id of ["movie", "classic", "tv", "classic_tv", "documentary"] as const) {
        if (tabFilter(item, id)) byTab[id].push(item);
      }
    }
    return {
      // Match the header count: grouped view counts titles, the files view
      // counts files.
      all: allView === "grouped" ? deduplicateByTitle(accountItems, defaultAccount).length : accountItems.length,
      movie: deduplicateByTitle(byTab.movie, defaultAccount).length,
      classic: deduplicateByTitle(byTab.classic, defaultAccount).length,
      tv: deduplicateByTitle(byTab.tv, defaultAccount).length,
      classic_tv: deduplicateByTitle(byTab.classic_tv, defaultAccount).length,
      documentary: deduplicateByTitle(byTab.documentary, defaultAccount).length,
    };
  }, [accountItems, allView, defaultAccount]);

  const tabCounts = useMemo(
    () =>
      visibleTabs.reduce(
        (acc, t) => {
          switch (t.id) {
            case "all":
              acc[t.id] = libraryTabCounts.all;
              break;
            case "downloads":
              acc[t.id] = downloads.filter(
                (d) => d.status === "queued" || d.status === "downloading",
              ).length;
              break;
            case "uploads":
              acc[t.id] = uploads.filter(
                (u) => u.status === "queued" || u.status === "uploading",
              ).length;
              break;
            case "movie":
            case "classic":
            case "tv":
            case "classic_tv":
            case "documentary":
              acc[t.id] = libraryTabCounts[t.id];
              break;
            case "watchlist":
              acc[t.id] = watchlist.items.length;
              break;
            case "peticiones":
              acc[t.id] = peticionesOpen ?? 0;
              break;
          }
          return acc;
        },
        {} as Record<TabId, number>,
      ),
    [visibleTabs, downloads, uploads, libraryTabCounts, watchlist.items.length, peticionesOpen],
  );

  const tabItems = useMemo(
    () => accountItems.filter((item) => tabFilter(item, activeTab)),
    [activeTab, accountItems],
  );

  const tabItemsForDisplay = useMemo(() => {
    if (isSeriesTab && !useEpisodeList) return deduplicateByTitle(tabItems, defaultAccount);
    if (useGroupedMovies) return deduplicateByTitle(tabItems, defaultAccount);
    return tabItems;
  }, [isSeriesTab, tabItems, useEpisodeList, useGroupedMovies, defaultAccount]);

  const filterableItems = useMemo(
    () => (useGroupedMovies ? tabItems : tabItemsForDisplay),
    [tabItems, tabItemsForDisplay, useGroupedMovies],
  );

  // Folded search text per item, built once per library change (and only
  // once someone searches) instead of folding five fields of every item on
  // every keystroke.
  const hasSearch = filters.search.trim() !== "";
  const searchHaystacks = useMemo(() => {
    if (!hasSearch) return null;
    const map = new Map<number, string>();
    for (const item of items) {
      map.set(
        item.id,
        foldForSearch(
          [
            item.tmdb_title ?? "",
            item.tmdb_title_en ?? "",
            item.title ?? "",
            item.release_group ?? "",
            item.filename,
          ].join("\n"),
        ),
      );
    }
    return map;
  }, [items, hasSearch]);

  const filtered = useMemo(() => {
    const q = foldForSearch(filters.search);
    // A pasted IMDb/TMDB id (or link) finds the titles that carry it; a bare
    // number also still matches as text ("1917", "300").
    const externalId = parseExternalId(filters.search);
    const matchingItems = filterableItems
      .filter((item) => {
        const matchesSearch =
          !q ||
          (externalId != null && matchesExternalId(externalId, item)) ||
          ((externalId == null ||
            (externalId.kind === "tmdb" && !externalId.explicit)) &&
          (
            searchHaystacks?.get(item.id) ??
            foldForSearch(
              [
                item.tmdb_title ?? "",
                item.tmdb_title_en ?? "",
                item.title ?? "",
                item.release_group ?? "",
                item.filename,
              ].join("\n"),
            )
          ).includes(q));
        const matchesGenre =
          !filters.genre ||
          (parsedGenreMap.get(item.id) ?? []).includes(Number(filters.genre));
        const matchesPlatform =
          !filters.platform ||
          (parsedPlatformMap.get(item.id) ?? []).includes(
            Number(filters.platform),
          );
        return (
          matchesSearch &&
          (!filters.releaseType ||
            normalizeReleaseType(item.release_type) === filters.releaseType) &&
          (!filters.resolution ||
            normalizeResolution(item.resolution) === filters.resolution) &&
          matchesHdrFilter(item.hdr, filters.hdr) &&
          (!filters.codec || normalizeCodec(item.codec) === filters.codec) &&
          matchesGenre &&
          matchesPlatform
        );
      });

    // Schwartzian transform: compute sort keys once per item instead of O(N log N) times.
    const sort = filters.sort;
    const needsTitleKey =
      sort === "title-desc" ||
      sort === "added-desc" ||
      sort === "title-asc" ||
      !sort;
    const isReleaseSort = sort === "release-desc" || sort === "release-asc";
    const keyed = matchingItems.map((item) => ({
      item,
      titleKey: needsTitleKey
        ? titleSortKey(getLocalizedTitle(item, language))
        : "",
      // Numeric/string keys computed once per item, not once per comparison.
      num:
        sort === "added-desc"
          ? getAddedTimestamp(item)
          : sort === "rating-desc"
            ? (resolveRating(item, ratingOrder)?.value ?? -1)
            : 0,
      release: isReleaseSort
        ? (item.tmdb_release_date ?? `${item.year ?? "0000"}-01-01`)
        : "",
    }));
    const cmp = TITLE_COLLATOR.compare;
    keyed.sort((a, b) => {
      switch (sort) {
        case "title-desc":
          return cmp(b.titleKey, a.titleKey);
        case "release-desc":
          return cmp(b.release, a.release);
        case "release-asc":
          return cmp(a.release, b.release);
        case "year-desc":
          return (b.item.year ?? 0) - (a.item.year ?? 0);
        case "year-asc":
          return (a.item.year ?? 0) - (b.item.year ?? 0);
        case "rating-desc":
          return b.num - a.num;
        case "added-desc":
          return b.num - a.num || cmp(a.titleKey, b.titleKey);
        default:
          return cmp(a.titleKey, b.titleKey);
      }
    });
    const sortedItems = keyed.map(({ item }) => item);

    return useGroupedMovies ? deduplicateByTitle(sortedItems, defaultAccount) : sortedItems;
  }, [filterableItems, filters, language, parsedGenreMap, parsedPlatformMap, searchHaystacks, useGroupedMovies, ratingOrder, defaultAccount]);

  // Empty-state copy: distinguish "your search/filters matched nothing" from
  // "this tab has no content at all" (only the latter points at folder types).
  const hasNonSearchFilters =
    filters.releaseType !== "" ||
    filters.resolution !== "" ||
    filters.hdr !== "" ||
    filters.codec !== "" ||
    filters.genre !== "" ||
    filters.platform !== "";
  // Mobile: the grouped/files (or shows/episodes) switch is a compact
  // two-icon control next to the search box instead of a full-width row
  // under the title.
  type MobileViewMode = {
    id: string;
    label: string;
    icon: typeof List;
    active: boolean;
    select: () => void;
  };
  const mobileViewModes: MobileViewMode[] | null =
    isTvType(activeTab)
      ? [
          {
            id: "shows",
            label: t(language, "library.shows"),
            icon: Layers,
            active: tvView === "shows",
            select: () => setTvView("shows"),
          },
          {
            id: "episodes",
            label: t(language, "library.episodes"),
            icon: List,
            active: tvView === "episodes",
            select: () => setTvView("episodes"),
          },
        ]
      : isFilmType(activeTab) || activeTab === "all"
        ? (["grouped", "files"] as const).map((mode) => ({
            id: mode,
            label: t(
              language,
              mode === "grouped" ? "library.grouped" : "library.files",
            ),
            icon: mode === "grouped" ? Layers : List,
            active: (activeTab === "all" ? allView : movieView) === mode,
            select: () =>
              activeTab === "all" ? setAllView(mode) : setMovieView(mode),
          }))
        : null;

  const viewResetKey = `${activeTab}:${filters.search}:${filters.releaseType}:${filters.resolution}:${filters.hdr}:${filters.codec}:${filters.genre}:${filters.platform}:${filters.sort}:${tvView}:${movieView}:${allView}:${accountFilter}`;

  const isAlphaSort =
    filters.sort === "title-asc" || filters.sort === "title-desc";
  const showAlphaRail =
    isAlphaSort &&
    filtered.length > 0 &&
    activeTab !== "downloads" &&
    activeTab !== "uploads" &&
    activeTab !== "watchlist" &&
    activeTab !== "peticiones" &&
    activeTab !== "stats" &&
    activeTab !== "lists" &&
    activeTab !== "discover";
  const alphaIndex = useMemo(
    () => (showAlphaRail ? buildAlphaIndex(filtered, language) : null),
    [filtered, language, showAlphaRail],
  );
  const alphaIndexRef = useRef(alphaIndex);
  useEffect(() => {
    alphaIndexRef.current = alphaIndex;
  }, [alphaIndex]);
  const handleAlphaJump = useCallback((letter: string) => {
    const current = alphaIndexRef.current;
    if (!current) return;
    const idx = current[letter];
    if (idx == null) return;
    setJumpRequest({ index: idx, tick: Date.now() });
    setPinnedLetter(letter);
    // Auto-clear after the smooth-scroll settles. After this the rail
    // highlight follows the scroll-driven activeLetter signal again.
    if (pinTimerRef.current) window.clearTimeout(pinTimerRef.current);
    pinTimerRef.current = window.setTimeout(() => {
      setPinnedLetter(null);
      pinTimerRef.current = null;
    }, 1500);
  }, []);

  // Cancel any pending pin timer on unmount.
  useEffect(() => {
    return () => {
      if (pinTimerRef.current) window.clearTimeout(pinTimerRef.current);
    };
  }, []);

  // Stable callbacks for the grid so its memo holds across Library re-renders
  // (which happen ~6-7×/sec during scroll due to visibleRange + activeLetter
  // state updates). Without these, every Library render re-creates inline
  // arrows and the grid's memo bails out, costing a full virtual-row remap
  // per render.
  const handleVisibleRangeChange = useCallback((start: number, end: number) => {
    setVisibleRange({ start, end });
  }, []);
  const handleFirstVisibleIndexChange = useCallback((idx: number) => {
    firstVisibleIndexRef.current = idx;
  }, []);
  // Only setState the active letter when the alpha rail is actually shown.
  // Otherwise every row crossed during scroll triggers a useless re-render
  // (especially bad on the All tab with sort = "Recently added" where every
  // row tends to start with a different letter).
  const showAlphaRailRef = useRef(showAlphaRail);
  useEffect(() => {
    showAlphaRailRef.current = showAlphaRail;
    if (!showAlphaRail) setActiveLetter(null);
  }, [showAlphaRail]);
  const handleActiveLetterChange = useCallback((letter: string) => {
    if (showAlphaRailRef.current) setActiveLetter(letter);
  }, []);
  const handleInitialScrollConsumed = useCallback(() => {
    setRestoreGridIndex(0);
  }, []);

  // Visible-window items drive badge fetching — only request badges for what
  // the user can see (or recently scrolled past). `badgeMap` caches results
  // by id, so previously-seen cards keep their badges while we refetch the
  // current window.
  const visibleItems = useMemo(
    () => filtered.slice(visibleRange.start, visibleRange.end),
    [filtered, visibleRange],
  );
  const badgePayload = useMemo(
    () =>
      visibleItems.map(toBadgeQuery),
    [visibleItems],
  );
  const badgeWindowKey = useMemo(
    () => visibleItems.map((item) => item.id).join(","),
    [visibleItems],
  );

  const ghostBtn: React.CSSProperties = {
    padding: isMobile ? "9px 14px" : "7px 14px",
    minHeight: isMobile ? 40 : undefined,
    borderRadius: "var(--radius-full)",
    border:
      "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
    background: "color-mix(in srgb, var(--color-surface) 84%, transparent)",
    color: "var(--color-text-muted)",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 500,
    display: "flex",
    alignItems: "center",
    gap: 6,
    transition: "color 0.18s ease, background 0.18s ease",
  };

  const primaryBtn: React.CSSProperties = {
    padding: isMobile ? "9px 14px" : "7px 14px",
    minHeight: isMobile ? 40 : undefined,
    borderRadius: "var(--radius-full)",
    border: "none",
    background: "var(--color-primary)",
    color: "#fff",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 600,
    display: "flex",
    alignItems: "center",
    gap: 6,
  };

  const iconButton: React.CSSProperties = {
    width: 40,
    height: 40,
    borderRadius: 999,
    border:
      "1px solid color-mix(in srgb, var(--color-border) 84%, transparent)",
    background: "color-mix(in srgb, var(--color-surface) 94%, transparent)",
    color: "var(--color-text-muted)",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "inset 0 1px 0 color-mix(in srgb, white 4%, transparent)",
  };

  const sectionTitle: Record<TabId, string> = {
    all: t(language, "nav.all"),
    movie: t(language, "nav.movies"),
    classic: t(language, "nav.classics"),
    tv: t(language, "nav.tv"),
    classic_tv: t(language, "nav.classicTv"),
    documentary: t(language, "nav.docs"),
    downloads: t(language, "nav.downloads"),
    watchlist: t(language, "nav.watchlist"),
    uploads: t(language, "nav.uploads" as never),
    peticiones: t(language, "nav.peticiones"),
    stats: t(language, "nav.stats"),
    lists: t(language, "nav.lists"),
    discover: t(language, "nav.discover"),
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [viewResetKey]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!mobileNavMenuRef.current?.contains(event.target as Node)) {
        setShowMobileNavMenu(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    call<{
      default_language?: AppLanguage;
      rating_source_order?: string;
    }>("get_config")
      .then((config) => {
        if (cancelled) return;
        if (
          readLanguagePref() === null &&
          (config.default_language === "es" || config.default_language === "en")
        ) {
          setLanguageState(config.default_language);
        }
        if (config.rating_source_order) {
          setRatingOrder(config.rating_source_order);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tagName = target.tagName;
      return (
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        target.isContentEditable
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const editableTarget = isEditableTarget(event.target);
      const hasOverlayOpen = !!(
        showSettings ||
        showLog ||
        selected ||
        tvShow ||
        fixMatchRequest
      );

      if (hasOverlayOpen && event.key !== "Escape") return;

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        const tab = (
          {
            "1": "all",
            "2": "movie",
            "3": "tv",
            "4": "documentary",
            "5": "downloads",
            "6": "classic",
            "7": "classic_tv",
          } as const
        )[event.key as "1" | "2" | "3" | "4" | "5" | "6" | "7"];
        if (tab) {
          event.preventDefault();
          switchTab(tab);
          return;
        }
      }

      if (event.key === "Escape") {
        if (fixMatchRequest) {
          event.preventDefault();
          setFixMatchRequest(null);
          return;
        }
        if (showSettings) {
          event.preventDefault();
          setShowSettings(false);
          return;
        }
        if (showLog) {
          event.preventDefault();
          setShowLog(false);
          return;
        }
        if (selected) {
          event.preventDefault();
          setSelected(null);
          return;
        }
        if (tvShow) {
          event.preventDefault();
          setTvShow(null);
          return;
        }
        if (selecting) {
          event.preventDefault();
          exitSelect();
          return;
        }
        if (editableTarget) {
          (event.target as HTMLElement).blur();
        }
        return;
      }

      if (editableTarget || hasOverlayOpen) return;

      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTab,
    fixMatchRequest,
    selected,
    selecting,
    showLog,
    showSettings,
    tvShow,
  ]);

  useEffect(() => {
    if (
      activeTab === "downloads" ||
      activeTab === "watchlist" ||
      activeTab === "peticiones" ||
      activeTab === "stats" ||
      activeTab === "lists" ||
      activeTab === "discover"
    )
      return;

    const triggerRefresh = () => setBadgeRefreshTick((prev) => prev + 1);
    const intervalId = window.setInterval(triggerRefresh, 30000);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerRefresh();
      }
    };

    const onFocus = () => {
      triggerRefresh();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [activeTab]);

  useEffect(() => {
    if (
      activeTab === "downloads" ||
      activeTab === "watchlist" ||
      activeTab === "peticiones" ||
      activeTab === "stats" ||
      activeTab === "lists" ||
      activeTab === "discover" ||
      badgePayload.length === 0
    )
      return;
    const startedAt = Date.now();
    const requestId = ++badgeRequestIdRef.current;
    const run = async () => {
      const mergedResults: Array<MediaBadgeResult> = [];

      let cursor = 0;
      const workers = Math.min(6, badgePayload.length);

      const worker = async () => {
        while (true) {
          if (requestId !== badgeRequestIdRef.current) return;
          const index = cursor;
          cursor += 1;
          if (index >= badgePayload.length) return;

          try {
            const single = await call<
              Array<MediaBadgeResult>
            >("check_media_badges", {
              items: [badgePayload[index]],
            });
            if (single[0]) {
              const result = single[0];
              mergedResults.push(result);

              if (requestId !== badgeRequestIdRef.current) return;
              // Progressive UI update: paint badge as soon as each item resolves.
              setBadgeMap((prev) => ({
                ...prev,
                [result.id]: fromBadgeResult(result),
              }));
            }
          } catch {
            // Keep worker alive; failures are reported in aggregate below.
          }
        }
      };

      await Promise.all(Array.from({ length: workers }, () => worker()));
      if (requestId !== badgeRequestIdRef.current) return;

      const downloadedCount = mergedResults.filter(
        (result) => result.downloaded,
      ).length;
      const inServerCount = mergedResults.filter(
        (result) => result.in_emby,
      ).length;
      const inPlexCount = mergedResults.filter(
        (result) => result.plex_in_library,
      ).length;
      const inEmbyCount = mergedResults.filter(
        (result) => result.emby_in_library,
      ).length;
      const withImdb = visibleItems.filter(
        (item) => (item.imdb_id ?? "").trim().length > 0,
      ).length;
      const withTmdb = visibleItems.filter(
        (item) => item.tmdb_id != null,
      ).length;
      const elapsedMs = Date.now() - startedAt;
      appendLog(
        `🏷 Badge auto-check (${activeTab}) — items ${visibleRange.start}–${visibleRange.end}: ${mergedResults.length} items | local ${downloadedCount} | in_library ${inServerCount} | plex ${inPlexCount} | emby ${inEmbyCount} | imdb ${withImdb} | tmdb ${withTmdb} | ${elapsedMs}ms`,
      );
    };

    run().catch((error: unknown) => {
      if (requestId !== badgeRequestIdRef.current) return;
      const message =
        error instanceof Error
          ? error.message
          : String(error ?? "unknown error");
      appendLog(
        `⚠ Badge check failed (${activeTab}) — items ${visibleRange.start}–${visibleRange.end}: ${message}`,
      );
    });
  }, [activeTab, appendLog, badgeWindowKey, badgeRefreshTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // When TVShowPanel is open, check badges for ALL its episodes (not just the
  // deduplicated show card that appears in the visible window).
  const tvShowEpisodesKey = useMemo(() => {
    if (!tvShow) return "";
    return getTvEpisodes(tvShow)
      .map((ep) => ep.id)
      .sort((a, b) => a - b)
      .join(",");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvShow, items]);

  useEffect(() => {
    if (!tvShow || !tvShowEpisodesKey) return;
    const episodes = getTvEpisodes(tvShow);
    if (episodes.length === 0) return;

    const requestId = ++badgeRequestIdRef.current;

    const payload = episodes.map(toBadgeQuery);

    const run = async () => {
      let cursor = 0;
      const workers = Math.min(6, payload.length);

      const worker = async () => {
        while (true) {
          if (requestId !== badgeRequestIdRef.current) return;
          const index = cursor;
          cursor += 1;
          if (index >= payload.length) return;

          try {
            const single = await call<
              Array<MediaBadgeResult>
            >("check_media_badges", { items: [payload[index]] });

            if (single[0] && requestId === badgeRequestIdRef.current) {
              const result = single[0];
              setBadgeMap((prev) => ({
                ...prev,
                [result.id]: fromBadgeResult(result),
              }));
            }
          } catch {
            // keep worker alive
          }
        }
      };

      await Promise.all(Array.from({ length: workers }, () => worker()));
    };

    run().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvShowEpisodesKey, badgeRefreshTick]);

  // ─── Sidebar sections ─────────────────────────────────────────────────
  // Grouped nav for the desktop sidebar — Library tabs above Transfers.
  const shellLabels =
    language === "es"
      ? {
          library: "Librería",
          transfers: "Transferencias",
          navigation: "Navegación",
          actions: "Acciones",
        }
      : {
          library: "Library",
          transfers: "Transfers",
          navigation: "Navigation",
          actions: "Actions",
        };
  const sidebarSections: SidebarSection<TabId>[] = useMemo(() => {
    const libraryIds: TabId[] = ["all", "movie", "classic", "tv", "classic_tv", "documentary", "discover", "lists", "watchlist", "peticiones", "stats"];
    const transferIds: TabId[] = ["downloads", "uploads"];
    const toItem = (tab: (typeof TABS)[number]) => ({
      id: tab.id,
      label: t(language, tab.labelKey as never),
      icon: tab.icon,
      count: tabCounts[tab.id] ?? 0,
      // Library sections always show their count (an empty Documentales
      // reads "0"); transfers only show it while something is active. Not
      // before the first load lands, or every section would flash "0".
      showZero:
        libraryIds.includes(tab.id) &&
        tab.id !== "discover" &&
        tab.id !== "stats" &&
        tab.id !== "lists" &&
        (tab.id === "peticiones"
          ? peticionesOpen !== null
          : !(tab.id === "watchlist" ? watchlist.loading : initialLoading)),
    });
    return [
      {
        label: shellLabels.library,
        items: visibleTabs.filter((tab) => libraryIds.includes(tab.id)).map(toItem),
      },
      {
        label: shellLabels.transfers,
        items: visibleTabs.filter((tab) => transferIds.includes(tab.id)).map(toItem),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, tabCounts, visibleTabs, initialLoading, watchlist.loading, peticionesOpen]);

  // ─── Command palette items ────────────────────────────────────────────
  // Library item search for the palette, in its own memo: folding 4 000
  // titles used to re-run whenever the tab counts changed (every download
  // progress tick) or, through the unstable `visibleTabs`, on every render.
  const handleCardSelectRef = useRef(handleCardSelect);
  handleCardSelectRef.current = handleCardSelect;
  const commandSearchItems: CommandItem[] = useMemo(() => {
    const libraryLabel = shellLabels.library;
    // Library item search: cap to a sensible number to keep the palette snappy.
    return items.slice(0, 4000).map((item) => {
      const title = getLocalizedTitle(item, language);
      const year = item.year ?? "";
      const tag =
        item.media_type === "movie"
          ? language === "es"
            ? "Película"
            : "Movie"
          : item.media_type === "classic"
            ? t(language, "nav.classics")
          : item.media_type === "classic_tv"
            ? t(language, "nav.classicTv")
          : item.media_type === "tv"
            ? language === "es"
              ? "Serie"
              : "TV Show"
            : item.media_type === "documentary"
              ? language === "es"
                ? "Documental"
                : "Documentary"
              : "";
      return {
        id: `lib:${item.id}`,
        title,
        subtitle: [tag, year].filter(Boolean).join(" · "),
        icon:
          isFilmType(item.media_type)
            ? Clapperboard
            : item.media_type === "documentary"
              ? FileText
              : Tv2,
        section: libraryLabel,
        searchKey: foldForSearch(
          `${title} ${item.tmdb_title_en ?? ""} ${item.title ?? ""} ${item.release_group ?? ""} ${item.filename} ${externalIdSearchTokens(item)}`,
        ),
        onSelect: () => handleCardSelectRef.current(item),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, language]);

  const commandItems: CommandItem[] = useMemo(() => {
    const navLabel = shellLabels.navigation;
    const actionsLabel = shellLabels.actions;

    const navItems: CommandItem[] = visibleTabs.map((tab) => {
      const label = t(language, tab.labelKey as never);
      return {
        id: `nav:${tab.id}`,
        title: `${language === "es" ? "Ir a" : "Go to"} ${label}`,
        icon: tab.icon,
        section: navLabel,
        searchKey: foldForSearch(`${label} go to ir a`),
        onSelect: () => switchTab(tab.id),
      };
    });

    const actionItems: CommandItem[] = [
      {
        id: "action:settings",
        title: t(language, "settings.title"),
        icon: SettingsIcon,
        section: actionsLabel,
        searchKey: foldForSearch(
          `${t(language, "settings.title")} ajustes settings preferences`,
        ),
        onSelect: () => setShowSettings(true),
      },
      {
        id: "action:refresh",
        title: t(language, "library.refresh"),
        icon: RefreshCw,
        section: actionsLabel,
        searchKey: foldForSearch(
          `${t(language, "library.refresh")} indexar index scan refresh`,
        ),
        onSelect: () => {
          refreshLibrary();
        },
      },
      {
        id: "action:lang",
        title: language === "es" ? "Switch to English" : "Cambiar a Español",
        section: actionsLabel,
        searchKey: foldForSearch("language idioma english español es en"),
        onSelect: () => setLanguage(language === "es" ? "en" : "es"),
      },
    ];

    return [...navItems, ...actionItems, ...commandSearchItems];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, visibleTabs, tabCounts, commandSearchItems]);


  const mediaContent = useEpisodeList ? (
    <EpisodeListView
      key={viewResetKey}
      items={filtered}
      onSelect={handleCardSelect}
      resetKey={viewResetKey}
      language={language}
    />
  ) : (
    <>
      <VirtualMediaGrid
        key={viewResetKey}
        items={filtered}
        selecting={selecting}
        checkedIds={checkedIds}
        onToggleCheck={toggleCheck}
        onCardSelect={handleCardSelect}
        onDownload={guardedDownload}
        resetKey={viewResetKey}
        language={language}
        badgeMap={badgeMap}
        downloadMap={downloadMap}
        titleAccounts={titleAccounts}
        hideEpisodeBadge={
          (isSeriesTab && !useEpisodeList) ||
          (activeTab === "all" && allView === "grouped")
        }
        showFileSize={
          (activeTab === "all" && allView === "files") ||
          (isFilmType(activeTab) && movieView === "files")
        }
        disableQuickAction={
          useGroupedMovies || (isSeriesTab && !useEpisodeList)
        }
        jumpRequest={jumpRequest}
        onVisibleRangeChange={handleVisibleRangeChange}
        onFirstVisibleIndexChange={handleFirstVisibleIndexChange}
        onActiveLetterChange={handleActiveLetterChange}
        initialScrollIndex={restoreGridIndex}
        onInitialScrollConsumed={handleInitialScrollConsumed}
      />
      {showAlphaRail && alphaIndex && (
        <AlphaJumpRail
          alphaIndex={alphaIndex}
          onJump={handleAlphaJump}
          language={language}
          activeLetter={pinnedLetter ?? activeLetter}
        />
      )}
    </>
  );

  // Sidebar footer slot: language + theme + (web) avatar menu
  const sidebarFooter = (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "0.18rem",
          borderRadius: "var(--radius-full)",
          border:
            "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
          background:
            "color-mix(in srgb, var(--color-surface) 90%, transparent)",
        }}
      >
        {(["es", "en"] as const).map((value) => {
          const active = language === value;
          return (
            <button
              key={value}
              onClick={() => setLanguage(value)}
              style={{
                padding: "4px 8px",
                borderRadius: "var(--radius-full)",
                border: "none",
                background: active
                  ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                  : "transparent",
                color: active
                  ? "var(--color-primary)"
                  : "var(--color-text-muted)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              {value.toUpperCase()}
            </button>
          );
        })}
      </div>
      {isTauri() && <ThemeToggle />}
      {headerSlot}
    </>
  );

  const sidebarNode = (
    <AppSidebar<TabId>
      sections={sidebarSections}
      activeTab={activeTab}
      onTabChange={(tab) => {
        // switchTab already closes Settings + the user-management takeover
        // (state-only, no extra history entry).
        switchTab(tab);
      }}
      onOpenSettings={() => setShowSettings(true)}
      settingsLabel={t(language, "settings.title")}
      settingsActive={showSettings}
      // headerSlot (UserMenu) is rendered in the mobile top navbar already.
      // Mount it ONLY in the visible location — otherwise the
      // display:none sidebar instance also mounts, its hidden button
      // returns a zero-rect, and its portal renders at (8,8) overlapping
      // the real mobile menu.
      footerSlot={isMobile ? undefined : sidebarFooter}
      collapsedFooterSlot={isMobile ? undefined : headerSlot}
      headerSlot={isMobile ? undefined : bell}
    />
  );

  // One label/percent for the whole indexing run (scan → files → TMDB),
  // shared by the desktop status bar and the mobile strip.
  const indexingStatus = useMemo(
    () => indexingView(language, progress, tmdbProgress),
    [language, progress, tmdbProgress],
  );
  // Memoised so the status bar's auto-hide timer isn't restarted on every
  // re-render (download progress re-renders this page several times a second,
  // which used to keep "Indexación completa" on screen indefinitely).
  const completionFlash = useMemo(
    () =>
      completionSummary && !isIndexing
        ? {
            label: t(language, "toast.indexComplete"),
            sublabel: completionSublabel(language, completionSummary),
          }
        : null,
    [completionSummary, isIndexing, language],
  );

  const statusBarNode = (
    <AppStatusBar
      language={language}
      connection={
        ftpHost
          ? {
              state: ftpWriteOk ? "ok" : "warn",
              label: `FTP · ${ftpHost}`,
            }
          : { state: "unknown", label: "FTP" }
      }
      indexing={{
        isActive: isIndexing,
        percent: indexingStatus.percent,
        label: isIndexing
          ? indexingStatus.label
          : t(language, "statusbar.indexedFiles", {
              count: formatCount(items.length, language),
            }),
      }}
      // Inline progress for background refreshes — replaces the floating
      // bottom-right pills. Each surfaces in the status-bar center slot
      // (with priority: indexing > meta > ratings) so we never have more
      // than one progress indicator visible at a time, and never floating
      // over the page content.
      metaRefresh={
        metaRefreshProgress
          ? {
              label: t(language, "metaRefresh.banner", {
                done: formatCount(metaRefreshProgress.done, language),
                total: formatCount(metaRefreshProgress.total, language),
              }),
              done: metaRefreshProgress.done,
              total: metaRefreshProgress.total,
            }
          : null
      }
      ratingsRefresh={
        ratingsRefresh.state === "running" && ratingsRefresh.total > 0
          ? {
              label: t(language, "ratings.banner", {
                done: formatCount(ratingsRefresh.done, language),
                total: formatCount(ratingsRefresh.total, language),
              }),
              done: ratingsRefresh.done,
              total: ratingsRefresh.total,
            }
          : null
      }
      watchProvidersRefresh={
        watchProvidersProgress
          ? {
              label: t(language, "watchProviders.banner", {
                done: formatCount(watchProvidersProgress.done, language),
                total: formatCount(watchProvidersProgress.total, language),
              }),
              done: watchProvidersProgress.done,
              total: watchProvidersProgress.total,
            }
          : null
      }
      // Inline success flash — replaces the floating "INDEXACIÓN COMPLETA"
      // toast. The status bar shows a brief green chip in the same slot
      // for ~4s, then reverts to the item-count label. Same intent, zero
      // overlap with page content.
      completionFlash={completionFlash}
      onCompletionFlashClear={dismissCompletion}
      transfers={{
        downloads: tabCounts.downloads ?? 0,
        uploads: tabCounts.uploads ?? 0,
      }}
      onJumpToDownloads={() => switchTab("downloads")}
      onJumpToUploads={uploadsTabVisible ? () => switchTab("uploads") : undefined}
      onShowActivity={showDevLog ? () => setShowLog((v) => !v) : undefined}
      activityCount={log.length}
    />
  );

  return (
    <AppShell
      sidebar={sidebarNode}
      statusBar={statusBarNode}
      onOpenCommandPalette={() => setCommandPaletteOpen(true)}
    >
      {/* Grid overlay (no-op since the background was simplified) */}
      <div className="grid-overlay" />

      {/* Command palette */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandItems}
        placeholder={
          language === "es"
            ? "Buscar en la librería y acciones…"
            : "Search library and actions…"
        }
        emptyMessage={language === "es" ? "Sin resultados" : "No matches"}
        labels={
          language === "es"
            ? {
                navigate: "moverte",
                select: "abrir",
                close: "cerrar",
                results: (n) => (n === 1 ? "1 resultado" : `${n} resultados`),
              }
            : {
                navigate: "navigate",
                select: "select",
                close: "close",
                results: (n) => (n === 1 ? "1 result" : `${n} results`),
              }
        }
      />

      {/* Filter sheet (desktop) */}
      <FilterSheet
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        filters={filters}
        items={filterableItems}
        language={language}
        onChange={setFilters}
      />

      {/* MOBILE TOP NAVBAR — only rendered on small screens; desktop uses the sidebar. */}
      {isMobile && (<nav
        style={{
          display: "flex",
          position: "sticky",
          top: 0,
          zIndex: 50,
          // In PWA standalone mode `top: 0` puts the navbar under the
          // dynamic island / notch / status bar. Pad the safe-area-inset-top
          // *inside* the nav and grow its height to match so the content
          // (logo, search, burger) sits below iOS's status chrome but the
          // nav bg still bleeds up to the very top edge of the screen.
          height: "calc(56px + env(safe-area-inset-top, 0px))",
          background:
            "linear-gradient(180deg, var(--color-bg), color-mix(in srgb, var(--color-bg) 96%, black))",
          borderBottom: "1px solid color-mix(in srgb, white 10%, transparent)",
          boxShadow: "0 1px 24px color-mix(in srgb, black 28%, transparent)",
          alignItems: "center",
          padding: "env(safe-area-inset-top, 0px) 1.5rem 0",
          gap: "1rem",
          flexShrink: 0,
          isolation: "isolate",
        }}
      >
        {/* Logo — mirrors the desktop sidebar wordmark (`boxteam-mark` + "BoxTeam"
            text). Sharing the same `.shell-sidebar-wordmark` class keeps the
            sizing, gap, gradient, and animation consistent across surfaces.
            Rotation speed reacts to the indexing state via
            body[data-boxteam-indexing="true"] — see shell.css. */}
        <span
          className="shell-sidebar-wordmark"
          aria-label="BoxTeam"
          style={{ marginRight: 8 }}
        >
          <BoxTeamMark size={22} />
          <span>BoxTeam</span>
        </span>

        {/* Nav pills — hidden on mobile (tabs move to bottom bar) */}
        {!isMobile && (
          <div
            style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}
          >
            {visibleTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => switchTab(tab.id)}
                  style={{
                    padding: "6px 14px",
                    borderRadius: 999,
                    cursor: "pointer",
                    fontSize: "0.875rem",
                    fontWeight: 600,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    border: "none",
                    background: active
                      ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                      : "transparent",
                    color: active
                      ? "var(--color-primary)"
                      : "var(--color-text-muted)",
                    minHeight: 36,
                    transition: "color 0.18s ease, background 0.18s ease",
                  }}
                >
                  <tab.icon
                    size={16}
                    strokeWidth={2.2}
                    aria-hidden="true"
                    style={{ display: "block", flexShrink: 0 }}
                  />
                  <span>{t(language, tab.labelKey as never)}</span>
                  {tabCounts[tab.id] > 0 && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        background: active
                          ? "color-mix(in srgb, var(--color-primary) 25%, transparent)"
                          : "var(--color-surface-2)",
                        color: active
                          ? "var(--color-primary)"
                          : "var(--color-text-muted)",
                        borderRadius: 999,
                        padding: "1px 7px",
                      }}
                    >
                      {tabCounts[tab.id]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {isMobile && <div style={{ flex: 1 }} />}

        {/* Right actions */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginLeft: "auto",
          }}
        >
          {/* Lang switcher — hidden on mobile */}
          {!isMobile && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: "0.18rem",
                borderRadius: "var(--radius-full)",
                border:
                  "1px solid color-mix(in srgb, var(--color-border) 82%, transparent)",
                background:
                  "color-mix(in srgb, var(--color-surface) 94%, transparent)",
              }}
            >
              {(["es", "en"] as const).map((value) => {
                const active = language === value;
                return (
                  <button
                    key={value}
                    onClick={() => setLanguage(value)}
                    style={{
                      padding: "6px 10px",
                      borderRadius: "var(--radius-full)",
                      border: "none",
                      background: active
                        ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                        : "transparent",
                      color: active
                        ? "var(--color-primary)"
                        : "var(--color-text-muted)",
                      cursor: "pointer",
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {value.toUpperCase()}
                  </button>
                );
              })}
            </div>
          )}

          {showDevLog && !isMobile && (
            <button
              onClick={() => setShowLog((v) => !v)}
              title="Activity Log"
              aria-label="Activity Log"
              style={{
                ...iconButton,
                background: showLog
                  ? "color-mix(in srgb, var(--color-surface-2) 96%, transparent)"
                  : iconButton.background,
                color: showLog
                  ? "var(--color-text)"
                  : "var(--color-text-muted)",
              }}
            >
              {log.length > 0 && !showLog ? (
                <span style={{ fontSize: 12, fontWeight: 700 }}>
                  {log.length}
                </span>
              ) : (
                <Activity
                  size={15}
                  strokeWidth={2.3}
                  aria-hidden="true"
                  style={{ display: "block", flexShrink: 0 }}
                />
              )}
            </button>
          )}
          {/* Theme lives in Settings → Apariencia on mobile; the header keeps
              only the account, more-sections and settings buttons. */}
          {isTauri() && !isMobile && <ThemeToggle />}
          {isMobile && bell}
          {headerSlot}
          {/* Mobile burger — shows hidden tabs (Docu, Watchlist, Uploads) */}
          {isMobile && (
            <div ref={mobileNavMenuRef} style={{ position: "relative" }}>
              <button
                onClick={() => setShowMobileNavMenu((v) => !v)}
                title={language === "es" ? "Más secciones" : "More sections"}
                aria-label={language === "es" ? "Más secciones" : "More sections"}
                aria-expanded={showMobileNavMenu}
                style={{
                  ...iconButton,
                  background: showMobileNavMenu
                    ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                    : iconButton.background,
                  color: showMobileNavMenu
                    ? "var(--color-primary)"
                    : "var(--color-text-muted)",
                  border: showMobileNavMenu
                    ? "1px solid color-mix(in srgb, var(--color-primary) 40%, transparent)"
                    : "1px solid transparent",
                }}
              >
                <Menu
                  size={18}
                  strokeWidth={2.2}
                  aria-hidden="true"
                  style={{ display: "block" }}
                />
              </button>

              {showMobileNavMenu && (
                <div
                  style={{
                    position: "absolute",
                    right: 0,
                    top: "calc(100% + 8px)",
                    background: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                    borderRadius: "var(--radius-lg)",
                    boxShadow:
                      "0 12px 32px rgba(0,0,0,0.45), 0 2px 8px rgba(0,0,0,0.2)",
                    minWidth: 200,
                    overflow: "hidden",
                    zIndex: 80,
                    padding: "4px",
                  }}
                >
                  {visibleTabs
                    .filter(
                      (tab) =>
                        !(
                          ["all", "movie", "tv", "downloads"] as TabId[]
                        ).includes(tab.id),
                    )
                    .map((tab) => {
                      const active = activeTab === tab.id;
                      const count = tabCounts[tab.id];
                      return (
                        <button
                          key={tab.id}
                          onClick={() => {
                            switchTab(tab.id);
                            setShowMobileNavMenu(false);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            width: "100%",
                            textAlign: "left",
                            padding: "10px 12px",
                            background: active
                              ? "color-mix(in srgb, var(--color-primary) 14%, transparent)"
                              : "none",
                            border: "none",
                            borderRadius: "6px",
                            color: active
                              ? "var(--color-primary)"
                              : "var(--color-text)",
                            fontSize: 14,
                            fontWeight: active ? 700 : 500,
                            cursor: "pointer",
                            transition: "background 0.12s ease",
                          }}
                        >
                          <tab.icon
                            size={16}
                            strokeWidth={active ? 2.4 : 2.0}
                          />
                          <span style={{ flex: 1 }}>
                            {t(language, tab.labelKey as never)}
                          </span>
                          {count > 0 && (
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                background: active
                                  ? "color-mix(in srgb, var(--color-primary) 25%, transparent)"
                                  : "var(--color-surface-2)",
                                color: active
                                  ? "var(--color-primary)"
                                  : "var(--color-text-muted)",
                                borderRadius: 999,
                                padding: "1px 7px",
                                minWidth: 20,
                                textAlign: "center",
                              }}
                            >
                              {count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  {/* The header's ES/EN switch is desktop-only, so the
                      language lives here on mobile. */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      margin: "4px 0 0",
                      padding: "10px 8px 6px 12px",
                      borderTop: "1px solid var(--color-border)",
                    }}
                  >
                    <Languages
                      size={16}
                      strokeWidth={2.0}
                      aria-hidden="true"
                      style={{ color: "var(--color-text-muted)", flexShrink: 0 }}
                    />
                    <span
                      style={{
                        flex: 1,
                        fontSize: 14,
                        fontWeight: 500,
                        color: "var(--color-text)",
                      }}
                    >
                      {language === "es" ? "Idioma" : "Language"}
                    </span>
                    <div
                      role="group"
                      aria-label={language === "es" ? "Idioma" : "Language"}
                      style={{
                        display: "flex",
                        gap: 2,
                        padding: 2,
                        borderRadius: "var(--radius-full)",
                        border:
                          "1px solid color-mix(in srgb, var(--color-border) 82%, transparent)",
                        background:
                          "color-mix(in srgb, var(--color-surface-2) 60%, transparent)",
                      }}
                    >
                      {(["es", "en"] as const).map((value) => {
                        const active = language === value;
                        return (
                          <button
                            key={value}
                            onClick={() => setLanguage(value)}
                            aria-pressed={active}
                            style={{
                              minWidth: 40,
                              minHeight: 32,
                              padding: "6px 10px",
                              borderRadius: "var(--radius-full)",
                              border: "none",
                              background: active
                                ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                                : "transparent",
                              color: active
                                ? "var(--color-primary)"
                                : "var(--color-text-muted)",
                              cursor: "pointer",
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                          >
                            {value.toUpperCase()}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          {/* Settings button */}
          <button
            onClick={() => setShowSettings(true)}
            title={t(language, "settings.title")}
            aria-label={t(language, "settings.title")}
            style={iconButton}
          >
            <SettingsIcon
              size={16}
              strokeWidth={2.1}
              aria-hidden="true"
              style={{ display: "block", flexShrink: 0 }}
            />
          </button>
        </div>
      </nav>)}

      {/* MOBILE PROGRESS STRIP — equivalent of the desktop status bar
          (hidden on mobile via display:none) for indexing / metaRefresh /
          ratingsRefresh / completion feedback. Sits directly below the
          mobile top navbar so it doesn't compete with content. */}
      {isMobile && (
        <MobileProgressStrip
          indexing={{
            isActive: isIndexing,
            percent: indexingStatus.percent,
            label: indexingStatus.label,
          }}
          metaRefresh={
            metaRefreshProgress
              ? {
                  label: t(language, "metaRefresh.banner", {
                    done: formatCount(metaRefreshProgress.done, language),
                    total: formatCount(metaRefreshProgress.total, language),
                  }),
                  done: metaRefreshProgress.done,
                  total: metaRefreshProgress.total,
                }
              : null
          }
          ratingsRefresh={
            ratingsRefresh.state === "running" && ratingsRefresh.total > 0
              ? {
                  label: t(language, "ratings.banner", {
                    done: formatCount(ratingsRefresh.done, language),
                    total: formatCount(ratingsRefresh.total, language),
                  }),
                  done: ratingsRefresh.done,
                  total: ratingsRefresh.total,
                }
              : null
          }
          watchProvidersRefresh={
            watchProvidersProgress
              ? {
                  label: t(language, "watchProviders.banner", {
                    done: formatCount(watchProvidersProgress.done, language),
                    total: formatCount(watchProvidersProgress.total, language),
                  }),
                  done: watchProvidersProgress.done,
                  total: watchProvidersProgress.total,
                }
              : null
          }
          completionFlash={completionFlash}
          onCompletionFlashClear={dismissCompletion}
        />
      )}

      {telegramPending != null && (
        <TelegramReminder
          key={telegramPending}
          language={language}
          accountId={telegramPending}
          showFtp={peticiones.links.length > 1}
        />
      )}

      {/* BOTTOM TAB BAR — mobile only */}
      {isMobile && (
        <nav
          className="bottom-tabs"
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: "var(--z-bottom-tabs)" as never,
            display: "flex",
            // Slightly elevated surface so the bar reads as a distinct
            // chrome element instead of bleeding into the page bg. The
            // bottom safe-area zone (home indicator area) now visually
            // belongs to the bar instead of looking like dead space.
            background:
              "linear-gradient(180deg, color-mix(in srgb, var(--color-surface) 92%, var(--color-bg)), color-mix(in srgb, var(--color-surface) 76%, var(--color-bg)))",
            borderTop:
              "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
            boxShadow:
              "0 -8px 24px color-mix(in srgb, black 22%, transparent)",
            // iPhone reports safe-area-inset-bottom anywhere from 34px
            // (older models / browser Safari) to ~50px (Pro Max in PWA
            // standalone mode). The full value leaves an oversized empty
            // zone below the labels. `clamp` caps at 20px — still safely
            // clears the ~5px home indicator pill, but stays visually
            // proportional to the icons + labels above it.
            paddingBottom: "clamp(8px, env(safe-area-inset-bottom, 16px), 20px)",
          }}
        >
          {mobileBottomTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => switchTab(tab.id)}
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  // Tighter padding so the bar's visible content height
                  // shrinks to ~46px (was ~58px). Combined with the iOS
                  // home-indicator safe-area the total bar still has
                  // breathing room, but the icons sit closer to the
                  // home indicator like native iOS tab bars do.
                  padding: "6px 4px 4px",
                  gap: 2,
                  border: "none",
                  background: "transparent",
                  color: active
                    ? "var(--color-primary)"
                    : "var(--color-text-muted)",
                  cursor: "pointer",
                  position: "relative",
                  transition: "color 0.15s ease",
                }}
              >
                <tab.icon
                  size={20}
                  strokeWidth={active ? 2.5 : 2.0}
                  aria-hidden="true"
                  style={{ display: "block", flexShrink: 0 }}
                />
                <span style={{ fontSize: 10, fontWeight: active ? 700 : 500, letterSpacing: 0.1 }}>
                  {t(language, tab.labelKey as never)}
                </span>
                {/* Library totals (3726, 559…) are noise at this size and
                    used to cover the icon; only pending transfers get a
                    badge, anchored to the icon's top-right corner. */}
                {(tab.id === "downloads" || tab.id === "uploads") &&
                  tabCounts[tab.id] > 0 && (
                  <span
                    style={{
                      position: "absolute",
                      top: 2,
                      left: "calc(50% + 6px)",
                      lineHeight: "12px",
                      fontSize: 9,
                      fontWeight: 700,
                      background: active
                        ? "var(--color-primary)"
                        : "var(--color-surface-2)",
                      color: active ? "#fff" : "var(--color-text-muted)",
                      borderRadius: 999,
                      padding: "1px 5px",
                      minWidth: 16,
                      textAlign: "center",
                    }}
                  >
                    {tabCounts[tab.id]}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* FILTER DRAWER — mobile only */}
      {isMobile && filterDrawerOpen && (
        <>
          {/* Backdrop */}
          <div
            onClick={() => setFilterDrawerOpen(false)}
            style={{
              position: "fixed",
              inset: 0,
              background: "color-mix(in srgb, black 55%, transparent)",
              zIndex: "var(--z-filter-drawer-backdrop)" as never,
              backdropFilter: "blur(4px)",
            }}
          />
          {/* Drawer */}
          <div
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              bottom: 0,
              width: "min(320px, 90vw)",
              background: "var(--color-bg)",
              zIndex: "var(--z-filter-drawer)" as never,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              borderRight:
                "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
              boxShadow:
                "4px 0 32px color-mix(in srgb, black 40%, transparent)",
            }}
          >
            {/* Drawer header */}
            <div
              style={{
                padding: "1rem 1.25rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                borderBottom:
                  "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 15,
                  color: "var(--color-text)",
                }}
              >
                {t(language, "filter.filters" as never)}
              </span>
              <button
                onClick={() => setFilterDrawerOpen(false)}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "var(--color-text-muted)",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 18,
                }}
              >
                ×
              </button>
            </div>
            {/* Drawer content */}
            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: "1.25rem 1rem 1.25rem 1.25rem",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <FilterBar
                filters={filters}
                items={filterableItems}
                language={language}
                searchInputRef={searchInputRef}
                onChange={setFilters}
                hideHeader
              />
            </div>
          </div>
        </>
      )}

      {/* MAIN CONTENT */}
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          position: "relative",
          zIndex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: "hidden",
        }}
      >
        {/* Settings takes precedence over media views — opening it always
            replaces the current content area. */}
        {showSettings && (
          <Suspense fallback={null}>
            <Settings
              language={language}
              canUpload={uploadsTabVisible}
              focusSection={settingsFocus}
              uploadQueueMode={uploadQueueMode}
              onUploadQueueModeChange={canSeeUploads ? (on) => void setUploadQueueMode(on) : undefined}
              onClose={() => setShowSettings(false)}
              onLibraryReset={() => {
                resetItems();
                setShowSettings(false);
                call("start_indexing").catch(console.error);
              }}
            />
          </Suspense>
        )}

        {/* User management — content-area takeover so the sidebar + status
            bar stay visible (web mode only; triggered from the avatar menu).
            Settings still wins precedence if both are somehow open. */}
        {!showSettings && showUsers && (
          <Suspense fallback={null}>
            <WebUsers onBack={onCloseUsers} />
          </Suspense>
        )}

        {/* Detail / TV show page takes over the content area when an item or
            show is selected. Sidebar + status bar stay visible; back button
            returns to the library. tvShow takes priority over selected — they
            shouldn't both be set, but if they were we'd want the show view. */}
        {!showSettings && !showUsers && tvShow && (
          <TVShowPage
            key={tvShow.id}
            show={tvShow}
            allEpisodes={getTvEpisodes(tvShow)}
            language={language}
            onClose={() => {
              setTvShow(null);
              popDetailFromUrl();
            }}
            onDownload={guardedDownload}
            onDownloadSeason={handleDownloadSeason}
            downloadMap={downloadMap}
            isDownloadPending={isDownloadPending}
            downloadedBadgeMap={badgeMap}
            watchlistedTmdbIds={watchlist.watchlistedTmdbIds}
            onAddToWatchlist={addToWatchlistFromItem}
            onRemoveFromWatchlist={removeFromWatchlistByTmdb}
            onFixMatch={(episodes) => {
              const [first] = episodes;
              setFixMatchRequest({
                itemIds: episodes.map((episode) => episode.id),
                initialQuery: getLocalizedTitle(first ?? tvShow, language),
                initialMediaType:
                  tvShow.media_type === "documentary" ? "documentary" : "tv",
              });
            }}
            sectionLabel={sectionTitle[activeTab]}
          />
        )}

        {!showSettings && !showUsers && !tvShow && selected && (
          <DetailPage
            key={selected.id}
            item={selected}
            language={language}
            relatedItems={
              isFilmType(selected.media_type) ? getMovieVersions(selected) : []
            }
            groupedView={selectedGroupedView}
            onClose={() => {
              setSelected(null);
              popDetailFromUrl();
            }}
            onOpenItem={(item) => {
              setSelectedGroupedView(false);
              setSelected(item);
            }}
            onUpdated={(id, patch) =>
              setSelected((s) => (s && s.id === id ? { ...s, ...patch } : s))
            }
            downloadItem={downloadMap.get(fileKey(selected))}
            downloadMap={downloadMap}
            downloadedBadgeMap={badgeMap}
            isDownloaded={!!badgeMap[selected.id]?.downloaded}
            onDownload={guardedDownload}
            isDownloadPending={isDownloadPending}
            onRetry={retryDownload}
            watchlistedTmdbIds={watchlist.watchlistedTmdbIds}
            onAddToWatchlist={addToWatchlistFromItem}
            onRemoveFromWatchlist={removeFromWatchlistByTmdb}
            sectionLabel={sectionTitle[activeTab]}
          />
        )}

        {!showSettings && !showUsers && !selected && !tvShow && (
          <>
        {/* Toolbar row */}
        <div
          style={{
            padding: isMobile ? "10px 1.5rem" : "12px 1.5rem",
            display: "flex",
            flexDirection: "column",
            gap:
              isMobile && (isTvType(activeTab) || isFilmType(activeTab)) ? 8 : 0,
            borderBottom:
              "1px solid color-mix(in srgb, var(--color-border) 60%, transparent)",
            flexShrink: 0,
          }}
        >
          {/* Main row: title + action buttons */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                minWidth: 0,
                overflow: "hidden",
              }}
            >
              <h1
                style={{
                  margin: 0,
                  fontSize: 18,
                  fontWeight: 700,
                  color: "var(--color-text)",
                  letterSpacing: "-0.01em",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {isMobile && (selecting || watchlistSelecting)
                  ? t(language, "library.selectedCount", {
                      count: selecting
                        ? checkedIds.size
                        : watchlistCheckedIds.size,
                    })
                  : (
                    <>
                      {sectionTitle[activeTab]}
                      {activeTab !== "downloads" &&
                        activeTab !== "uploads" &&
                        activeTab !== "peticiones" &&
                        activeTab !== "stats" &&
                        activeTab !== "lists" &&
                        activeTab !== "discover" && (
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 400,
                            color: "var(--color-text-muted)",
                            marginLeft: 10,
                          }}
                        >
                          {(() => {
                            const count =
                              activeTab === "watchlist"
                                ? watchlist.items.length
                                : filtered.length;
                            return count === 1
                              ? t(language, "library.titlesCountOne")
                              : t(language, "library.titlesCount", { count });
                          })()}
                        </span>
                      )}
                    </>
                  )}
              </h1>

              {/* Desktop-only view toggles — mobile renders them in the sub-row below */}
              {!isMobile && isTvType(activeTab) && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "0.2rem",
                    borderRadius: "var(--radius-full)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface) 94%, transparent)",
                  }}
                >
                  {(["shows", "episodes"] as const).map((mode) => {
                    const active = tvView === mode;
                    return (
                      <button
                        key={mode}
                        onClick={() => setTvView(mode)}
                        style={{
                          padding: "6px 12px",
                          borderRadius: "var(--radius-full)",
                          border: "none",
                          background: active
                            ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                            : "transparent",
                          color: active
                            ? "var(--color-primary)"
                            : "var(--color-text-muted)",
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {mode === "shows"
                          ? t(language, "library.shows")
                          : t(language, "library.episodes")}
                      </button>
                    );
                  })}
                </div>
              )}

              {!isMobile && (isFilmType(activeTab) || activeTab === "all") && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "0.2rem",
                    borderRadius: "var(--radius-full)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface) 94%, transparent)",
                  }}
                >
                  {(["grouped", "files"] as const).map((mode) => {
                    const active =
                      (activeTab === "all" ? allView : movieView) === mode;
                    return (
                      <button
                        key={mode}
                        aria-pressed={active}
                        onClick={() =>
                          activeTab === "all"
                            ? setAllView(mode)
                            : setMovieView(mode)
                        }
                        style={{
                          padding: "6px 12px",
                          borderRadius: "var(--radius-full)",
                          border: "none",
                          background: active
                            ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                            : "transparent",
                          color: active
                            ? "var(--color-primary)"
                            : "var(--color-text-muted)",
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {t(
                          language,
                          mode === "grouped"
                            ? "library.grouped"
                            : "library.files",
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {/* Filter button — mobile only, opens the filter drawer */}
              {isMobile &&
                activeTab !== "downloads" &&
                activeTab !== "watchlist" &&
                activeTab !== "peticiones" &&
                activeTab !== "stats" &&
                activeTab !== "lists" &&
                activeTab !== "discover" && (
                  <button
                    onClick={() => setFilterDrawerOpen(true)}
                    title={t(language, "filter.filters" as never)}
                    aria-label={
                      mobileFilterCount > 0
                        ? `${t(language, "filter.filters" as never)} (${mobileFilterCount})`
                        : t(language, "filter.filters" as never)
                    }
                    style={{ ...ghostBtn, position: "relative" }}
                  >
                    <Filter
                      size={14}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      style={{ display: "block", flexShrink: 0 }}
                    />
                    {mobileFilterCount > 0 && (
                      <span
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          top: -4,
                          right: -4,
                          minWidth: 16,
                          height: 16,
                          padding: "0 4px",
                          borderRadius: 999,
                          background: "var(--color-primary)",
                          color: "#fff",
                          fontSize: 10,
                          fontWeight: 700,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {mobileFilterCount}
                      </span>
                    )}
                  </button>
                )}
              {/* Watchlist multi-select: same toolbar position + visual
                  language as the Library tabs. Bulk action is Remove (not
                  Fix Match) since each watchlist row is a tracked title. */}
              {activeTab === "watchlist" ? (
                watchlistSelecting ? (
                  <>
                    {!isMobile && (
                      <span
                        style={{
                          color: "var(--color-text-muted)",
                          fontSize: 13,
                        }}
                      >
                        {t(language, "library.selectedCount", {
                          count: watchlistCheckedIds.size,
                        })}
                      </span>
                    )}
                    <button
                      onClick={() =>
                        setWatchlistCheckedIds(new Set(watchlistVisibleIds))
                      }
                      disabled={watchlistVisibleIds.length === 0}
                      title={t(language, "library.selectAll")}
                      aria-label={t(language, "library.selectAll")}
                      style={{
                        ...ghostBtn,
                        opacity: watchlistVisibleIds.length === 0 ? 0.5 : 1,
                        cursor:
                          watchlistVisibleIds.length === 0 ? "default" : "pointer",
                      }}
                    >
                      <CheckSquare
                        size={14}
                        strokeWidth={2.2}
                        aria-hidden="true"
                        style={{ display: "block", flexShrink: 0 }}
                      />
                      {!isMobile && t(language, "library.selectAll")}
                    </button>
                    <button
                      onClick={() => {
                        const count = watchlistCheckedIds.size;
                        if (count === 0) return;
                        const msg =
                          language === "es"
                            ? `¿Quitar ${count} título${count === 1 ? "" : "s"} del seguimiento?`
                            : `Remove ${count} title${count === 1 ? "" : "s"} from the watchlist?`;
                        if (!confirm(msg)) return;
                        const ids = [...watchlistCheckedIds];
                        exitWatchlistSelect();
                        void (async () => {
                          let failed = 0;
                          for (const id of ids) {
                            try {
                              await watchlist.remove(id);
                            } catch (e) {
                              failed += 1;
                              console.error("[watchlist] bulk remove failed:", e);
                            }
                          }
                          if (failed > 0) {
                            await watchlist.refresh();
                            pushToast({ kind: "error", title: t(language, "watchlist.removeError") });
                          }
                        })();
                      }}
                      disabled={watchlistCheckedIds.size === 0}
                      title={language === "es" ? "Quitar" : "Remove"}
                      aria-label={language === "es" ? "Quitar" : "Remove"}
                      style={{
                        ...primaryBtn,
                        background:
                          watchlistCheckedIds.size === 0
                            ? "color-mix(in srgb, var(--color-danger) 22%, transparent)"
                            : "var(--color-danger)",
                        opacity: watchlistCheckedIds.size === 0 ? 0.6 : 1,
                        cursor:
                          watchlistCheckedIds.size === 0 ? "default" : "pointer",
                      }}
                    >
                      <Trash2
                        size={14}
                        strokeWidth={2.2}
                        aria-hidden="true"
                        style={{ display: "block", flexShrink: 0 }}
                      />
                      {isMobile
                        ? `(${watchlistCheckedIds.size})`
                        : `${language === "es" ? "Quitar" : "Remove"} (${watchlistCheckedIds.size})`}
                    </button>
                    <button
                      onClick={exitWatchlistSelect}
                      title={t(language, "library.cancel")}
                      aria-label={t(language, "library.cancel")}
                      style={ghostBtn}
                    >
                      {isMobile ? (
                        <Plus
                          size={14}
                          strokeWidth={2.2}
                          aria-hidden="true"
                          style={{
                            display: "block",
                            flexShrink: 0,
                            transform: "rotate(45deg)",
                          }}
                        />
                      ) : (
                        t(language, "library.cancel")
                      )}
                    </button>
                  </>
                ) : (
                  <>
                    {/* Add lives to the left of Select so the primary
                        action sits first in the action cluster, matching
                        the user's expectation for tap order. */}
                    <button
                      onClick={() => setWatchlistShowAdd(true)}
                      title={language === "es" ? "Agregar título" : "Add title"}
                      style={{
                        ...primaryBtn,
                      }}
                    >
                      <Plus
                        size={14}
                        strokeWidth={2.4}
                        aria-hidden="true"
                        style={{ display: "block", flexShrink: 0 }}
                      />
                      {!isMobile && (language === "es" ? "Agregar" : "Add")}
                    </button>
                    <button
                      onClick={() => setWatchlistSelecting(true)}
                      title={t(language, "library.selectMultiple")}
                      style={{
                        ...ghostBtn,
                        opacity: watchlist.items.length === 0 ? 0.5 : 1,
                        cursor:
                          watchlist.items.length === 0 ? "default" : "pointer",
                      }}
                      disabled={watchlist.items.length === 0}
                    >
                      <CheckSquare
                        size={14}
                        strokeWidth={2.2}
                        aria-hidden="true"
                        style={{ display: "block", flexShrink: 0 }}
                      />
                      {!isMobile && t(language, "library.select")}
                    </button>
                  </>
                )
              ) : activeTab === "downloads" ||
                activeTab === "uploads" ||
                activeTab === "peticiones" ||
                activeTab === "stats" ||
                activeTab === "lists" ||
                activeTab === "discover" ? null : selecting ? (
                <>
                  {!isMobile && (
                    <span
                      style={{
                        color: "var(--color-text-muted)",
                        fontSize: 13,
                      }}
                    >
                      {t(language, "library.selectedCount", {
                        count: checkedIds.size,
                      })}
                    </span>
                  )}
                  <button
                    onClick={() =>
                      setCheckedIds(new Set(filtered.map((item) => item.id)))
                    }
                    disabled={filtered.length === 0}
                    title={t(language, "library.selectAll")}
                    aria-label={t(language, "library.selectAll")}
                    style={{
                      ...ghostBtn,
                      opacity: filtered.length === 0 ? 0.5 : 1,
                      cursor: filtered.length === 0 ? "default" : "pointer",
                    }}
                  >
                    <CheckSquare
                      size={14}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      style={{ display: "block", flexShrink: 0 }}
                    />
                    {!isMobile && t(language, "library.selectAll")}
                  </button>
                  <button
                    onClick={() => setShowBulkFix(true)}
                    disabled={checkedIds.size === 0}
                    title={t(language, "library.fixMatch")}
                    aria-label={t(language, "library.fixMatch")}
                    style={{
                      ...primaryBtn,
                      opacity: checkedIds.size === 0 ? 0.5 : 1,
                      cursor: checkedIds.size === 0 ? "default" : "pointer",
                    }}
                  >
                    <Pencil
                      size={14}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      style={{ display: "block", flexShrink: 0 }}
                    />
                    {isMobile
                      ? `(${checkedIds.size})`
                      : `${t(language, "library.fixMatch")} (${checkedIds.size})`}
                  </button>
                  <button
                    onClick={exitSelect}
                    title={t(language, "library.cancel")}
                    aria-label={t(language, "library.cancel")}
                    style={ghostBtn}
                  >
                    {isMobile ? (
                      <Plus
                        size={14}
                        strokeWidth={2.2}
                        aria-hidden="true"
                        style={{
                          display: "block",
                          flexShrink: 0,
                          transform: "rotate(45deg)",
                        }}
                      />
                    ) : (
                      t(language, "library.cancel")
                    )}
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => setSelecting(true)}
                    title={t(language, "library.selectMultiple")}
                    aria-label={t(language, "library.selectMultiple")}
                    disabled={filtered.length === 0}
                    style={{
                      ...ghostBtn,
                      opacity: filtered.length === 0 ? 0.5 : 1,
                      cursor: filtered.length === 0 ? "default" : "pointer",
                    }}
                  >
                    <CheckSquare
                      size={14}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      style={{ display: "block", flexShrink: 0 }}
                    />
                    {!isMobile && t(language, "library.select")}
                  </button>
                  <button
                    onClick={refreshLibrary}
                    disabled={libraryBusy}
                    title={t(language, "library.refreshHelp")}
                    aria-label={t(language, "library.refresh")}
                    aria-busy={libraryBusy}
                    style={{
                      ...ghostBtn,
                      opacity: libraryBusy ? 0.6 : 1,
                      cursor: libraryBusy ? "default" : "pointer",
                    }}
                  >
                    <RefreshCw
                      size={14}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      style={{
                        display: "block",
                        flexShrink: 0,
                        animation: libraryBusy
                          ? "spin 1s linear infinite"
                          : undefined,
                      }}
                    />
                    {!isMobile &&
                      (libraryBusy
                        ? t(language, "library.refreshing")
                        : t(language, "library.refreshShort"))}
                  </button>
                </>
              )}
            </div>
          </div>
          {/* closes main row */}

        </div>

        {/* Desktop filter chip row — slim, lives above the grid. Hidden on
            downloads/uploads/watchlist where filters don't apply. */}
        {!isMobile &&
          activeTab !== "downloads" &&
          activeTab !== "uploads" &&
          activeTab !== "watchlist" &&
          activeTab !== "peticiones" &&
          activeTab !== "stats" &&
          activeTab !== "lists" &&
          activeTab !== "discover" && (
            <div
              style={{
                padding: "10px 1.5rem",
                borderBottom:
                  "1px solid color-mix(in srgb, var(--color-border) 50%, transparent)",
                flexShrink: 0,
                display: "grid",
                gap: 10,
              }}
            >
              <AccountFilter
                accounts={accounts}
                selected={accountFilter}
                onSelect={setAccountFilter}
                label={t(language, "accounts.filter")}
                allLabel={t(language, "accounts.all")}
              />
              <FilterChipRow
                filters={filters}
                items={filterableItems}
                language={language}
                onChange={setFilters}
                onOpenFilters={() => setFilterSheetOpen(true)}
                searchInputRef={searchInputRef}
              />
            </div>
          )}

        {isMobile &&
          accounts.length > 1 &&
          activeTab !== "downloads" &&
          activeTab !== "uploads" &&
          activeTab !== "watchlist" &&
          activeTab !== "peticiones" &&
          activeTab !== "stats" &&
          activeTab !== "lists" &&
          activeTab !== "discover" && (
            <div style={{ padding: "8px 0.875rem 0", flexShrink: 0 }}>
              <AccountFilter
                accounts={accounts}
                selected={accountFilter}
                onSelect={setAccountFilter}
                label={t(language, "accounts.filter")}
                allLabel={t(language, "accounts.all")}
                mobile
              />
            </div>
          )}

        {/* Mobile search — always visible above the grid so finding a
            title doesn't require opening the filter sheet. */}
        {isMobile &&
          activeTab !== "downloads" &&
          activeTab !== "uploads" &&
          activeTab !== "watchlist" &&
          activeTab !== "peticiones" &&
          activeTab !== "stats" &&
          activeTab !== "lists" &&
          activeTab !== "discover" && (
            <div
              style={{
                display: "flex",
                gap: 8,
                padding: "8px 0.875rem 4px",
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  height: 40,
                  padding: "0 12px",
                  borderRadius: "var(--radius)",
                  border:
                    "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                  background:
                    "color-mix(in srgb, var(--color-surface) 90%, transparent)",
                }}
              >
                <Search
                  size={15}
                  strokeWidth={2.2}
                  aria-hidden="true"
                  style={{ color: "var(--color-text-muted)", flexShrink: 0 }}
                />
                <input
                  type="search"
                  value={filters.search}
                  onChange={(e) =>
                    setFilters({ ...filters, search: e.target.value })
                  }
                  placeholder={t(language, "filter.searchPlaceholder")}
                  aria-label={t(language, "filter.searchPlaceholder")}
                  enterKeyHint="search"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    color: "var(--color-text)",
                    // 16px keeps iOS Safari from zooming on focus.
                    fontSize: 16,
                    fontFamily: "inherit",
                  }}
                />
                {filters.search && (
                  <button
                    type="button"
                    onClick={() => setFilters({ ...filters, search: "" })}
                    aria-label={t(language, "filter.clearSearch")}
                    style={{
                      flexShrink: 0,
                      background: "none",
                      border: "none",
                      padding: 4,
                      cursor: "pointer",
                      color: "var(--color-text-muted)",
                      lineHeight: 0,
                    }}
                  >
                    <X size={14} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                )}
              </div>
              {mobileViewModes && (
                <div
                  role="group"
                  aria-label={language === "es" ? "Vista" : "View"}
                  style={{
                    display: "flex",
                    flexShrink: 0,
                    gap: 2,
                    padding: 3,
                    height: 40,
                    boxSizing: "border-box",
                    borderRadius: "var(--radius)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface) 90%, transparent)",
                  }}
                >
                  {mobileViewModes.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={mode.active}
                      aria-label={mode.label}
                      title={mode.label}
                      onClick={mode.select}
                      style={{
                        width: 34,
                        border: "none",
                        borderRadius: "calc(var(--radius) - 3px)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        background: mode.active
                          ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                          : "transparent",
                        color: mode.active
                          ? "var(--color-primary)"
                          : "var(--color-text-muted)",
                      }}
                    >
                      <mode.icon
                        size={16}
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

        {/* Runs to the bottom edge on mobile: the grid scrolls behind the
            bottom tab bar, and every view inside (grid, episode list,
            transfers) pads its own end so the last row clears the bar. */}
        <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
          {/* Scrollable content grid */}
          <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
            {activeTab === "uploads" ? (
              <UploadsTab
                uploads={uploads}
                language={language}
                writeOk={ftpWriteState}
                onCancel={cancelUpload}
                onRetry={retryUpload}
                onRetryGroup={retryGroup}
                onRetryAllFailed={retryAllFailed}
                onDelete={deleteUpload}
                onClearCompleted={clearCompletedUploads}
                queueMode={uploadQueueMode}
                queuePaused={uploadsPaused}
                onPause={pauseUpload}
                onResume={resumeUpload}
                onPauseAll={pauseAllUploads}
                onResumeAll={resumeAllUploads}
                onReorder={reorderUploads}
                onOpenTelegramSettings={() => {
                  setSettingsFocus("telegram");
                  setShowSettings(true);
                }}
              />
            ) : activeTab === "discover" ? (
              <Suspense fallback={null}>
                <DiscoverTab
                  language={language}
                  libraryKeys={discoverLibraryKeys}
                  watchlist={watchlist}
                  peticionesAccounts={peticiones.connected}
                  onOpenInLibrary={(item) => handleOpenFromDiscover(item.id, item.media_type)}
                  onOpenPeticionesSettings={() => {
                    setSettingsFocus("peticiones");
                    setShowSettings(true);
                  }}
                />
              </Suspense>
            ) : activeTab === "peticiones" ? (
              <PeticionesTab
                language={language}
                openKey={peticionToOpen}
                onOpened={clearPeticionToOpen}
                onOpenSettings={() => {
                  setSettingsFocus("peticiones");
                  setShowSettings(true);
                }}
              />
            ) : activeTab === "lists" ? (
              <Suspense fallback={null}>
                <ListsTab
                  language={language}
                  accounts={peticiones.connected}
                  libraryKeys={discoverLibraryKeys}
                  onOpenTitle={handleOpenFromDiscover}
                  onOpenSettings={() => {
                    setSettingsFocus("peticiones");
                    setShowSettings(true);
                  }}
                />
              </Suspense>
            ) : activeTab === "stats" ? (
              <Suspense fallback={null}>
                <StatsTab
                  language={language}
                  links={peticiones.links}
                  accounts={peticiones.connected}
                  showShare={showStatsShare}
                  onShareShown={() => setShowStatsShare(false)}
                  onOpenTitle={handleOpenFromDiscover}
                  onOpenSettings={() => {
                    setSettingsFocus("peticiones");
                    setShowSettings(true);
                  }}
                />
              </Suspense>
            ) : activeTab === "downloads" ? (
              <DownloadsTab
                language={language}
                downloads={downloads}
                cancelDownload={cancelDownload}
                pauseDownload={pauseDownload}
                clearCompleted={clearCompleted}
                retryDownload={retryDownload}
                openDownloadFolder={openDownloadFolder}
                deleteDownload={deleteDownload}
              />
            ) : activeTab === "watchlist" ? (
              <WatchlistTab
                watchlist={watchlist}
                language={language}
                onNavigateToItem={handleNavigateFromWatchlist}
                selecting={watchlistSelecting}
                checkedIds={watchlistCheckedIds}
                onToggleCheck={toggleWatchlistCheck}
                onOpenAdd={() => setWatchlistShowAdd(true)}
                onVisibleIdsChange={handleWatchlistVisibleIds}
                top={
                  <PlexInbox
                    language={language}
                    watchlist={watchlist}
                    accounts={peticiones.connected}
                    onOpenAdd={() => setWatchlistShowAdd(true)}
                    onOpenSettings={() => {
                      setSettingsFocus("plex");
                      setShowSettings(true);
                    }}
                  />
                }
              />
            ) : (
              <>
                {mediaContent}

                {initialLoading && items.length === 0 && (
                  <SkeletonGrid
                    caption={t(language, "startup.preparingLibrary")}
                    detail={t(language, "startup.preparingLibraryDetail")}
                  />
                )}

                {filtered.length === 0 && !progress && !initialLoading && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 16,
                      padding: "40px 24px",
                      color: "var(--color-text-muted)",
                      textAlign: "center",
                    }}
                  >
                    <div
                      style={{
                        width: 64,
                        height: 64,
                        borderRadius: 999,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background:
                          "color-mix(in srgb, var(--color-primary) 12%, transparent)",
                        color: "var(--color-primary)",
                      }}
                    >
                      <LayoutGrid
                        size={26}
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                    </div>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 600,
                        color: "var(--color-text)",
                        maxWidth: 420,
                      }}
                    >
                      {items.length === 0
                        ? t(language, "library.noMediaStarting")
                        : filters.search.trim() && !hasNonSearchFilters
                          ? t(language, "library.noSearchResults", {
                              query: filters.search.trim(),
                            })
                          : hasNonSearchFilters || accountFilter != null
                            ? t(language, "library.noResultsFilters")
                            : activeTab !== "all"
                          ? t(language, "library.noCategory", {
                              category: t(
                                language,
                                (TABS.find((tab) => tab.id === activeTab)
                                  ?.labelKey ?? "nav.all") as never,
                              ).toLowerCase(),
                            })
                          : t(language, "library.noResultsFilters")}
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                      {items.length === 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={refreshLibrary}
                            style={{
                              padding: "8px 16px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--color-primary)",
                              color: "#fff",
                              fontSize: 13,
                              fontWeight: 600,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <RefreshCw size={14} strokeWidth={2.2} aria-hidden="true" />
                            {t(language, "library.refresh")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowSettings(true)}
                            style={{
                              padding: "8px 16px",
                              borderRadius: 999,
                              border:
                                "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                              background: "transparent",
                              color: "var(--color-text)",
                              fontSize: 13,
                              fontWeight: 600,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <SettingsIcon size={14} strokeWidth={2.0} aria-hidden="true" />
                            {t(language, "settings.title")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setFilters(defaultFilters(activeTab, prefs));
                            setAccountFilter(null);
                          }}
                          style={{
                            padding: "8px 16px",
                            borderRadius: 999,
                            border:
                              "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                            background: "transparent",
                            color: "var(--color-text)",
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {filters.search.trim() && !hasNonSearchFilters
                            ? t(language, "filter.clearSearch")
                            : t(language, "filter.clear")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
          </>
        )}
      </div>

      {/* Indexing progress, metadata-refresh progress, ratings-refresh progress,
          watch-providers backfill progress, and the post-indexing completion
          summary all render inline in the AppStatusBar (desktop) and
          MobileProgressStrip (mobile) — no floating cards that could cover
          page content or sidebar actions. */}
      <Toaster
        language={language}
        onGoToDownloads={() => switchTab("downloads")}
      >
        <UpdateToast language={language} />
        {indexError && (
          <IndexErrorToast
            message={indexError}
            language={language}
            onRetry={retryIndexing}
            onOpenSettings={() => setShowSettings(true)}
            onDismiss={clearIndexError}
          />
        )}
      </Toaster>

      {/* DetailPanel + TVShowPanel renders moved inline into MAIN CONTENT
          as DetailPage + TVShowPage. */}

      {fixMatchRequest && (
        <FixMatchModal
          itemIds={fixMatchRequest.itemIds}
          initialQuery={fixMatchRequest.initialQuery}
          initialMediaType={fixMatchRequest.initialMediaType}
          language={language}
          onApply={() => {}}
          onClose={() => setFixMatchRequest(null)}
        />
      )}

      {showBulkFix && (
        <FixMatchModal
          itemIds={Array.from(checkedIds)}
          initialQuery=""
          language={language}
          onApply={() => {}}
          onClose={() => {
            setShowBulkFix(false);
            exitSelect();
          }}
        />
      )}

      <DuplicateDownloadDialog
        request={dialogRequest}
        language={language}
        onChoose={chooseDuplicate}
      />

      <ConfirmDialog
        open={redownloadItem !== null}
        title={t(language, "detail.redownloadTitle")}
        description={t(language, "detail.redownloadBody", {
          name: redownloadItem?.filename ?? "",
        })}
        confirmLabel={t(language, "detail.redownload")}
        tone="primary"
        cancelLabel={t(language, "common.cancel")}
        onCancel={() => setRedownloadItem(null)}
        onConfirm={() => {
          const item = redownloadItem;
          setRedownloadItem(null);
          if (item) void startDownload(item, { replace: true }).catch(() => {});
        }}
      />

      {watchlistShowAdd && (
        <WatchlistAddModal
          language={language}
          watchlistedTmdbIds={watchlist.watchlistedTmdbIds}
          onAdd={watchlist.add}
          onClose={() => setWatchlistShowAdd(false)}
        />
      )}

      {watchlistAddPreset && (
        <WatchlistAddModal
          language={language}
          watchlistedTmdbIds={watchlist.watchlistedTmdbIds}
          onAdd={watchlist.add}
          onClose={() => setWatchlistAddPreset(null)}
          initialItem={watchlistAddPreset}
        />
      )}

      {showDevLog && showLog && (
        <ActivityLog
          language={language}
          entries={log}
          onClear={clearLog}
          onClose={() => setShowLog(false)}
        />
      )}

      {quitDialogVisible &&
        createPortal(
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 9999,
              background: "rgba(0,0,0,0.7)",
              backdropFilter: "blur(4px)",
              WebkitBackdropFilter: "blur(4px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "1.5rem",
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: 420,
                background: "var(--color-surface)",
                borderRadius: "var(--radius-lg)",
                border: "1px solid var(--color-border)",
                padding: "1.75rem",
                boxShadow: "0 24px 64px rgba(0,0,0,0.4)",
              }}
            >
              <div
                style={{
                  fontSize: 16,
                  fontWeight: 700,
                  color: "var(--color-text)",
                  marginBottom: 8,
                }}
              >
                {t(language, "quit.title")}
              </div>
              <div
                style={{
                  fontSize: 14,
                  color: "var(--color-text-muted)",
                  marginBottom: 24,
                }}
              >
                {t(language, "quit.body", { count: activeCount })}
              </div>
              <div
                style={{
                  display: "flex",
                  gap: 10,
                  justifyContent: "flex-end",
                }}
              >
                <button
                  onClick={cancelQuit}
                  style={{
                    padding: "0.5rem 1rem",
                    borderRadius: "var(--radius)",
                    border: "1px solid var(--color-border)",
                    background: "var(--color-surface-2)",
                    color: "var(--color-text)",
                    fontSize: 14,
                    cursor: "pointer",
                  }}
                >
                  {t(language, "quit.keep")}
                </button>
                <button
                  onClick={confirmQuit}
                  style={{
                    padding: "0.5rem 1rem",
                    borderRadius: "var(--radius)",
                    border: "none",
                    background: "var(--color-danger)",
                    color: "#fff",
                    fontSize: 14,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {t(language, "quit.confirm")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      <TelegramLinkPrompt language={language} links={peticiones.links} />
    </AppShell>
  );
}
