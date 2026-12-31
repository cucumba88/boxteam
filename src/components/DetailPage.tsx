import { isTvType } from "../utils/mediaKind";
import { useFtpAccount } from "../features/accounts/accountsStore";
import AccountTag from "../features/accounts/AccountTag";
import { fileKey } from "../features/accounts/accountItems";
import { audioLabel, hdrLabel, isPremiumAudio, videoFormatLabel } from "../utils/techTags";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Download,
  ExternalLink,
  Film,
  Folder,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { isTauri } from "../lib/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { PlexIcon, EmbyIcon } from "./ServerIcons";
import type { DownloadItem } from "../hooks/useDownloads";
import type { MediaItem } from "../hooks/useIndexing";
import { localCopyOf, type DownloadOptions } from "../features/downloads/localCopy";
import type { MediaBadge } from "../features/mediaServers/presence";
import { useOverview } from "../hooks/useOverview";
import FixMatchModal from "./FixMatchModal";
import {
  AppLanguage,
  getLocalizedPosterPath,
  getLocalizedTitle,
} from "../utils/mediaLanguage";
import {
  allAvailableRatings,
  formatRating,
  ratingLabel,
  resolveRating,
  useRatingOrder,
} from "../lib/ratingSource";
import RatingSourceLogo from "./RatingSourceLogo";
import { t } from "../utils/i18n";
import { GENRE_MAP } from "../utils/genres";
import { PROVIDER_BY_ID, parseProviders } from "../utils/providers";
import PlatformLogo from "./PlatformLogo";
import {
  folderPath,
  formatBytes,
  formatReleaseType,
  formatResolution,
} from "../lib/format";
import CastStrip from "../features/people/CastStrip";
import DirectorLine from "../features/people/DirectorLine";
import { titleKind } from "../features/people/titleKey";
import type { PersonRef } from "../features/people/types";
import { useTitleCredits } from "../features/people/usePeople";
import TrailerButton from "../features/trailers/TrailerButton";
import WatchlistButton from "../features/watchlist/WatchlistButton";
import type { AddWatchlistParams } from "../features/watchlist/types";

