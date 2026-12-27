import { AccountDots } from "../features/accounts/AccountTag";
import { hdrLabel, isPremiumHdr, parseHdr, uhdBadge } from "../utils/techTags";
import { useMark4kPosters } from "../lib/posterBadges";
import { memo, useState } from "react";
import { Check, Clapperboard, Download, Tv2 } from "lucide-react";
import { MediaItem } from "../hooks/useIndexing";
import { isShowItem, isTvType } from "../utils/mediaKind";
import type { DownloadItem } from "../hooks/useDownloads";
import DownloadRing from "./DownloadRing";
import { PlexIcon, EmbyIcon } from "./ServerIcons";
import {
  AppLanguage,
  getLocalizedPosterPath,
  getLocalizedTitle,
} from "../utils/mediaLanguage";
import { formatBytes, formatQuality } from "../lib/format";
import {
  formatRating,
  ratingLabel,
  resolveRating,
  useRatingOrder,
} from "../lib/ratingSource";
import RatingSourceLogo from "./RatingSourceLogo";
import WatchlistButton from "../features/watchlist/WatchlistButton";
import type { AddWatchlistParams } from "../features/watchlist/types";
import type { PosterInfo } from "../utils/userPrefs";

interface Props {
  item: MediaItem;
  language: AppLanguage;
  badges?: {
    downloaded?: boolean;
    inEmby?: boolean;
    plexInLibrary?: boolean;
    embyInLibrary?: boolean;
  };
  downloadItem?: DownloadItem;
  /** FTP accounts to mark on the poster. */
  accountIds?: number[];
  hideEpisodeBadge?: boolean;
  showFileSize?: boolean;
  onDownload: (item: MediaItem) => void;
  onSelect?: (item: MediaItem) => void;
  watchlistedTmdbIds?: Set<number>;
  onAddToWatchlist?: (params: AddWatchlistParams) => Promise<void>;
  onRemoveFromWatchlist?: (tmdbId: number) => Promise<void>;
  /**
   * When true, suppress the hover "Download" overlay. The card represents a
   * grouped title (multiple file versions); downloading from the poster is
   * ambiguous — versions are selected in the detail page instead.
   */
  disableQuickAction?: boolean;
  /**
   * True while the grid is in multi-select mode. Hides the hover download
   * button (a click must toggle the selection, never queue a download) and
   * shifts the S/E badge right so the selection checkbox doesn't cover it.
   */
  selectionMode?: boolean;
  /** Small posters (three or more per row on a phone): smaller badges. */
  compact?: boolean;
  /** Four per row on a phone: only the shortest form of each fact. */
  tiny?: boolean;
  /** Big posters: a sharper picture. */
  large?: boolean;
  /** What goes under the poster. */
  info: PosterInfo;
}

const RELEASE_TYPE_COLORS: Record<string, string> = {
  BDREMUX: "#065f46",
  BluRay: "#064e3b",
  "WEB-DL": "#1e3a5f",
  WEBRip: "#1e3a5f",
  HDTV: "#3b1f6e",
  BDRip: "#3b3b00",
  DVDRip: "#4b1515",
  CAM: "#7f1d1d",
};

type BadgeTone = "neutral" | "success" | "info" | "violet" | "release" | "uhd";

