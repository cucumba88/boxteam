import PullToRefresh from "../components/PullToRefresh";
import SectionFade from "../components/SectionFade";
import SectionErrorBoundary from "../components/SectionErrorBoundary";
import { goBack, pageId, pushPath, replaceQuery, useBackClose } from "../lib/backClose";
import LoadFailed from "../components/LoadFailed";
import AccountFilter from "../features/accounts/AccountFilter";
import { accountOf, accountsByTitle, compareVersions, fileKey, titleGroupKey } from "../features/accounts/accountItems";
import { checkWritableAccounts, useFtpAccounts } from "../features/accounts/accountsStore";
import { useAccountFilter } from "../features/accounts/useAccountFilter";
import { MAIN_ACCOUNT } from "../features/accounts/types";
import { matchesHdrFilter, uhdBadge } from "../utils/techTags";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FTP_CONFIG_SAVED_EVENT } from "../components/FtpPermissionsPanel";
import { createPortal } from "react-dom";
import {
  ArrowDownUp,
  Ellipsis,
  CheckSquare,
  ChevronRight,
  Clapperboard,
  FileText,
  Layers,
  List,
  Pencil,
  Plus,
  Trash2,
  RefreshCw,
  Settings as SettingsIcon,
  Tv2,
} from "lucide-react";
import { call, isTauri } from "../lib/transport";
import { getConfig, prefetchConfig } from "../lib/configCache";
import { prefetchMedia } from "../lib/mediaCache";
import AppShell from "../shell/AppShell";
import AppSidebar, {
  type SidebarItem,
  type SidebarSection,
} from "../shell/AppSidebar";
import MobileHeader from "../shell/MobileHeader";
import { MobileTabBar, MoreSheet, type WebAccount } from "../shell/MobileNav";
import PhoneSort from "../shell/PhoneSort";
import SectionTabs from "../shell/SectionTabs";
import ViewSwitch, { type ViewMode } from "../shell/ViewSwitch";
import { isKind, isLibraryTab, isTransferTab, mobileNav, sidebarGroups, type NavEntry, type NavGroup } from "../shell/navGroups";
import { useMenu, type MenuPrefs } from "../shell/menuPrefs";
import { navName } from "../shell/navNames";
import WelcomeWizard from "../features/welcome/WelcomeWizard";
import { useWelcomeOpen } from "../features/welcome/welcomeState";
import { rememberVisible, wasVisible } from "../shell/rememberedNav";
import "../shell/navigation.css";
import Button from "../components/ui/Button";
import AppStatusBar from "../shell/AppStatusBar";
import CommandPalette, {
  type CommandItem,
} from "../shell/CommandPalette";
import { useCommandKey } from "../shell/usePlatform";
import { useIsMobile } from "../hooks/useIsMobile";
import { forgetScroll, useScrollMemory } from "../hooks/useScrollMemory";
import { useIndexing, MediaItem } from "../hooks/useIndexing";
import { useDownload } from "../hooks/useDownload";
import DuplicateDownloadDialog from "../features/mediaServers/DuplicateDownloadDialog";
import { useDuplicateDownloadGuard } from "../features/mediaServers/useDuplicateDownloadGuard";
import {
  askForBadges,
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
import { useDownloads, type DownloadItem } from "../hooks/useDownloads";
import FilterBar, { type Filters } from "../components/FilterBar";
import FilterChipRow from "../components/FilterChipRow";
import FilterSheet from "../components/FilterSheet";
import PersonBar from "../features/people/PersonBar";
import { titleKey } from "../features/people/titleKey";
import type { PersonRef } from "../features/people/types";
import { rememberPerson, usePeopleSearch, usePersonFilter } from "../features/people/usePeople";
import PeopleFound from "../features/people/PeopleFound";
import { MIN_PEOPLE_QUERY, searchByPeople } from "../features/people/searchByPeople";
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
const HomeTab = lazy(() => import("../features/home/HomeTab"));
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
import { onStored, personalChanged } from "../lib/personalChanged";
import { withoutExcluded } from "../utils/exclusions";
import { libraryKeys as buildLibraryKeys } from "../features/discover/discoverState";
import { isGuest } from "../features/peticiones/types";
import { useHouseholdEvents } from "../features/peticiones/household";
import { lastList } from "../features/lists/lastOpenList";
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
import LibraryEmpty from "../features/library/LibraryEmpty";
import { emptyReason } from "../features/library/emptyReason";
import { deduplicateByTitle, getAddedTimestamp } from "../features/library/titles";
import { SkeletonCards, SkeletonCollages, SkeletonStats } from "../components/Skeletons";
import SkeletonGrid from "../components/SkeletonGrid";
import AlphaJumpRail from "../components/AlphaJumpRail";
import { buildAlphaIndex, titleSortKey } from "../utils/alphaJump";
import ThemeRow from "../shell/ThemeRow";
import MobileProgressStrip from "../components/MobileProgressStrip";
import { AppLanguage, getLocalizedPosterPath, getLocalizedTitle } from "../utils/mediaLanguage";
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
  LANGUAGE_KEY,
  readLanguagePref,
  type LibraryKind,
  usePrefs,
  readPrefs,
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
  // A search or a filter there is always of «Todo»: other default tabs have none.
  if (path === "/" && filtersToSearchParams(filtersFromSearchParams(""), "")) return "all";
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
  person: "",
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
    person: /^\d+$/.test(p.get("person") ?? "") ? (p.get("person") ?? "") : "",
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
  if (filters.person) p.set("person", filters.person);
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
  section,
  resetKey,
  language,
}: {
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  section: string;
  resetKey: string;
  language: AppLanguage;
}) {
  const attach = useScrollMemory(section, resetKey);
  // On phones the 3-column row squeezed the title to nothing; there the
  // quality moves under the filename and only size + chevron stay right.
  const compact = useIsMobile();

  return (
    <div
      ref={attach}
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

export default function Library({
  startIndexingOnMount = false,
  headerSlot,
  account,
  showUsers = false,
  onCloseUsers,
  onLeaveUsers,
}: {
  startIndexingOnMount?: boolean;
  headerSlot?: React.ReactNode;
  /** Web only: who is signed in and what they can open. */
  account?: WebAccount;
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
    loadError,
    reloadLibrary,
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
    ready: downloadsReady,
    failed: downloadsFailed,
    refresh: refreshDownloads,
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
  const { excluded } = prefs;
  // Without what this person left out. Searching looks in everything.
  const shownItems = useMemo(() => withoutExcluded(accountItems, excluded), [accountItems, excluded]);
  const menu = useMenu();
  const welcomeOpen = useWelcomeOpen();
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
  const canConfigure = isTauri() || (!!webUser && webUser.role === "admin");
  const canSeeUploads = isTauri() || (!!webUser && webUser.role === "admin");
  const {
    uploads,
    paused: uploadsPaused,
    queueMode: uploadQueueMode,
    setQueueMode: setUploadQueueMode,
    ready: uploadsReady,
    failed: uploadsFailed,
    refresh: refreshUploads,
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
    : canSeeUploads && (uploadsReady ? uploadQueueMode && uploads.length > 0 : wasVisible("uploads"));
  useEffect(() => {
    if (uploadsReady) rememberVisible("uploads", uploadsTabVisible);
  }, [uploadsReady, uploadsTabVisible]);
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
    filters.person,
  ].filter(Boolean).length;
  const { person: filterPerson, titles: personTitles } = usePersonFilter(filters.person);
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
      personalChanged();
    } catch {
      /* storage unavailable — view just won't persist */
    }
  }, [allView]);
  useEffect(() => onStored("boxteam-all-view", () => setAllView(localStorage.getItem("boxteam-all-view") === "files" ? "files" : "grouped")), []);
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | undefined>(
    undefined,
  );
  const [visibleRange, setVisibleRange] = useState<{
    start: number;
    end: number;
  }>({ start: 0, end: 0 });
  // Active rail letter — updated by the grid only when the bucket actually
  // changes (~once per row of scroll), so this state change fires a few
  // times per second of scrolling instead of every frame.
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  // After a rail click we lock the highlight to the clicked letter so the
  // user always sees their click confirmed. Auto-clears after 1.5s — long
  // enough to cover the smooth-scroll animation, short enough that genuine
  // user scrolling takes over quickly.
  const [pinnedLetter, setPinnedLetter] = useState<string | null>(null);
  const pinTimerRef = useRef<number | null>(null);
  const [plexSettled, setPlexSettled] = useState(false);
  const settlePlex = useCallback(() => setPlexSettled(true), []);
  const [moreOpen, setMoreOpen] = useState(false);
  // «Biblioteca» goes back to the kind you were looking at.
  // The ES/EN switch is remembered in this browser; without a stored choice
  // the server's default language (loaded below) applies.
  const [language, setLanguageState] = useState<AppLanguage>(
    () => readLanguagePref() ?? "es",
  );
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const setLanguage = useCallback((next: AppLanguage) => {
    setLanguageState(next);
    writeLanguagePref(next);
  }, []);
  useEffect(() => onStored(LANGUAGE_KEY, () => setLanguageState(readLanguagePref() ?? "es")), []);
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

  /** How each section was being seen when it was left, for "back". */
  const leftViewsRef = useRef(new Map<TabId, { movie: "grouped" | "files"; tv: "shows" | "episodes" }>());
  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
    leftViewsRef.current.set(activeTab, { movie: movieView, tv: tvView });
  }, [activeTab, movieView, tvView]);

  // Each visit to a section is drawn anew, even right after another to the same.
  const [visit, setVisit] = useState(0);
  /** The step of the history whose list is, or was last, on screen. */
  const listPage = useRef(pageId());

  // Sync activeTab with browser back/forward in web mode.
  useEffect(() => {
    if (isTauri()) return;
    const handlePop = () => {
      openedFrom.current = null;
      // /ajustes deep-link → show settings overlay. Any other path closes it.
      const onSettingsUrl = window.location.pathname === "/ajustes";
      setShowSettings(onSettingsUrl);
      if (onSettingsUrl) return;
      // /usuarios is handled by the outer WebRouter; don't reset library
      // state (tab/filters/selection) while the users takeover is active.
      if (window.location.pathname === "/usuarios") return;
      const tab = tabFromPathname(prefs);
      setActiveTab(tab);
      const onList = window.location.pathname.split("/").filter(Boolean).length < 2;
      if (onList && pageId() !== listPage.current) {
        listPage.current = pageId();
        setVisit((n) => n + 1);
      }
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
      // Back in the same section, or in one left before: as it was.
      if (tab !== activeTabRef.current) {
        const left = leftViewsRef.current.get(tab);
        setMovieView(left?.movie ?? prefs.defaultMovieView);
        setTvView(left?.tv ?? prefs.defaultTvView);
      }
      setFilterDrawerOpen(false);
      setMoreOpen(false);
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
    replaceQuery(qs);
  }, [filters, activeTab, prefs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync showSettings state → URL (web mode). Opening pushes /ajustes;
  // closing pops back to the previous entry so the browser back button
  // returns to wherever the user came from.
  useEffect(() => {
    if (isTauri()) return;
    const onSettingsUrl = window.location.pathname === "/ajustes";
    if (showSettings && !onSettingsUrl) {
      pushPath("/ajustes");
    } else if (!showSettings && onSettingsUrl) {
      // We were on /ajustes and someone closed Settings without using the
      // back button — restore the active tab in the URL.
      const tabDefaultSort = isSortableTab(activeTab)
        ? prefs.defaultSort[activeTab]
        : "added-desc";
      const target =
        TAB_SLUGS[activeTab] +
        filtersToSearchParams(filters, tabDefaultSort);
      pushPath(target);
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
  useBackClose(() => setFilterDrawerOpen(false), isMobile && filterDrawerOpen);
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
  // as "Añadir" in Seguimiento, already on that title).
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

  /** The section a title was opened from, when it isn't the title's own. */
  const openedFrom = useRef<TabId | null>(null);

  const switchTab = (tab: TabId, push = true) => {
    // Close any takeovers first — Settings / user-management paint on top
    // of the library content, so without this the new tab would render
    // underneath and the click would look like a no-op.
    if (showSettings) setShowSettings(false);
    if (showUsers && onLeaveUsers) onLeaveUsers();
    openedFrom.current = null;
    // On the web it is a new step, with nothing remembered yet.
    if (push && isTauri()) forgetScroll(tab);
    setActiveTab(tab);
    if (push && !isTauri()) {
      pushPath(TAB_SLUGS[tab]);
      listPage.current = pageId();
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
    setMoreOpen(false);
    // Reset jump + active-letter state so the next grid mounts at the top
    // instead of re-running a stale scrollToIndex from the previous tab.
    setJumpRequest(undefined);
    setPinnedLetter(null);
    if (pinTimerRef.current) {
      window.clearTimeout(pinTimerRef.current);
      pinTimerRef.current = null;
    }
    setActiveLetter(null);
    setVisibleRange({ start: 0, end: 0 });
  };

  const handleCardSelect = useCallback(
    (item: MediaItem) => {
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
          pushPath(target);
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
      // With its filters: coming back here later has to find the same list.
      const defaultSort = isSortableTab(activeTab) ? prefs.defaultSort[activeTab] : "added-desc";
      pushPath(tabSlug + filtersToSearchParams(filters, defaultSort));
    }
  };

  /** Out of a title's page, to wherever it was opened from. */
  const closeTitle = () => {
    // The same step as the phone's gesture: handlePop does the rest.
    if (detailIdFromPath() != null && goBack()) return;
    setSelected(null);
    setSelectedGroupedView(false);
    setTvShow(null);
    const from = openedFrom.current;
    openedFrom.current = null;
    if (!from || from === activeTab) {
      popDetailFromUrl();
      return;
    }
    const left = leftViewsRef.current.get(from);
    setActiveTab(from);
    setFilters(defaultFilters(from, prefs));
    setMovieView(left?.movie ?? prefs.defaultMovieView);
    setTvView(left?.tv ?? prefs.defaultTvView);
  };
  // A file with no known title has no address of its own to go back from.
  const openTitle = tvShow ?? selected;
  useBackClose(closeTitle, !!openTitle && !openTitle.tmdb_id);

  /** Descubrir → the title's page in the library (with the tab's URL). */
  const handleOpenFromDiscover = (tmdbId: number, mediaType: "movie" | "tv") => {
    const found = items.find(
      (item) => item.tmdb_id === tmdbId && (item.tmdb_type === "tv" ? "tv" : "movie") === mediaType,
    );
    const targetTab: TabId =
      found?.media_type === "documentary" || found?.media_type === "classic" || found?.media_type === "classic_tv"
        ? found.media_type
        : mediaType === "movie" ? "movie" : "tv";
    // The title's page is the step to undo: "back" returns here, and not to a
    // list that was never on screen.
    const from = activeTab;
    switchTab(targetTab, !found);
    if (!found) return;
    openedFrom.current = from;
    handleCardSelect(found);
  };

  /** From a title's page to everything there is of someone. */
  const openPerson = (person: PersonRef) => {
    rememberPerson(person);
    switchTab("all");
    setFilters({ ...defaultFilters("all", prefs), person: String(person.id) });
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
    } else if (target?.to === "approvals") {
      switchTab("peticiones");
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
  useHouseholdEvents();
  const peticiones = usePeticionesLinks();
  const telegramPending = useTelegramPending(peticiones.links, peticiones.own);
  const notices = useNotices(language, openNotice, !initialLoading);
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
  // Until the accounts are read, the menu keeps the entries it had last time:
  // «Del grupo» showing up a moment later used to push the rest down.
  const peticionesTabVisible = peticiones.loading ? wasVisible("peticiones") : peticiones.links.length > 0;
  useEffect(() => {
    if (!peticiones.loading) rememberVisible("peticiones", peticiones.links.length > 0);
  }, [peticiones.loading, peticiones.links.length]);
  const peticionesOpen = usePeticionesOpenCount(peticiones.connected);
  // Someone who asks with an admin's account has no lists of their own to see.
  const listsTabVisible = peticionesTabVisible && (peticiones.own.length > 0 || (peticiones.connected.length === 0 && !isGuest(peticiones.links)));
  const visibleTabs = useMemo(
    () =>
      TABS.filter(
        (tab) =>
          (tab.id !== "uploads" || uploadsTabVisible) &&
          !excluded.kinds.includes(tab.id as LibraryKind) &&
          (tab.id !== "peticiones" || peticionesTabVisible) &&
          (tab.id !== "lists" || listsTabVisible),
      ),
    [uploadsTabVisible, peticionesTabVisible, listsTabVisible, excluded.kinds],
  );
  useEffect(() => {
    if (excluded.kinds.includes(activeTab as LibraryKind)) switchTab("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, excluded.kinds]);
  useEffect(() => {
    if (peticiones.loading) return;
    if ((activeTab === "peticiones" && !peticionesTabVisible) || (activeTab === "lists" && !listsTabVisible)) {
      switchTab("all");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, peticiones.loading, peticionesTabVisible, listsTabVisible]);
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
    for (const item of shownItems) {
      for (const id of ["movie", "classic", "tv", "classic_tv", "documentary"] as const) {
        if (tabFilter(item, id)) byTab[id].push(item);
      }
    }
    return {
      // Match the header count: grouped view counts titles, the files view
      // counts files.
      all: allView === "grouped" ? deduplicateByTitle(shownItems, defaultAccount).length : shownItems.length,
      movie: deduplicateByTitle(byTab.movie, defaultAccount).length,
      classic: deduplicateByTitle(byTab.classic, defaultAccount).length,
      tv: deduplicateByTitle(byTab.tv, defaultAccount).length,
      classic_tv: deduplicateByTitle(byTab.classic_tv, defaultAccount).length,
      documentary: deduplicateByTitle(byTab.documentary, defaultAccount).length,
    };
  }, [shownItems, allView, defaultAccount]);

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

  const hasSearch = filters.search.trim() !== "";
  const tabItems = useMemo(
    () => (hasSearch ? accountItems : shownItems).filter((item) => tabFilter(item, activeTab)),
    [activeTab, accountItems, shownItems, hasSearch],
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

  // Cast and direction are searched where they are kept, not here.
  const { people: peopleFound, pending: peoplePending } = usePeopleSearch(
    filters.search,
    null,
    isLibraryTab(activeTab) && filters.search.trim().length >= MIN_PEOPLE_QUERY && parseExternalId(filters.search) == null,
  );

  const { items: filtered, byText: foundByText } = useMemo(() => {
    const q = foldForSearch(filters.search);
    // A pasted IMDb/TMDB id (or link) finds the titles that carry it; a bare
    // number also still matches as text ("1917", "300").
    const externalId = parseExternalId(filters.search);
    const matchesText = (item: MediaItem) =>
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
    const matchingItems = filterableItems
      .filter((item) => {
        const matchesGenre =
          !filters.genre ||
          (parsedGenreMap.get(item.id) ?? []).includes(Number(filters.genre));
        const matchesPlatform =
          !filters.platform ||
          (parsedPlatformMap.get(item.id) ?? []).includes(
            Number(filters.platform),
          );
        const key = filters.person ? titleKey(item) : null;
        const matchesPerson =
          !filters.person || (key != null && personTitles?.has(key) === true);
        return (
          (!filters.releaseType ||
            normalizeReleaseType(item.release_type) === filters.releaseType) &&
          (!filters.resolution ||
            normalizeResolution(item.resolution) === filters.resolution) &&
          matchesHdrFilter(item.hdr, filters.hdr) &&
          (!filters.codec || normalizeCodec(item.codec) === filters.codec) &&
          matchesGenre &&
          matchesPlatform &&
          matchesPerson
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
    const found = q ? searchByPeople(sortedItems, matchesText, peopleFound) : { items: sortedItems, byText: sortedItems.length };
    if (!useGroupedMovies) return found;
    const byText = deduplicateByTitle(found.items.slice(0, found.byText), defaultAccount);
    return {
      items: [...byText, ...deduplicateByTitle(found.items.slice(found.byText), defaultAccount)],
      byText: byText.length,
    };
  }, [filterableItems, filters, language, peopleFound, parsedGenreMap, parsedPlatformMap, personTitles, searchHaystacks, useGroupedMovies, ratingOrder, defaultAccount]);

  // Empty-state copy: distinguish "your search/filters matched nothing" from
  // "this tab has no content at all" (only the latter points at folder types).
  const hasNonSearchFilters =
    filters.releaseType !== "" ||
    filters.resolution !== "" ||
    filters.hdr !== "" ||
    filters.codec !== "" ||
    filters.genre !== "" ||
    filters.platform !== "" ||
    filters.person !== "";
  const viewModes: ViewMode[] | null =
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

  const viewResetKey = `${activeTab}:${filters.search}:${filters.releaseType}:${filters.resolution}:${filters.hdr}:${filters.codec}:${filters.genre}:${filters.platform}:${filters.person}:${filters.sort}:${tvView}:${movieView}:${allView}:${accountFilter}`;

  const isAlphaSort =
    filters.sort === "title-asc" || filters.sort === "title-desc";
  const showAlphaRail =
    isAlphaSort &&
    filtered.length > 0 &&
    // Two alphabets one after the other: the rail would lead to the wrong one.
    (foundByText === 0 || foundByText === filtered.length) &&
    activeTab !== "downloads" &&
    activeTab !== "uploads" &&
    activeTab !== "watchlist" &&
    activeTab !== "peticiones" &&
    activeTab !== "stats" &&
    activeTab !== "lists" &&
    activeTab !== "home" &&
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

  const sectionTitle: Record<TabId, string> = {
    home: t(language, "nav.home"),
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

  // Settings and the user management take the same space: the last one opened
  // stays.
  useEffect(() => {
    if (showUsers) setShowSettings(false);
  }, [showUsers]);
  useEffect(() => {
    if (showSettings) onLeaveUsers?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings]);
  const usersOpener = account?.onUsers;
  const openUsers = usersOpener && (() => {
    setMoreOpen(false);
    usersOpener();
  });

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
      activeTab === "home" ||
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
      activeTab === "home" ||
      activeTab === "discover" ||
      badgePayload.length === 0
    )
      return;
    const startedAt = Date.now();
    const requestId = ++badgeRequestIdRef.current;
    const run = async () => {
      const mergedResults: Array<MediaBadgeResult> = [];

      await askForBadges(
        badgePayload,
        (batch) => call<Array<MediaBadgeResult>>("check_media_badges", { items: batch }),
        (results) => {
          mergedResults.push(...results);
          // Progressive UI update: paint the badges as each answer arrives.
          setBadgeMap((prev) => ({
            ...prev,
            ...Object.fromEntries(results.map((r) => [r.id, fromBadgeResult(r)])),
          }));
        },
        () => requestId === badgeRequestIdRef.current,
      );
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

    void askForBadges(
      payload,
      (batch) => call<Array<MediaBadgeResult>>("check_media_badges", { items: batch }),
      (results) =>
        setBadgeMap((prev) => ({
          ...prev,
          ...Object.fromEntries(results.map((r) => [r.id, fromBadgeResult(r)])),
        })),
      () => requestId === badgeRequestIdRef.current,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvShowEpisodesKey, badgeRefreshTick]);

  // ─── Sidebar sections ─────────────────────────────────────────────────
  // Grouped nav for the desktop sidebar — Library tabs above Transfers.
  const shellLabels =
    language === "es"
      ? {
          library: "Biblioteca",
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
  // The menu always leads to a section's main page: it starts afresh, also
  // when it is the one on screen with something of its own open.
  const goToSection = (tab: TabId) => {
    lastList.open = null;
    setVisit((n) => n + 1);
    switchTab(tab);
  };
  // A menu entry stands for one or more tabs: it opens its first.
  const openEntry = (entry: NavEntry) => goToSection(entry.tabs[0]);
  const entryView = (entry: NavEntry) => {
    const def = TABS.find((tab) => tab.id === entry.tabs[0])!;
    return {
      id: entry.id,
      label: navName(language, entry.id),
      icon: entry.id === "transfers" ? ArrowDownUp : entry.id === "more" ? Ellipsis : def.icon,
      active: !showSettings && !showUsers && entry.tabs.includes(activeTab),
      count: entry.id === "library" ? tabCounts.all : entry.tabs.reduce((sum, id) => sum + (tabCounts[id] ?? 0), 0),
      onSelect: () => openEntry(entry),
    };
  };
  const visibleTabIds = visibleTabs.map((tab) => tab.id);
  const menuGroups = sidebarGroups(visibleTabIds, menu);
  const menuEntries = menuGroups.flatMap((group) => group.entries);
  // On the desktop the tabs of a page go away once the menu has them all.
  const libraryInMenu = !isMobile && visibleTabIds.filter(isKind).every((id) => menuEntries.some((entry) => entry.id === id));
  // The page on screen takes only what the welcome changed.
  const applyPrefs = (before: UserPrefs) => {
    const now = readPrefs();
    if (now.defaultMovieView !== before.defaultMovieView) setMovieView(now.defaultMovieView);
    if (now.defaultTvView !== before.defaultTvView) setTvView(now.defaultTvView);
    // They just chose where to start: there it is.
    if (now.defaultTab !== before.defaultTab) {
      switchTab(now.defaultTab);
      return;
    }
    if (!isSortableTab(activeTab)) return;
    const sort = now.defaultSort[activeTab];
    if (sort !== before.defaultSort[activeTab]) setFilters((current) => ({ ...current, sort }));
  };
  const uploadsNote =
    !canSeeUploads || uploadsTabVisible || (isTauri() ? ftpWriteState === null : !uploadsReady)
      ? undefined
      : t(language, isTauri() ? "menu.uploadsNoWrite" : "menu.uploadsWeb");
  // A section shows its count even when it is 0, but not before the first
  // load lands, or every one would flash "0". Transfers only while active.
  const showZero: Partial<Record<NavEntry["id"], boolean>> = {
    library: !initialLoading,
    watchlist: !watchlist.loading,
    peticiones: peticionesOpen !== null,
  };
  const groupLabels = { main: undefined, group: t(language, "nav.groupSection"), mine: t(language, "nav.mineSection") };
  const menuItem = (entry: NavEntry): SidebarItem => ({
    ...entryView(entry),
    // «Más» would add up things that have nothing to do with each other.
    count: entry.children ? undefined : entryView(entry).count,
    showZero: showZero[entry.id] ?? (isLibraryTab(entry.tabs[0]) && !initialLoading),
    children: entry.children?.map(menuItem),
  });
  const sectionsOf = (groups: NavGroup[]): SidebarSection[] =>
    groups.map((group) => ({
      id: group.id,
      label: groupLabels[group.id],
      items: group.entries.map(menuItem),
    }));
  const sidebarSections = sectionsOf(menuGroups);
  // Totals are noise in the bar: only pending transfers get a badge there.
  const barItem = (entry: NavEntry) => {
    const view = entryView(entry);
    const short = entry.id === "classic" ? "nav.classicsShort" : entry.id === "classic_tv" ? "nav.classicTvShort" : null;
    return {
      ...view,
      label: short ? t(language, short) : view.label,
      count: isTransferTab(entry.tabs[0]) ? view.count : undefined,
    };
  };
  const phoneItems = (look: MenuPrefs) => {
    const { bar, more } = mobileNav(visibleTabIds, look, prefs.defaultTab === "home");
    return { bar: bar.map(barItem), more: more.map(entryView) };
  };
  const { bar: barItems, more: moreItems } = phoneItems(menu);
  /** What the welcome shows of a menu before it is chosen. */
  const previewMenu = (prefs: MenuPrefs) => ({ sections: sectionsOf(sidebarGroups(visibleTabIds, prefs)), ...phoneItems(prefs) });
  // Their own posters, so that Ajustes and the welcome show the real thing.
  const samplesOpen = showSettings || welcomeOpen;
  const samples = useMemo(() => {
    if (!samplesOpen) return [];
    const withPoster = shownItems.filter((item) => item.tmdb_poster).slice(0, 400);
    const uhd = withPoster.find((item) => uhdBadge(item.resolution, item.hdr));
    return deduplicateByTitle(uhd ? [uhd, ...withPoster] : withPoster, defaultAccount).slice(0, 10);
  }, [samplesOpen, shownItems, defaultAccount]);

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
        onSelect: () => goToSection(tab.id),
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
      section={activeTab}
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
        section={activeTab}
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
        onActiveLetterChange={handleActiveLetterChange}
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

  // Built only when Descargas or Inicio is open: the library can have 20 000 files.
  const downloadPosters = useMemo(() => {
    const wanted = new Set(activeTab === "downloads" || activeTab === "home" || welcomeOpen ? downloads.map(fileKey) : []);
    if (wanted.size === 0) return new Map<string, string | null>();
    return new Map(
      items.filter((item) => wanted.has(fileKey(item))).map((item) => [fileKey(item), getLocalizedPosterPath(item, language)]),
    );
  }, [activeTab, welcomeOpen, downloads, items, language]);
  const downloadPoster = (item: DownloadItem) => downloadPosters.get(fileKey(item)) ?? null;
  const homePage = (preview = false) => (
    <Suspense fallback={null}>
      <HomeTab
        language={language}
        items={shownItems}
        loading={initialLoading}
        defaultAccount={defaultAccount}
        libraryKeys={discoverLibraryKeys}
        watchlist={watchlist}
        downloads={downloads}
        posterOf={downloadPoster}
        peticionesAccounts={peticiones.connected}
        listAccounts={peticiones.own}
        onOpenTab={switchTab}
        onOpenItem={(item) => {
          if (item.tmdb_id) {
            handleOpenFromDiscover(item.tmdb_id, item.tmdb_type === "tv" ? "tv" : "movie");
            return;
          }
          switchTab("all", false);
          openedFrom.current = "home";
          handleCardSelect(item);
        }}
        onOpenTitle={handleOpenFromDiscover}
        onOpenRequest={(key) => {
          switchTab("peticiones");
          setPeticionToOpen(key);
        }}
        onOpenPeticionesSettings={() => {
          setSettingsFocus("peticiones");
          setShowSettings(true);
        }}
        preview={preview}
      />
    </Suspense>
  );
  const viewLabel = language === "es" ? "Vista" : "View";
  const onLibraryPage = isLibraryTab(activeTab);
  // The phone has Descargas and Subidas apart, one in the bar and one in «Más».
  const onTransfersPage = isTransferTab(activeTab) && !isMobile && menuEntries.some((entry) => entry.id === "transfers");
  const pageTitle = onLibraryPage && (!libraryInMenu || activeTab === "all")
    ? t(language, "nav.library")
    : onTransfersPage
      ? t(language, "nav.transfers")
      : sectionTitle[activeTab];
  const shownCount = activeTab === "watchlist" ? watchlist.items.length : filtered.length;
  // In the library the tabs already count: only when a search or a filter
  // leaves a different number on screen.
  const pageCount =
    activeTab === "watchlist" || (onLibraryPage && !initialLoading && shownCount !== tabCounts[activeTab])
      ? shownCount === 1
        ? t(language, "library.titlesCountOne")
        : t(language, "library.titlesCount", { count: shownCount })
      : null;
  const pageTabs = ((onLibraryPage && !libraryInMenu) || onTransfersPage) && (
    <SectionTabs
      label={pageTitle}
      active={activeTab}
      onChange={switchTab}
      tabs={visibleTabs
        .filter((tab) => (onLibraryPage ? isLibraryTab(tab.id) : isTransferTab(tab.id)))
        .map((tab) => ({
          id: tab.id,
          label: sectionTitle[tab.id],
          count: onLibraryPage ? (initialLoading || loadError ? undefined : tabCounts[tab.id]) : tabCounts[tab.id] || undefined,
        }))}
    />
  );
  const peopleFoundRow = peopleFound && (
    <PeopleFound people={peopleFound} items={items} language={language} onOpen={openPerson} />
  );
  const accountFilterRow = (
    <AccountFilter
      accounts={accounts}
      selected={accountFilter}
      onSelect={setAccountFilter}
      label={t(language, "accounts.filter")}
      allLabel={t(language, "accounts.all")}
      mobile={isMobile}
    />
  );
  // Select, refresh, add… On the phone it goes in the header.
  const sectionActions = (
    <>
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
              title={language === "es" ? "Añadir título" : "Add title"}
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
              {!isMobile && (language === "es" ? "Añadir" : "Add")}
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
      ) : !onLibraryPage ? null : selecting ? (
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
            <span className="wide-label">{t(language, "library.select")}</span>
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
            <span className="wide-label">
              {t(language, libraryBusy ? "library.refreshing" : "library.refreshShort")}
            </span>
          </button>
        </>
      )}
    </>
  );

  // Sidebar footer slot: theme (desktop app) or avatar menu (web). The
  // language is in Ajustes → Apariencia.
  const sidebarFooter = (
    <>
      {isTauri() && <ThemeRow language={language} />}
      {headerSlot}
    </>
  );

  const sidebarNode = (
    <AppSidebar
      sections={sidebarSections}
      onOpenSettings={() => setShowSettings(true)}
      settingsLabel={t(language, "settings.title")}
      settingsActive={showSettings}
      users={openUsers && { label: t(language, "nav.users"), active: showUsers && !showSettings, onOpen: openUsers }}
      // Phones have the account in «Más». Don't mount headerSlot (UserMenu)
      // there too — otherwise the
      // display:none sidebar instance also mounts, its hidden button
      // returns a zero-rect, and its portal renders at (8,8) overlapping
      // the real mobile menu.
      footerSlot={isMobile ? undefined : sidebarFooter}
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
            ? "Buscar en la biblioteca y acciones…"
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
        section={activeTab === "all" ? null : activeTab}
        language={language}
        onChange={setFilters}
      />

      {/* Phone header. A ficha, Ajustes and the users page bring their own bar. */}
      {isMobile &&
        (showSettings || showUsers || selected || tvShow ? (
          <div className="mobile-header-inset" />
        ) : (
          <MobileHeader
            key={activeTab}
            language={language}
            title={
              selecting || watchlistSelecting
                ? t(language, "library.selectedCount", {
                    count: selecting ? checkedIds.size : watchlistCheckedIds.size,
                  })
                : pageTitle
            }
            search={
              onLibraryPage && !selecting
                ? { value: filters.search, onChange: (search) => setFilters({ ...filters, search }) }
                : undefined
            }
            filters={
              onLibraryPage && !selecting
                ? { count: mobileFilterCount, onOpen: () => setFilterDrawerOpen(true) }
                : undefined
            }
            actions={
              selecting || activeTab === "watchlist" ? sectionActions : activeTab === "peticiones" ? (
                // Peticiones puts its «Pedir» here.
                <span id="peticiones-header-slot" style={{ display: "contents" }} />
              ) : undefined
            }
            bell={selecting || watchlistSelecting ? undefined : bell}
          />
        ))}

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

      {isMobile && (
        <MobileTabBar
          language={language}
          items={barItems}
          moreActive={showSettings || showUsers || (moreItems.some((item) => item.active) && !barItems.some((item) => item.active))}
          moreOpen={moreOpen}
          onMore={() => setMoreOpen(true)}
        />
      )}
      {isMobile && moreOpen && (
        <MoreSheet
          language={language}
          items={moreItems}
          settingsActive={showSettings}
          onOpenSettings={() => {
            setMoreOpen(false);
            setShowSettings(true);
          }}
          onLanguageChange={setLanguage}
          usersActive={showUsers && !showSettings}
          account={
            account && {
              ...account,
              onOpen: () => {
                setMoreOpen(false);
                account.onOpen();
              },
              onUsers: openUsers,
            }
          }
          onClose={() => setMoreOpen(false)}
        />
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
                // Installed app: below the notch.
                padding: "calc(0.5rem + env(safe-area-inset-top, 0px)) 0.5rem 0.5rem 1.25rem",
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
                aria-label={t(language, "common.close")}
                style={{
                  width: 44,
                  height: 44,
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
                padding: "1.25rem 1rem calc(1.25rem + env(safe-area-inset-bottom, 0px)) 1.25rem",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  block
                  icon={RefreshCw}
                  disabled={libraryBusy}
                  title={t(language, "library.refreshHelp")}
                  onClick={() => {
                    setFilterDrawerOpen(false);
                    refreshLibrary();
                  }}
                >
                  {t(language, libraryBusy ? "library.refreshing" : "library.refreshShort")}
                </Button>
              </div>
              <FilterBar
                filters={filters}
                items={filterableItems}
                section={activeTab === "all" ? null : activeTab}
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
        <SectionErrorBoundary
          language={language}
          section={showSettings ? "settings" : showUsers ? "users" : `${activeTab}:${selected?.id ?? tvShow?.id ?? ""}`}
        >
        {/* Settings takes precedence over media views — opening it always
            replaces the current content area. */}
        {showSettings && (
          <Suspense fallback={null}>
            <Settings
              language={language}
              onLanguageChange={setLanguage}
              canUpload={uploadsTabVisible}
              visibleTabs={visibleTabIds}
              uploadsNote={uploadsNote}
              samples={samples}
              focusSection={settingsFocus}
              uploadQueueMode={uploadQueueMode}
              onUploadQueueModeChange={canSeeUploads ? (on) => void setUploadQueueMode(on) : undefined}
              // handlePop closes it, once the page below is the current one.
              onClose={() => {
                if (window.location.pathname !== "/ajustes" || !goBack()) setShowSettings(false);
              }}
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
            onClose={closeTitle}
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
            onOpenPerson={openPerson}
          />
        )}

        {!showSettings && !showUsers && !tvShow && selected && (
          <DetailPage
            // On a phone, picking another version keeps your place in the
            // list: only the fixed download button changes.
            key={isMobile ? titleGroupKey(selected) : selected.id}
            item={selected}
            language={language}
            relatedItems={
              isFilmType(selected.media_type) ? getMovieVersions(selected) : []
            }
            groupedView={selectedGroupedView}
            onClose={closeTitle}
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
            onOpenPerson={openPerson}
          />
        )}

        {!showSettings && !showUsers && !selected && !tvShow && (
          <>
        {!isMobile && (
          <div className="page-toolbar">
            <div className="page-toolbar-row">
              <h1>
                {pageTitle}
                {pageCount !== null && <span>{pageCount}</span>}
              </h1>
              {onLibraryPage && (
                <div style={{ flex: 1, minWidth: 0 }}>
                  <FilterChipRow
                    filters={filters}
                    person={filterPerson}
                    items={filterableItems}
                    language={language}
                    onChange={setFilters}
                    onOpenFilters={() => setFilterSheetOpen(true)}
                    searchInputRef={searchInputRef}
                    view={viewModes && <ViewSwitch label={viewLabel} modes={viewModes} />}
                  />
                </div>
              )}
              {(activeTab === "watchlist" || (onLibraryPage && !pageTabs)) && <div className="page-toolbar-actions">{sectionActions}</div>}
              {/* Peticiones puts its «Pedir» here. */}
              {activeTab === "peticiones" && <span id="peticiones-header-slot" style={{ marginLeft: "auto", display: "inline-flex" }} />}
            </div>
            {pageTabs && (
              <div className="page-toolbar-row">
                <div style={{ flex: 1, minWidth: 0 }}>{pageTabs}</div>
                {onLibraryPage && (
                  <div className="page-toolbar-actions">
                    {sectionActions}
                  </div>
                )}
              </div>
            )}
            {onLibraryPage && accounts.length > 1 && accountFilterRow}
            {onLibraryPage && peopleFoundRow}
          </div>
        )}
        {isMobile && onLibraryPage && (
          <div className="mobile-library-bar">
            {pageTabs}
            {accounts.length > 1 && accountFilterRow}
            {filterPerson && (
              <PersonBar
                person={filterPerson}
                language={language}
                onClear={() => setFilters({ ...filters, person: "" })}
              />
            )}
            {peopleFoundRow}
            {!selecting && (initialLoading || tabItems.length > 0) && (
              <div className="mobile-library-tools">
                <PhoneSort language={language} value={filters.sort} onChange={(sort) => setFilters({ ...filters, sort })} />
                {viewModes && <ViewSwitch label={viewLabel} modes={viewModes} />}
                <button
                  type="button"
                  className="phone-select"
                  disabled={filtered.length === 0}
                  aria-label={t(language, "library.selectMultiple")}
                  onClick={() => setSelecting(true)}
                >
                  <CheckSquare size={16} strokeWidth={2.1} aria-hidden="true" />
                </button>
              </div>
            )}
            {pageCount !== null && <span className="mobile-library-count">{pageCount}</span>}
          </div>
        )}

        {/* Runs to the bottom edge on mobile: the grid scrolls behind the
            bottom tab bar, and every view inside (grid, episode list,
            transfers) pads its own end so the last row clears the bar. */}
        <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
          {/* Scrollable content grid */}
          <SectionFade key={visit} section={activeTab} style={{ flex: 1, overflow: "hidden", position: "relative" }}>
            {activeTab === "uploads" ? (
              <UploadsTab
                uploads={uploads}
                ready={uploadsReady}
                failed={uploadsFailed}
                onReload={() => void refreshUploads().catch(() => {})}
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
            ) : activeTab === "home" ? (
              loadError && items.length === 0 && !initialLoading
                ? <LoadFailed language={language} detail={loadError} onRetry={reloadLibrary} />
                : homePage()
            ) : activeTab === "discover" ? (
              <Suspense fallback={<div style={{ padding: "20px 24px" }}><SkeletonCards label={t(language, "common.loading")} columns="repeat(auto-fill, minmax(140px, 1fr))" gap={16} /></div>}>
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
              <Suspense fallback={<div style={{ padding: "20px 24px" }}><SkeletonCollages label={t(language, "common.loading")} /></div>}>
                <ListsTab
                  language={language}
                  accountsLoading={peticiones.loading}
                  accountsFailed={peticiones.failed}
                  onRetryAccounts={peticiones.refresh}
                  accounts={peticiones.own}
                  libraryKeys={discoverLibraryKeys}
                  onOpenTitle={handleOpenFromDiscover}
                  onOpenSettings={() => {
                    setSettingsFocus("peticiones");
                    setShowSettings(true);
                  }}
                />
              </Suspense>
            ) : activeTab === "stats" ? (
              <Suspense fallback={<div style={{ padding: "20px 24px" }}><SkeletonStats label={t(language, "common.loading")} /></div>}>
                <StatsTab
                  language={language}
                  accountsLoading={peticiones.loading}
                  accountsFailed={peticiones.failed}
                  onRetryAccounts={peticiones.refresh}
                  links={peticiones.links}
                  accounts={peticiones.own}
                  showShare={showStatsShare}
                  onShareShown={() => setShowStatsShare(false)}
                  libraryKeys={discoverLibraryKeys}
                  canUpload={uploadsTabVisible}
                  onOpenRequests={(key) => {
                    switchTab("peticiones");
                    if (key) setPeticionToOpen(key);
                  }}
                  onOpenTitle={handleOpenFromDiscover}
                  onOpenSettings={() => {
                    setSettingsFocus("peticiones");
                    setShowSettings(true);
                  }}
                />
              </Suspense>
            ) : activeTab === "downloads" ? (
              <PullToRefresh language={language} onRefresh={async () => void refreshDownloads()}>
              <DownloadsTab
                language={language}
                downloads={downloads}
                ready={downloadsReady}
                failed={downloadsFailed}
                onReload={() => void refreshDownloads()}
                posterOf={downloadPoster}
                cancelDownload={cancelDownload}
                pauseDownload={pauseDownload}
                clearCompleted={clearCompleted}
                retryDownload={retryDownload}
                openDownloadFolder={openDownloadFolder}
                deleteDownload={deleteDownload}
              />
              </PullToRefresh>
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
                topLoading={!plexSettled}
                top={
                  <PlexInbox
                    settled={plexSettled}
                    onSettled={settlePlex}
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
              <PullToRefresh language={language} onRefresh={refreshLibrary}>
                {mediaContent}

                {initialLoading && items.length === 0 && (
                  <SkeletonGrid
                    caption={t(language, "startup.preparingLibrary")}
                    detail={t(language, "startup.preparingLibraryDetail")}
                  />
                )}

                {loadError && items.length === 0 && !initialLoading && (
                  <div style={{ position: "absolute", inset: 0, overflowY: "auto" }}>
                    <LoadFailed language={language} detail={loadError} onRetry={reloadLibrary} />
                  </div>
                )}
                {!loadError && filtered.length === 0 && !progress && !initialLoading && !(filters.person && !personTitles) && !peoplePending && (
                  <div style={{ position: "absolute", inset: 0, overflowY: "auto" }}>
                    <LibraryEmpty
                      language={language}
                      reason={emptyReason({
                        libraryEmpty: items.length === 0,
                        sectionCount: tabItems.length,
                        searching: filters.search.trim() !== "",
                        filtering: hasNonSearchFilters,
                        oneAccount: accountFilter != null,
                      })}
                      section={activeTab === "all" ? null : sectionTitle[activeTab]}
                      sectionIcon={TABS.find((tab) => tab.id === activeTab)?.icon}
                      query={filters.search.trim()}
                      account={accounts.find((a) => a.id === accountFilter)?.name ?? "FTP"}
                      canConfigure={canConfigure}
                      busy={libraryBusy}
                      onRefresh={refreshLibrary}
                      onOpenSettings={() => setShowSettings(true)}
                      onSeeAll={() => {
                        const search = filters.search;
                        switchTab("all");
                        if (search.trim()) setFilters({ ...defaultFilters("all", prefs), search });
                      }}
                      onClearSearch={() => setFilters({ ...filters, search: "" })}
                      onClearFilters={() => setFilters({ ...defaultFilters(activeTab, prefs), search: filters.search })}
                      onAllAccounts={() => setAccountFilter(null)}
                    />
                  </div>
                )}
              </PullToRefresh>
            )}
          </SectionFade>
        </div>
          </>
        )}
        </SectionErrorBoundary>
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
      {welcomeOpen && !initialLoading && !peticiones.loading && (
        <WelcomeWizard
          language={language}
          visible={visibleTabIds}
          allView={allView}
          onAllView={setAllView}
          onLanguage={setLanguage}
          onDone={applyPrefs}
          previewMenu={previewMenu}
          samples={samples}
          homePreview={homePage(true)}
        />
      )}
      {/* One question at a time: its own offer waits for the welcome. */}
      <TelegramLinkPrompt language={language} links={peticiones.links} auto={!welcomeOpen} />
    </AppShell>
  );
}