/** "2023-11-02" → "2 nov 2023" (es) / "Nov 2, 2023" (en). */
function formatReleaseDate(iso: string, language: AppLanguage): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(language === "es" ? "es-ES" : "en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const TMDB_POSTER_W500 = "https://image.tmdb.org/t/p/w500";
const TMDB_POSTER_W342 = "https://image.tmdb.org/t/p/w342";

interface Props {
  item: MediaItem;
  language: AppLanguage;
  relatedItems?: MediaItem[];
  groupedView?: boolean;
  onClose: () => void;
  onOpenItem?: (item: MediaItem) => void;
  onUpdated?: (id: number, patch: Partial<MediaItem>) => void;
  downloadItem?: DownloadItem;
  downloadMap: Map<string, DownloadItem>;
  downloadedBadgeMap: Record<number, MediaBadge>;
  isDownloaded?: boolean;
  onDownload: (item: MediaItem, options?: DownloadOptions) => Promise<number>;
  isDownloadPending: (file: string) => boolean;
  onRetry?: (id: number) => void;
  watchlistedTmdbIds?: Set<number>;
  onAddToWatchlist?: (params: AddWatchlistParams) => Promise<void>;
  onRemoveFromWatchlist?: (tmdbId: number) => Promise<void>;
  /** Section name shown in the breadcrumb ("Movies", "Documentaries", etc). */
  sectionLabel?: string;
  /** Everything the library has of someone in the cast or the direction. */
  onOpenPerson: (person: PersonRef) => void;
}

/**
 * Full-content-area detail page for a movie / single file entry.
 *
 * Replaces the older 1,103-line `DetailPanel` slide-in. Designed as a
 * "destination view" — sidebar stays visible, library context preserved via a
 * Back button, hero image as the visual anchor, primary actions always above
 * the fold.
 */
export default function DetailPage({
  item,
  language,
  relatedItems = [],
  groupedView = false,
  onClose,
  onOpenItem,
  onUpdated,
  downloadItem,
  downloadMap,
  downloadedBadgeMap,
  isDownloaded = false,
  onDownload,
  isDownloadPending,
  onRetry,
  watchlistedTmdbIds,
  onAddToWatchlist,
  onRemoveFromWatchlist,
  sectionLabel,
  onOpenPerson,
}: Props) {
  const [showFix, setShowFix] = useState(false);
  const [openingUrl, setOpeningUrl] = useState<string | null>(null);
  const isMobile = useIsMobile();
  // The meta row wraps on a phone, and a "·" then starts a line on its own
  // (". 54.39 GB"): there the items are told apart by the gap alone.
  const metaDot = isMobile ? null : <span style={{ opacity: 0.4 }}>·</span>;

  const title = getLocalizedTitle(item, language);
  const overview = useOverview(item, language);
  const { credits, loading: creditsLoading } = useTitleCredits(item);
  const cast = credits?.cast ?? [];
  const posterPath = getLocalizedPosterPath(item, language);
  const ratingOrder = useRatingOrder();
  const primaryRating = resolveRating(item, ratingOrder);
  const rating = primaryRating ? formatRating(primaryRating.value) : null;
  const secondaryRatings = primaryRating
    ? allAvailableRatings(item, ratingOrder).filter(
        (r) => r.source !== primaryRating.source,
      )
    : [];
  const poster = posterPath ? `${TMDB_POSTER_W500}${posterPath}` : null;
  const posterSmall = posterPath ? `${TMDB_POSTER_W342}${posterPath}` : null;

  const relatedVersions = useMemo(
    // The current item is always rendered as its own VersionRow below, so it
    // must be excluded from this list regardless of grouped vs non-grouped —
    // in groupedView, relatedItems includes the current item, which previously
    // caused it to render twice (once with "ACTUAL", once without).
    () => relatedItems.filter((v) => v.id !== item.id),
    [relatedItems, item.id],
  );

  // The open version goes first. On a phone picking one doesn't leave the
  // page, so the rows stay where they are under your finger.
  const versionRows =
    isMobile && relatedItems.some((v) => v.id === item.id) ? relatedItems : [item, ...relatedVersions];

  const genres = useMemo(() => {
    const raw = item.tmdb_genres;
    if (!raw) return [];
    const ids: number[] = typeof raw === "string" ? JSON.parse(raw) : raw;
    return ids
      .map((id) => GENRE_MAP[id])
      .filter((key): key is string => Boolean(key))
      .map((key) => t(language, key as never));
  }, [item.tmdb_genres, language]);

  const watchProviders = useMemo(
    () =>
      parseProviders(item.tmdb_watch_providers).filter((id) =>
        PROVIDER_BY_ID.has(id),
      ),
    [item.tmdb_watch_providers],
  );

  const langs =
    item.languages
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];

  const releaseYear = item.year ?? null;
  const releaseDate = item.tmdb_release_date ?? null;

  const tmdbUrl = item.tmdb_id
    ? `https://www.themoviedb.org/${item.tmdb_type === "tv" ? "tv" : "movie"}/${item.tmdb_id}`
    : null;
  const imdbUrl = item.imdb_id
    ? `https://www.imdb.com/title/${item.imdb_id}/`
    : null;

  const handleOpenUrl = (url: string) => {
    setOpeningUrl(url);
    if (isTauri()) {
      import("@tauri-apps/plugin-opener")
        .then(({ openUrl }) => openUrl(url))
        .catch((e) => console.error("[openUrl] failed", url, e))
        .finally(() => setTimeout(() => setOpeningUrl(null), 1600));
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => setOpeningUrl(null), 1600);
    }
  };

  const account = useFtpAccount(item.account_id);

  // ─── Download button state for the primary CTA ───────────────────────
  const itemCopy = localCopyOf(
    downloadItem,
    { ...downloadedBadgeMap[item.id], downloaded: isDownloaded || undefined },
    isDownloadPending(fileKey(item)),
  );
  const itemIsActive = itemCopy === "active";
  const itemIsDone = itemCopy === "complete";
  const itemIsBroken = itemCopy === "broken";
  const downloadError = downloadItem?.status === "error" && !itemIsBroken;

  const downloadLabel = itemIsDone
    ? t(language, "detail.alreadyDownloaded")
    : itemIsBroken
      ? t(language, "detail.brokenCopy")
      : downloadError
      ? t(language, "downloads.retry" as never) || "Retry"
      : downloadItem?.status === "paused"
      ? t(language, "downloads.resume")
      : downloadItem?.status === "downloading"
        ? t(language, "downloads.downloading")
        : itemIsActive
          ? t(language, "downloads.queued")
          : t(language, "detail.download");

  const downloadButtonDisabled = itemIsActive && !downloadError;

  const handlePrimaryDownload = () => {
    if (downloadError && downloadItem && onRetry) {
      onRetry(downloadItem.id);
      return;
    }
    // A complete copy is downloaded again only after confirming.
    void onDownload(item, itemIsDone ? { replace: true } : undefined);
  };

  // With several versions, and on the phone's fixed button, it says which version it takes.
  const quality = [
    item.resolution && formatResolution(item.resolution),
    item.hdr && hdrLabel(item.hdr),
    item.size_bytes ? formatBytes(item.size_bytes) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const downloadButton = (
    <button
      type="button"
      onClick={handlePrimaryDownload}
      disabled={downloadButtonDisabled}
      title={
        itemIsDone
          ? t(language, "detail.redownloadHint")
          : itemIsBroken
            ? t(language, "detail.brokenCopyHint")
            : undefined
      }
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: "11px 22px",
        borderRadius: 999,
        border: "none",
        background: itemIsDone
          ? "color-mix(in srgb, var(--color-success) 22%, var(--color-surface) 78%)"
          : downloadError || itemIsBroken
            ? "var(--color-warning)"
            : "var(--color-primary)",
        color: itemIsDone
          ? "var(--color-success)"
          : downloadError
            ? "#fff"
            : "#fff",
        fontSize: 14,
        fontWeight: 700,
        cursor: downloadButtonDisabled ? "default" : "pointer",
        opacity: downloadButtonDisabled ? 0.85 : 1,
        boxShadow: itemIsDone
          ? "none"
          : "0 6px 18px color-mix(in srgb, var(--color-primary) 40%, transparent)",
      }}
    >
      {itemIsDone ? (
        <Check size={16} strokeWidth={2.4} aria-hidden="true" />
      ) : itemIsBroken ? (
        <AlertTriangle size={16} strokeWidth={2.4} aria-hidden="true" />
      ) : downloadError ? (
        <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
      ) : (
        <Download size={16} strokeWidth={2.4} aria-hidden="true" />
      )}
      <span>{downloadLabel}</span>
      {(isMobile || relatedVersions.length > 0) && quality && <span style={{ fontWeight: 600, opacity: 0.9 }}>{quality}</span>}
    </button>
  );

  // ─── Library presence indicators ─────────────────────────────────────
  const badges = downloadedBadgeMap[item.id];
  const inPlex = badges?.plexInLibrary === true;
  const inEmby = badges?.embyInLibrary === true;
  const inLibraryFallback =
    badges?.inEmby === true && !inPlex && !inEmby;

  return (
    <div
      style={{
        position: "relative",
        height: "100%",
        width: "100%",
        overflowY: "auto",
        overflowX: "hidden",
        overscrollBehavior: "contain",
        background: "var(--color-bg)",
        animation: "detail-page-in 0.22s cubic-bezier(0.16, 1, 0.3, 1)",
      }}
    >
      {/* Atmospheric blurred poster background — uses a real <img> so we
          can hook into onLoad and fade in instead of popping in once the
          browser finishes fetching the CSS background. */}
      {poster && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 460,
            overflow: "hidden",
            pointerEvents: "none",
          }}
        >
          <img
            src={poster}
            alt=""
            decoding="async"
            loading="eager"
            onLoad={(e) => {
              (e.currentTarget as HTMLImageElement).style.opacity = "0.35";
            }}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: "center top",
              filter: "blur(40px) saturate(140%)",
              transform: "scale(1.15)",
              opacity: 0,
              transition: "opacity 0.45s ease-out",
            }}
          />
        </div>
      )}
      {/* Gradient fade so content remains readable */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: 460,
          background:
            "linear-gradient(180deg, color-mix(in srgb, var(--color-bg) 30%, transparent) 0%, color-mix(in srgb, var(--color-bg) 80%, transparent) 60%, var(--color-bg) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Sticky top action bar — opaque bg, no backdrop-filter. A sticky
          blur over a scrolling page is one of the most expensive things
          you can do on iOS Safari (recomputes blur per paint frame). */}
      <div
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "10px 24px",
          background: "var(--color-bg)",
          borderBottom:
            "1px solid color-mix(in srgb, var(--color-border) 50%, transparent)",
        }}
      >
        <button
          type="button"
          onClick={onClose}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 12px 6px 10px",
            borderRadius: 999,
            border:
              "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
            background:
              "color-mix(in srgb, var(--color-surface) 85%, transparent)",
            color: "var(--color-text)",
            fontSize: 12.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <ArrowLeft size={14} strokeWidth={2.2} aria-hidden="true" />
          <span>{language === "es" ? "Atrás" : "Back"}</span>
        </button>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            color: "var(--color-text-muted)",
            fontSize: 12.5,
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          {sectionLabel && (
            <>
              <span style={{ whiteSpace: "nowrap" }}>{sectionLabel}</span>
              <span style={{ opacity: 0.5 }}>/</span>
            </>
          )}
          <span
            title={title}
            style={{
              color: "var(--color-text)",
              fontWeight: 600,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              minWidth: 0,
            }}
          >
            {title}
          </span>
        </div>

        <div style={{ flex: 1 }} />

        <button
          type="button"
          onClick={() => setShowFix(true)}
          title={t(language, "detail.fixMatch")}
          aria-label={t(language, "detail.fixMatch")}
          style={{
            ...iconChip,
            flexShrink: 0,
            whiteSpace: "nowrap",
            ...(isMobile ? { padding: 0, width: 36, height: 36, justifyContent: "center" } : {}),
          }}
        >
          <Pencil size={isMobile ? 15 : 13} strokeWidth={2.2} aria-hidden="true" />
          {/* Icon-only on mobile so the label doesn't wrap onto two lines
              next to the breadcrumb. */}
          {!isMobile && <span>{t(language, "detail.fixMatch")}</span>}
        </button>
      </div>

      {/* Hero */}
      <div
        style={{
          position: "relative",
          padding: isMobile ? "20px 18px 18px" : "32px 40px 28px",
          display: "grid",
          // Single column on mobile — the side-by-side layout squeezes the
          // title to 2-3 narrow lines and forces meta items into a vertical
          // sliver on phones.
          gridTemplateColumns: isMobile
            ? "1fr"
            : "minmax(180px, 240px) minmax(0, 1fr)",
          gap: isMobile ? 18 : 32,
          alignItems: isMobile ? "stretch" : "flex-end",
          maxWidth: 1200,
          margin: "0 auto",
        }}
      >
        {/* Poster */}
        <div
          style={{
            aspectRatio: "2 / 3",
            borderRadius: 14,
            overflow: "hidden",
            background: "var(--color-surface-2)",
            border:
              "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
            boxShadow: "0 24px 48px color-mix(in srgb, black 50%, transparent)",
            // On mobile keep the poster around 180px wide and centered so it
            // doesn't take the full viewport width when the hero collapses
            // to a single column.
            width: isMobile ? 180 : undefined,
            maxWidth: "100%",
            margin: isMobile ? "0 auto" : undefined,
          }}
        >
          {posterSmall ? (
            <img
              src={posterSmall}
              alt={title}
              loading="eager"
              decoding="async"
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
              }}
            />
          ) : (
            <div
              style={{
                width: "100%",
                height: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--color-text-muted)",
              }}
            >
              <Film size={48} strokeWidth={1.6} aria-hidden="true" />
            </div>
          )}
        </div>

        {/* Hero text + primary actions */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
          <div>
            <h1
              style={{
                margin: 0,
                fontSize: "clamp(28px, 3.6vw, 44px)",
                fontWeight: 800,
                letterSpacing: "-0.02em",
                lineHeight: 1.1,
                color: "var(--color-text)",
              }}
            >
              {title}
            </h1>
            {item.tmdb_title && item.tmdb_title !== title && (
              <div
                style={{
                  marginTop: 4,
                  color: "var(--color-text-muted)",
                  fontSize: 14,
                  fontStyle: "italic",
                }}
              >
                {item.tmdb_title}
              </div>
            )}
          </div>

          {/* Meta row */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: isMobile ? "6px 16px" : 14,
              flexWrap: "wrap",
              color: "var(--color-text-muted)",
              fontSize: 13.5,
            }}
          >
            {releaseYear && (
              <span style={{ fontWeight: 600, color: "var(--color-text)" }}>
                {releaseYear}
              </span>
            )}
            {releaseDate && releaseDate !== `${releaseYear}-01-01` && (
              <>
                {metaDot}
                <span title={releaseDate}>
                  <Clock
                    size={12}
                    strokeWidth={2.2}
                    aria-hidden="true"
                    style={{ marginRight: 4, verticalAlign: "-1px" }}
                  />
                  {formatReleaseDate(releaseDate, language)}
                </span>
              </>
            )}
            {rating && primaryRating && (
              <>
                {metaDot}
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontWeight: 700,
                  }}
                  title={`${ratingLabel[primaryRating.source]} ${rating}`}
                >
                  <RatingSourceLogo
                    source={primaryRating.source}
                    height={14}
                    title={ratingLabel[primaryRating.source]}
                  />
                  {rating}
                </span>
              </>
            )}
            {secondaryRatings.map((r) => (
              <span
                key={r.source}
                title={`${ratingLabel[r.source]} ${formatRating(r.value)}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontWeight: 700,
                }}
              >
                <RatingSourceLogo
                  source={r.source}
                  height={14}
                  title={ratingLabel[r.source]}
                />
                {formatRating(r.value)}
              </span>
            ))}
            {item.resolution && (
              <>
                {metaDot}
                <span>{formatResolution(item.resolution)}</span>
              </>
            )}
            {item.release_type && (
              <>
                {metaDot}
                <span>{formatReleaseType(item.release_type)}</span>
              </>
            )}
            {item.hdr && (
              <>
                {metaDot}
                <span style={{ color: "#a78bfa", fontWeight: 700 }}>
                  {hdrLabel(item.hdr)}
                </span>
              </>
            )}
            {item.audio_codec && isPremiumAudio(item.audio_codec) && (
              <>
                {metaDot}
                <span style={{ color: "#a78bfa", fontWeight: 700 }}>
                  {audioLabel(item.audio_codec)}
                </span>
              </>
            )}
            {item.size_bytes != null && item.size_bytes > 0 && (
              <>
                {metaDot}
                <span>{formatBytes(item.size_bytes)}</span>
              </>
            )}
          </div>

          {/* Genres */}
          {genres.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {genres.map((g) => (
                <span
                  key={g}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    padding: "4px 10px",
                    borderRadius: 999,
                    background:
                      "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                    color: "var(--color-text-muted)",
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                >
                  {g}
                </span>
              ))}
            </div>
          )}

          {/* Streaming platforms */}
          {watchProviders.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: "uppercase" as const,
                  letterSpacing: "0.08em",
                  color: "var(--color-text-muted)",
                }}
              >
                {t(language, "detail.availableOn")}
              </span>
              {watchProviders.map((id) => {
                const provider = PROVIDER_BY_ID.get(id);
                if (!provider) return null;
                return (
                  <span
                    key={`provider-${id}`}
                    title={provider.name}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                      padding: "3px 10px 3px 4px",
                      borderRadius: 999,
                      background:
                        "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
                      border:
                        "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                      color: "var(--color-text)",
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    <PlatformLogo providerId={id} size={18} />
                    <span>{provider.name}</span>
                  </span>
                );
              })}
            </div>
          )}

          <DirectorLine
            directors={credits?.directors ?? []}
            isSeries={titleKind(item) === "tv"}
            language={language}
            onOpenPerson={onOpenPerson}
          />

          {/* Primary action bar */}
          <div
            style={{
              display: "flex",
              gap: 10,
              flexWrap: "wrap",
              alignItems: "center",
              marginTop: 4,
              color: "var(--color-text-muted)",
              fontSize: 13,
            }}
          >
            {/* Hero download CTA renders unless we're in grouped mode AND
                there are actually multiple versions to choose from. With
                only one version the "pick below" hint has nothing to pick,
                so we fall back to the direct download button. Matches the
                TV show detail behavior. */}
            {!isMobile && downloadButton}

            {item.tmdb_id != null && (
              <TrailerButton
                mediaType={item.tmdb_type === "tv" || isTvType(item.media_type) ? "tv" : "movie"}
                tmdbId={item.tmdb_id}
                title={title}
                language={language}
              />
            )}

            {item.tmdb_id != null && watchlistedTmdbIds && onAddToWatchlist && (
              <WatchlistButton
                tmdbId={item.tmdb_id}
                tmdbType={
                  item.tmdb_type === "tv" || isTvType(item.media_type)
                    ? "tv"
                    : "movie"
                }
                title={item.tmdb_title ?? item.title ?? item.filename}
                titleEn={item.tmdb_title ?? undefined}
                poster={item.tmdb_poster ?? undefined}
                year={item.year ?? undefined}
                language={language}
                watchlistedTmdbIds={watchlistedTmdbIds}
                onAdd={onAddToWatchlist}
                onRemove={onRemoveFromWatchlist}
                labeled
              />
            )}

            {/* Library presence chips */}
            {(inPlex || inEmby || inLibraryFallback) && (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 12px",
                  borderRadius: 999,
                  background:
                    "color-mix(in srgb, var(--color-info) 14%, transparent)",
                  border:
                    "1px solid color-mix(in srgb, var(--color-info) 32%, transparent)",
                  color: "var(--color-info)",
                  fontSize: 12,
                  fontWeight: 700,
                }}
                title={
                  inPlex
                    ? "Available in Plex"
                    : inEmby
                      ? "Available in Emby"
                      : "Available in library"
                }
              >
                {inPlex && <PlexIcon size={13} />}
                {inEmby && <EmbyIcon size={13} />}
                {inLibraryFallback && (
                  <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                )}
                <span>{language === "es" ? "En biblioteca" : "In library"}</span>
              </div>
            )}

            {!isMobile && groupedView && relatedVersions.length > 0 && (
              <span style={{ opacity: 0.75 }}>
                {language === "es"
                  ? "Hay más versiones abajo."
                  : "More versions below."}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Content body — single column on mobile (drops the side rail of
          quality specs below the main content so nothing gets squeezed). */}
      <div
        style={{
          // On a phone the fixed download bar below keeps clear of the tabs.
          padding: isMobile
            ? "12px 18px 16px"
            : "12px 40px 60px",
          maxWidth: 1200,
          margin: "0 auto",
          display: "grid",
          gridTemplateColumns: isMobile
            ? "1fr"
            : "minmax(0, 2fr) minmax(280px, 1fr)",
          gap: isMobile ? 22 : 32,
          alignItems: "flex-start",
        }}
      >
        {/* Main column — `minWidth: 0` is critical: grid items default to
            `min-width: auto` which expands to fit the widest *unbreakable*
            child (e.g. a `whiteSpace: nowrap` filename in a version row),
            which would otherwise stretch the column past the viewport on
            mobile and cut the synopsis text mid-word. */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 28,
            minWidth: 0,
          }}
        >
          {overview ? (
            <Section title={t(language, "detail.details")}>
              <p
                style={{
                  margin: 0,
                  fontSize: 15,
                  lineHeight: 1.65,
                  color: "var(--color-text)",
                  maxWidth: "70ch",
                }}
              >
                {overview}
              </p>
            </Section>
          ) : null}

          {(creditsLoading || cast.length > 0) && (
            <Section title={t(language, "people.cast")}>
              <CastStrip
                cast={creditsLoading ? null : cast}
                language={language}
                onOpenPerson={onOpenPerson}
              />
            </Section>
          )}

          {/* Versions (movies with multiple file qualities) */}
          {relatedVersions.length > 0 && (
            <Section
              title={t(language, "detail.availableVersions")}
              subtitle={
                language === "es"
                  ? `${relatedVersions.length + 1} versiones disponibles`
                  : `${relatedVersions.length + 1} versions available`
              }
            >
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                {versionRows.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    language={language}
                    isCurrent={version.id === item.id}
                    downloadMap={downloadMap}
                    downloadedBadgeMap={downloadedBadgeMap}
                    isDownloadPending={isDownloadPending}
                    onDownload={onDownload}
                    onOpenItem={onOpenItem}
                  />
                ))}
              </div>
            </Section>
          )}

          {/* File details */}
          <Section title={t(language, "detail.fileInfo")}>
            <div
              style={{
                display: "grid",
                // Stack label-over-value on mobile so long monospace paths
                // get the full row width instead of a 200-ish px column.
                gridTemplateColumns: isMobile ? "1fr" : "120px minmax(0, 1fr)",
                rowGap: isMobile ? 14 : 10,
                columnGap: 14,
                fontSize: 13,
              }}
            >
              <FileRow label={t(language, "detail.filename")}>
                <span style={{ fontFamily: "monospace", wordBreak: "break-all" }}>
                  {item.filename}
                </span>
              </FileRow>
              <FileRow label={language === "es" ? "Ruta" : "Path"}>
                <span
                  style={{
                    fontFamily: "monospace",
                    wordBreak: "break-all",
                    color: "var(--color-text-muted)",
                  }}
                >
                  {item.ftp_path}
                </span>
              </FileRow>
              {account && (
                <FileRow label={t(language, "accounts.filter")}>
                  <AccountTag accountId={item.account_id} />
                </FileRow>
              )}
              {item.release_group && (
                <FileRow label={language === "es" ? "Grupo" : "Group"}>{item.release_group}</FileRow>
              )}
            </div>
          </Section>
        </div>

        {/* Side column — same minWidth: 0 reasoning as the main column. */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 24,
            minWidth: 0,
          }}
        >
          <Section title={language === "es" ? "Calidad" : "Quality"}>
            <SpecGrid>
              <Spec label={t(language, "detail.resolution")}>
                {formatResolution(item.resolution) || "—"}
              </Spec>
              <Spec label={t(language, "detail.videoCodec")}>
                {videoFormatLabel(item.codec, item.video_encoder, item.bit_depth) || "—"}
              </Spec>
              <Spec label="HDR">{item.hdr ? hdrLabel(item.hdr) : "—"}</Spec>
              <Spec label={t(language, "detail.audio")}>
                {item.audio_codec ? audioLabel(item.audio_codec) : "—"}
              </Spec>
              <Spec label={language === "es" ? "Origen" : "Source"}>{formatReleaseType(item.release_type) || "—"}</Spec>
              <Spec label={t(language, "detail.size")}>
                {item.size_bytes != null && item.size_bytes > 0
                  ? formatBytes(item.size_bytes)
                  : "—"}
              </Spec>
              {langs.length > 0 && (
                <Spec label={language === "es" ? "Idiomas" : "Languages"}>
                  {langs.map((l) => l.toUpperCase()).join(", ")}
                </Spec>
              )}
            </SpecGrid>
          </Section>

          {(tmdbUrl || imdbUrl) && (
            <Section title={t(language, "detail.links")}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {tmdbUrl && (
                  <ExternalLinkButton
                    onClick={() => handleOpenUrl(tmdbUrl)}
                    pending={openingUrl === tmdbUrl}
                    label={t(language, "detail.openTmdb")}
                  />
                )}
                {imdbUrl && (
                  <ExternalLinkButton
                    onClick={() => handleOpenUrl(imdbUrl)}
                    pending={openingUrl === imdbUrl}
                    label={t(language, "detail.openImdb")}
                  />
                )}
              </div>
            </Section>
          )}
        </div>
      </div>

      {isMobile && <div className="detail-download-bar">{downloadButton}</div>}

      {showFix && (
        <FixMatchModal
          itemIds={[item.id]}
          initialQuery={title}
          initialMediaType={
            item.media_type === "documentary" ? "documentary" : "movie"
          }
          language={language}
          onApply={(_, movie) => {
            onUpdated?.(item.id, {
              tmdb_id: movie.id,
              tmdb_title: movie.title,
              tmdb_title_en: movie.title_en,
              tmdb_poster: movie.poster_path,
              tmdb_poster_en: movie.poster_path_en,
              tmdb_rating: movie.vote_average,
              tmdb_overview: movie.overview,
              tmdb_overview_en: movie.overview_en,
            });
          }}
          onClose={() => setShowFix(false)}
        />
      )}
    </div>
  );
}

// ─── Helpers ───────────────────────────────────────────────────────────

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <header
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 10,
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "var(--color-text-muted)",
          }}
        >
          {title}
        </h2>
        {subtitle && (
          <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
            {subtitle}
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

function SpecGrid({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: 12,
      }}
    >
      {children}
    </div>
  );
}

function Spec({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        padding: "10px 12px",
        borderRadius: 10,
        background:
          "color-mix(in srgb, var(--color-surface) 80%, transparent)",
        border:
          "1px solid color-mix(in srgb, var(--color-border) 50%, transparent)",
      }}
    >
      <div
        style={{
          fontSize: 10.5,
          fontWeight: 700,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          color: "var(--color-text-muted)",
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: "var(--color-text)",
          wordBreak: "break-word",
        }}
      >
        {children}
      </div>
    </div>
  );
}

function FileRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <div
        style={{
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: "var(--color-text-muted)",
          paddingTop: 2,
        }}
      >
        {label}
      </div>
      <div style={{ color: "var(--color-text)" }}>{children}</div>
    </>
  );
}

function ExternalLinkButton({
  onClick,
  pending,
  label,
}: {
  onClick: () => void;
  pending: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "7px 12px",
        borderRadius: 999,
        border:
          "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
        background:
          "color-mix(in srgb, var(--color-surface) 85%, transparent)",
        color: "var(--color-text)",
        fontSize: 12,
        fontWeight: 600,
        cursor: "pointer",
        opacity: pending ? 0.6 : 1,
      }}
    >
      <ExternalLink size={12} strokeWidth={2.2} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

function VersionRow({
  version,
  language,
  isCurrent = false,
  downloadMap,
  downloadedBadgeMap,
  isDownloadPending,
  onDownload,
  onOpenItem,
}: {
  version: MediaItem;
  language: AppLanguage;
  isCurrent?: boolean;
  downloadMap: Map<string, DownloadItem>;
  downloadedBadgeMap: Props["downloadedBadgeMap"];
  isDownloadPending: (file: string) => boolean;
  onDownload: (item: MediaItem, options?: DownloadOptions) => Promise<number>;
  onOpenItem?: (item: MediaItem) => void;
}) {
  const copy = localCopyOf(
    downloadMap.get(fileKey(version)),
    downloadedBadgeMap[version.id],
    isDownloadPending(fileKey(version)),
  );
  const isActive = copy === "active";
  const isDone = copy === "complete";
  const isBroken = copy === "broken";

  const qualityPills: string[] = [];
  if (version.resolution) qualityPills.push(version.resolution);
  if (version.hdr) qualityPills.push(hdrLabel(version.hdr));
  if (version.audio_codec) qualityPills.push(audioLabel(version.audio_codec));
  if (version.release_type) qualityPills.push(version.release_type);
  const videoFormat = videoFormatLabel(version.codec, version.video_encoder, version.bit_depth);
  if (videoFormat) qualityPills.push(videoFormat);

  // Every other version opens its own detail page when its row is pressed.
  // This used to need the "Ver detalles del archivo" button, which only
  // showed in the grouped grid, so a page opened from a deep link or the
  // non-grouped grid had no way to switch to another version.
  const openVersion = !isCurrent && onOpenItem ? () => onOpenItem(version) : null;
  // On a phone the buttons sit under the version's details: side by side
  // they left the details a sliver of width, so the pills stacked one per
  // line and the file name and folder shrank to "Las …".
  const stacked = useIsMobile();

  return (
    <div
      data-version-row
      className={openVersion ? "detail-version-row" : undefined}
      role={openVersion ? "button" : undefined}
      tabIndex={openVersion ? 0 : undefined}
      aria-label={
        openVersion
          ? `${t(language, "detail.viewFileDetails")}: ${version.filename}`
          : undefined
      }
      onClick={openVersion ?? undefined}
      onKeyDown={
        openVersion
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openVersion();
              }
            }
          : undefined
      }
      style={{
        display: "flex",
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "stretch" : "center",
        gap: stacked ? 10 : 14,
        padding: "12px 14px",
        borderRadius: 12,
        cursor: openVersion ? "pointer" : undefined,
        border: isCurrent
          ? "1px solid color-mix(in srgb, var(--color-primary) 38%, transparent)"
          : "1px solid color-mix(in srgb, var(--color-border) 55%, transparent)",
        background: isCurrent
          ? "color-mix(in srgb, var(--color-primary) 8%, var(--color-surface))"
          : "color-mix(in srgb, var(--color-surface) 88%, transparent)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <AccountTag accountId={version.account_id} />
          {qualityPills.length > 0 ? (
            qualityPills.map((p) => (
              <span
                key={p}
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: "var(--color-text)",
                  background:
                    "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
                  padding: "2px 8px",
                  borderRadius: 6,
                }}
              >
                {p}
              </span>
            ))
          ) : (
            <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              {language === "es" ? "Sin metadatos" : "No metadata"}
            </span>
          )}
          {isCurrent && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                color: "var(--color-primary)",
              }}
            >
              {language === "es" ? "Actual" : "Current"}
            </span>
          )}
        </div>
        <div
          style={{
            fontSize: 11.5,
            color: "var(--color-text-muted)",
            display: "flex",
            gap: 10,
            // `minWidth: 0` lets the inner span actually truncate. Without
            // it, the flex container expands to fit the filename's natural
            // width and pushes the whole grid column past the viewport.
            minWidth: 0,
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "monospace",
              minWidth: 0,
              flex: "1 1 auto",
            }}
            title={version.filename}
          >
            {version.filename}
          </span>
          {version.size_bytes != null && version.size_bytes > 0 && (
            <span style={{ flexShrink: 0 }}>{formatBytes(version.size_bytes)}</span>
          )}
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11,
            color: "var(--color-text-muted)",
            minWidth: 0,
          }}
          title={folderPath(version.ftp_path)}
        >
          <Folder
            size={12}
            strokeWidth={2.1}
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "monospace",
              minWidth: 0,
            }}
          >
            {folderPath(version.ftp_path)}
          </span>
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
        {openVersion && (
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              openVersion();
            }}
            style={{ ...chipBtnGhost, ...(stacked ? stackedBtn : null) }}
          >
            <Folder size={12} strokeWidth={2.2} aria-hidden="true" />
            {t(language, "detail.viewFileDetails")}
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void onDownload(version, isDone ? { replace: true } : undefined);
          }}
          disabled={isActive}
          title={
            isDone
              ? t(language, "detail.redownloadHint")
              : isBroken
                ? t(language, "detail.brokenCopyHint")
                : undefined
          }
          style={{
            ...chipBtnGhost,
            ...(stacked ? stackedBtn : null),
            background: isDone
              ? "color-mix(in srgb, var(--color-success) 18%, transparent)"
              : isActive || isBroken
                ? "color-mix(in srgb, var(--color-warning) 22%, transparent)"
                : "color-mix(in srgb, var(--color-primary) 18%, transparent)",
            color: isDone
              ? "var(--color-success)"
              : isActive || isBroken
                ? "var(--color-warning)"
                : "var(--color-primary)",
            border: "none",
            cursor: isActive ? "default" : "pointer",
          }}
        >
          {isDone ? (
            <Check size={12} strokeWidth={2.4} aria-hidden="true" />
          ) : isBroken ? (
            <AlertTriangle size={12} strokeWidth={2.4} aria-hidden="true" />
          ) : (
            <Download size={12} strokeWidth={2.2} aria-hidden="true" />
          )}
          {isDone
            ? t(language, "detail.alreadyDownloaded")
            : isActive
              ? t(language, "downloads.queued")
              : isBroken
                ? t(language, "detail.brokenCopy")
                : t(language, "detail.download")}
        </button>
      </div>
    </div>
  );
}

const iconChip: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "6px 12px",
  borderRadius: 999,
  border:
    "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
  background: "color-mix(in srgb, var(--color-surface) 85%, transparent)",
  color: "var(--color-text-muted)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

/** Version-row buttons on a phone: share the row and centre their label. */
const stackedBtn: React.CSSProperties = {
  flex: "1 1 0",
  justifyContent: "center",
  padding: "9px 12px",
};

const chipBtnGhost: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  whiteSpace: "nowrap",
  padding: "7px 12px",
  borderRadius: 999,
  border:
    "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
  background: "color-mix(in srgb, var(--color-surface) 90%, transparent)",
  color: "var(--color-text)",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
};