function badgeSurface(
  tone: BadgeTone,
  releaseColor?: string,
  options?: { compact?: boolean; shadow?: boolean; iconOnly?: boolean },
): React.CSSProperties {
  const background = {
    neutral: "color-mix(in srgb, black 78%, transparent)",
    success: "color-mix(in srgb, var(--color-success) 72%, black 12%)",
    info: "color-mix(in srgb, var(--color-info) 72%, black 12%)",
    violet: "color-mix(in srgb, #7c3aed 74%, black 10%)",
    release: releaseColor ?? "color-mix(in srgb, #1e293b 80%, black 10%)",
    // Gold "4K" badge: the one light badge on the poster, so 4K titles stand
    // out in a grid at a glance.
    uhd: "linear-gradient(135deg, #f7d774 0%, #e3b23c 55%, #c9950c 100%)",
  }[tone];
  const isUhd = tone === "uhd";

  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: options?.compact ? 18 : 22,
    minWidth: options?.iconOnly ? (options?.compact ? 18 : 22) : undefined,
    padding: options?.iconOnly
      ? 0
      : options?.compact
        ? "0.12rem 0.38rem"
        : "0.16rem 0.48rem",
    borderRadius: 999,
    border: isUhd
      ? "1px solid rgba(255, 236, 170, 0.65)"
      : "1px solid color-mix(in srgb, white 16%, transparent)",
    background,
    color: isUhd ? "#1a1300" : "#fff",
    boxShadow:
      options?.shadow === false
        ? "none"
        : isUhd
          ? "0 2px 8px color-mix(in srgb, black 45%, transparent), inset 0 1px 0 rgba(255, 255, 255, 0.45)"
          : "0 2px 8px color-mix(in srgb, black 40%, transparent)",
    fontSize: options?.compact ? "0.56rem" : "0.62rem",
    fontWeight: isUhd ? 900 : 800,
    lineHeight: 1,
    letterSpacing: "0.07em",
    // No forced uppercase: quality labels keep their canonical spelling
    // ("WEB-DL · 1080p", "WEBRip"), same as filters and detail pages.
    textTransform: "none",
    whiteSpace: "nowrap",
  };
}

function OverlayBadge({
  children,
  tone = "neutral",
  releaseColor,
  iconOnly = false,
  compact,
  style,
  title,
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  releaseColor?: string;
  iconOnly?: boolean;
  compact?: boolean;
  style?: React.CSSProperties;
  title?: string;
}) {
  return (
    <span
      title={title}
      style={{
        ...badgeSurface(tone, releaseColor, { iconOnly, compact }),
        maxWidth: "100%",
        ...style,
      }}
    >
      {/* An ellipsis needs a block: in the flex box itself, a long label was
          cut on both sides. */}
      {typeof children !== "string" ? children : (
        <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", lineHeight: 1.3 }}>{children}</span>
      )}
    </span>
  );
}

function MediaCard({
  item,
  language,
  badges,
  downloadItem,
  accountIds,
  hideEpisodeBadge = false,
  selectionMode = false,
  compact = false,
  tiny = false,
  large = false,
  info,
  showFileSize = false,
  onDownload,
  onSelect,
  watchlistedTmdbIds,
  onAddToWatchlist,
  onRemoveFromWatchlist,
  disableQuickAction = false,
}: Props) {
  const [imgLoaded, setImgLoaded] = useState(false);
  const ratingOrder = useRatingOrder();
  const isTV = isShowItem(item);
  const posterPath = getLocalizedPosterPath(item, language);
  const episodeCode =
    item.season != null
      ? `${language === "es" ? "T" : "S"}${String(item.season).padStart(2, "0")}${item.episode != null ? `E${String(item.episode).padStart(2, "0")}` : ""}${item.episode_end != null && item.episode_end !== item.episode ? `-E${String(item.episode_end).padStart(2, "0")}` : ""}`
      : "";
  const poster = posterPath
    ? `https://image.tmdb.org/t/p/${large ? "w342" : "w185"}${posterPath}`
    : null;
  const title = getLocalizedTitle(item, language);
  const year = item.year;
  const hasMetadata = !!item.tmdb_id;
  const inPlex = badges?.plexInLibrary === true;
  const inEmby = badges?.embyInLibrary === true;
  const hasCombinedLibraryFlag = badges?.inEmby === true;
  const mark4k = useMark4kPosters();
  // Gold "4K | DV" badge top-left. When it shows, the bottom quality chip
  // drops its "· 4K" and the violet DV/HDR10+ badge, which it already says.
  const uhd = mark4k ? uhdBadge(item.resolution, item.hdr) : null;
  const showEpisodeBadge = !hideEpisodeBadge && item.season != null;
  const qualityText = formatQuality(
    tiny && item.resolution ? null : item.release_type,
    uhd ? null : item.resolution,
  );
  const showPremiumHdr = !uhd && !!item.hdr && isPremiumHdr(item.hdr);
  const showLibraryFallback = hasCombinedLibraryFlag && !inPlex && !inEmby;

  const langs =
    item.languages
      ?.split(",")
      .map((l) => l.trim())
      .filter(Boolean) ?? [];

  return (
    <div
      className="media-card"
      title={info.title ? undefined : title}
      onClick={() => onSelect?.(item)}
      style={{
        cursor: "pointer",
        display: "flex",
        flexDirection: "column",
        gap: "0.4rem",
        opacity: hasMetadata ? 1 : 0.7,
      }}
    >
      {/* Poster */}
      <div
        className="media-card-poster"
        style={{
          position: "relative",
          aspectRatio: "2 / 3",
          borderRadius: "var(--radius-lg)",
          overflow: "hidden",
          background: "var(--color-surface-2)",
          border:
            "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
          transition: "border-color 0.18s ease, box-shadow 0.18s ease",
        }}
      >
        {/* Shimmer while loading */}
        {!imgLoaded && (
          <div
            className="poster-shimmer"
            style={{ position: "absolute", inset: 0 }}
          />
        )}

        {poster ? (
          <img
            className={`media-card-img ${imgLoaded ? "loaded" : ""}`}
            src={poster}
            alt={title}
            decoding="async"
            loading="lazy"
            onLoad={() => setImgLoaded(true)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              opacity: imgLoaded ? 1 : 0,
              transition: "opacity 0.3s ease, transform 0.2s ease",
              display: "block",
            }}
          />
        ) : (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: 10,
              fontSize: "0.75rem",
              textAlign: "center",
              overflowWrap: "anywhere",
              color: "var(--color-text-muted)",
            }}
          >
            {isTV ? (
              <Tv2
                size={36}
                strokeWidth={1.9}
                aria-hidden="true"
                style={{ display: "block" }}
              />
            ) : (
              <Clapperboard
                size={36}
                strokeWidth={1.9}
                aria-hidden="true"
                style={{ display: "block" }}
              />
            )}
            {!info.title && title}
          </div>
        )}

        {/* Bottom gradient for badges */}
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: "50%",
            background:
              "linear-gradient(to top, color-mix(in srgb, black 72%, transparent), transparent)",
            pointerEvents: "none",
          }}
        />

        {/* Top-left: S/E badge ("T01E05" in Spanish, same as the show page)
            and the gold 4K badge right after it. */}
        {(showEpisodeBadge || uhd) && (
          <div
            style={{
              position: "absolute",
              top: selectionMode ? "0.55rem" : "0.4rem",
              left: selectionMode ? "calc(0.4rem + 36px)" : "0.4rem",
              zIndex: 4,
              display: "flex",
              // On small posters both don't fit side by side.
              flexDirection: compact ? "column" : "row",
              alignItems: compact ? "flex-start" : "center",
              gap: 4,
              maxWidth: compact ? undefined : selectionMode
                ? "calc(100% - 3.4rem - 36px)"
                : "calc(100% - 3.4rem)",
            }}
          >
            {showEpisodeBadge && (
              <OverlayBadge compact={compact} title={episodeCode} style={{ minWidth: 0 }}>
                {episodeCode}
              </OverlayBadge>
            )}
            {uhd && (
              <OverlayBadge compact={compact}
                tone="uhd"
                title={uhd.aria}
                style={{ flexShrink: 0, overflow: "visible" }}
              >
                <span role="img" aria-label={uhd.aria} style={{ display: "inline-flex", alignItems: "center" }}>
                  {uhd.label}
                  {uhd.extra && (
                    <span
                      aria-hidden="true"
                      style={{
                        marginLeft: 5,
                        paddingLeft: 5,
                        borderLeft: "1px solid rgba(26, 19, 0, 0.35)",
                        fontWeight: 800,
                      }}
                    >
                      {uhd.extra}
                    </span>
                  )}
                </span>
              </OverlayBadge>
            )}
          </div>
        )}

        {(badges?.downloaded || inPlex || inEmby || showLibraryFallback) && (
          <div
            style={{
              position: "absolute",
              top: "0.4rem",
              right: "0.4rem",
              display: "flex",
              flexDirection: "column",
              gap: 4,
              alignItems: "flex-end",
              zIndex: 4,
              maxWidth: "calc(40% - 0.4rem)",
            }}
          >
            {badges.downloaded && (
              <OverlayBadge compact={compact} tone="success" iconOnly>
                <Check
                  size={12}
                  strokeWidth={2.8}
                  aria-hidden="true"
                  style={{ display: "block" }}
                />
              </OverlayBadge>
            )}
            {inPlex && (
              <OverlayBadge compact={compact}
                tone="info"
                title={language === "es" ? "En Plex" : "In Plex"}
                iconOnly
                style={{ background: "#282a2d", borderColor: "#282a2d" }}
              >
                <PlexIcon size={13} />
              </OverlayBadge>
            )}
            {inEmby && (
              <OverlayBadge compact={compact} tone="neutral" title={language === "es" ? "En Emby" : "In Emby"} iconOnly>
                <EmbyIcon size={13} />
              </OverlayBadge>
            )}
            {showLibraryFallback && (
              <OverlayBadge compact={compact} tone="info" title={language === "es" ? "En la biblioteca" : "In Library"} iconOnly>
                <Check
                  size={11}
                  strokeWidth={2.8}
                  aria-hidden="true"
                  style={{ display: "block" }}
                />
              </OverlayBadge>
            )}
          </div>
        )}

        {/* Watchlist button — top-right when no other badges */}
        {item.tmdb_id != null &&
          watchlistedTmdbIds !== undefined &&
          onAddToWatchlist !== undefined && (
            <div
              style={{
                position: "absolute",
                top: "0.4rem",
                right: "0.4rem",
                zIndex: 5,
              }}
            >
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
              />
            </div>
          )}

        {/* Bottom row: quality chip on the left ("WEB-DL · 1080p", halves
            badge count on most cards; language drops into the info row) and
            the premium HDR badge on the right. They share one flex row so a
            long chip ellipsises instead of sliding under "HDR10+".
            Only HDR10+ and Dolby Vision get a badge — plain HDR/HDR10 is the
            default for modern releases. DV releases almost always carry an
            HDR10 layer too ("DV+HDR10"); those used to get no badge at all
            because only the bare "DV" value matched. */}
        {(qualityText || showPremiumHdr) && (
          <div
            style={{
              position: "absolute",
              bottom: "0.4rem",
              left: "0.4rem",
              right: "0.4rem",
              zIndex: 4,
              display: "flex",
              // On narrow cards (two columns on a phone) the quality badge
              // and the DV/HDR10+ badge don't fit side by side: the HDR one
              // moves up a line instead of cutting "WEB-DL · 1080p" off.
              flexWrap: "wrap-reverse",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 4,
            }}
          >
            <div style={{ minWidth: 0, maxWidth: "100%", display: "flex" }}>
              {qualityText && (
                <OverlayBadge compact={compact}
                  tone={item.release_type ? "release" : "neutral"}
                  releaseColor={
                    item.release_type
                      ? RELEASE_TYPE_COLORS[item.release_type] || "#1e293b"
                      : undefined
                  }
                  title={qualityText}
                >
                  {/* Three posters per row leave no room for the full name. */}
                  {compact ? qualityText.replace("WEB-DL Micro", "Micro") : qualityText}
                </OverlayBadge>
              )}
            </div>
            {showPremiumHdr && item.hdr && (
              <div style={{ flexShrink: 0, display: "flex", marginLeft: "auto" }}>
                <OverlayBadge compact={compact} tone="violet" title={hdrLabel(item.hdr)}>
                  {parseHdr(item.hdr).dv ? "DV" : "HDR10+"}
                </OverlayBadge>
              </div>
            )}
          </div>
        )}

        {/* Hover quick-action: download button. Suppressed in grouped views
            (movies grouped, TV grouped) where the poster represents multiple
            file versions and a single-click download is ambiguous. */}
        {!disableQuickAction &&
          !selectionMode &&
          onDownload &&
          !badges?.downloaded &&
          (!downloadItem ||
            downloadItem.status === "error" ||
            downloadItem.status === "paused" ||
            downloadItem.status === "cancelled") && (
            <button
              type="button"
              className="media-card-quick-action"
              aria-label={language === "es" ? "Descargar" : "Download"}
              title={language === "es" ? "Descargar" : "Download"}
              onClick={(e) => {
                e.stopPropagation();
                onDownload(item);
              }}
            >
              <Download size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
          )}

        {accountIds && <AccountDots accountIds={accountIds} />}

        {/* Download ring overlay */}
        <DownloadRing downloadItem={downloadItem} />
      </div>

      {/* Card info */}
      {(info.title || info.year || info.rating || info.extra) && <div
        style={{
          padding: "0 0.1rem",
          display: "flex",
          flexDirection: "column",
          gap: "0.15rem",
        }}
      >
        {info.title && <div
          style={{
            fontSize: "0.78rem",
            fontWeight: 600,
            color: "var(--color-text)",
            lineHeight: 1.3,
            overflow: "hidden",
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
          }}
          title={title}
        >
          {title}
        </div>}
        {/* Meta row — fixed-height single line that truncates with an
            ellipsis instead of wrapping awkwardly mid-value. Show the most
            important facts first (year, rating, size), then language. Each
            value is nowrap so individual chunks like "17.88 GB" never break
            across lines. Hover title gives the full content. */}
        {(() => {
          const resolved = info.rating ? resolveRating(item, ratingOrder) : null;
          const ratingChip =
            resolved && resolved.value > 0
              ? {
                  text: `${ratingLabel[resolved.source]} ${formatRating(resolved.value)}`,
                  node: (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        verticalAlign: "-1px",
                      }}
                    >
                      {!tiny && (
                        <RatingSourceLogo
                          source={resolved.source}
                          height={12}
                          title={ratingLabel[resolved.source]}
                        />
                      )}
                      <span style={{ fontWeight: 600 }}>
                        {formatRating(resolved.value)}
                      </span>
                    </span>
                  ),
                }
              : null;

          const parts: Array<{ text: string; node: React.ReactNode }> = [];
          if (info.year && year) parts.push({ text: String(year), node: String(year) });
          if (ratingChip) parts.push(ratingChip);
          // Three posters per row only have room for the year and the rating.
          if (info.extra && !compact && showFileSize && item.size_bytes != null && item.size_bytes > 0) {
            const text = formatBytes(item.size_bytes);
            parts.push({ text, node: text });
          }
          if (info.extra && !compact && langs.length > 0) {
            const text = langs.map((l) => l.toUpperCase()).join("/");
            parts.push({ text, node: text });
          }
          if (parts.length === 0) return null;
          return (
            <div
              title={parts.map((p) => p.text).join(" · ")}
              style={{
                fontSize: "0.7rem",
                color: "var(--color-text-muted)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                lineHeight: 1.4,
                minHeight: "1em",
              }}
            >
              {parts.map((p, i) => (
                <span key={i}>
                  {i > 0 && (
                    <span style={{ opacity: 0.4, margin: "0 0.35rem" }}>·</span>
                  )}
                  {p.node}
                </span>
              ))}
            </div>
          );
        })()}
      </div>}
    </div>
  );
}

export default memo(MediaCard);
