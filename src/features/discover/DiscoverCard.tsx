import { memo, useState } from "react";
import { Bookmark, Check, Film, Inbox, Star } from "lucide-react";
import type { DiscoverItem, DiscoverStatus } from "./types";
import { TMDB_POSTER } from "./types";
import { shortDate, yearOf } from "./discoverState";

interface DiscoverCardProps {
  item: DiscoverItem;
  status: DiscoverStatus;
  width: number;
  es: boolean;
  /** Show the full release date instead of the year (upcoming rows). */
  showDate?: boolean;
  onOpen: (item: DiscoverItem) => void;
}

/** One poster of a Descubrir row, with what the user already has of it. */
function DiscoverCard({ item, status, width, es, showDate = false, onOpen }: DiscoverCardProps) {
  const [hovered, setHovered] = useState(false);
  const [broken, setBroken] = useState(false);
  const year = yearOf(item.release_date);
  const meta = showDate ? shortDate(item.release_date) : year ? String(year) : null;
  const poster = item.poster_path && !broken ? `${TMDB_POSTER}${item.poster_path}` : null;

  const badge = status.inLibrary
    ? { icon: Check, label: es ? "En tu biblioteca" : "In your library", bg: "var(--color-success)" }
    : status.requested
      ? { icon: Inbox, label: es ? "Pedida" : "Requested", bg: "var(--color-primary)" }
      : status.uploaded
        ? { icon: Check, label: es ? "Subida" : "Uploaded", bg: "var(--color-teal)" }
        : null;

  const label = [item.title, meta, badge?.label, status.following ? (es ? "en seguimiento" : "following") : null]
    .filter(Boolean)
    .join(", ");

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      aria-label={label}
      data-discover-card={`${item.media_type}:${item.id}`}
      style={{
        width,
        flex: "0 0 auto",
        padding: 0,
        background: "transparent",
        border: "none",
        cursor: "pointer",
        textAlign: "left",
        scrollSnapAlign: "start",
        color: "var(--color-text)",
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: "2 / 3",
          borderRadius: "var(--radius-lg)",
          overflow: "hidden",
          background: "var(--color-surface-2)",
          border: `1px solid ${hovered ? "var(--color-primary)" : "var(--color-border)"}`,
          transform: hovered ? "translateY(-3px)" : "none",
          boxShadow: hovered ? "0 10px 24px rgba(0,0,0,0.35)" : "none",
          transition: "transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease",
        }}
      >
        {poster ? (
          <img
            src={poster}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setBroken(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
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
              color: "var(--color-text-muted)",
              fontSize: 12,
              textAlign: "center",
            }}
          >
            <Film size={22} aria-hidden="true" />
            <span style={{ overflowWrap: "anywhere" }}>{item.title}</span>
          </div>
        )}

        {badge && (
          <span
            aria-hidden="true"
            title={badge.label}
            style={{
              position: "absolute",
              top: 6,
              left: 6,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              maxWidth: "calc(100% - 12px)",
              padding: "3px 7px",
              borderRadius: "var(--radius-full)",
              background: badge.bg,
              color: "#fff",
              fontSize: 10.5,
              fontWeight: 700,
              boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            <badge.icon size={11} strokeWidth={3} />
            {badge.label}
          </span>
        )}

        {status.following && (
          <span
            aria-hidden="true"
            title={es ? "En seguimiento" : "Following"}
            style={{
              position: "absolute",
              top: 6,
              right: 6,
              width: 24,
              height: 24,
              borderRadius: "var(--radius-full)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              background: "rgba(0,0,0,0.6)",
              color: "var(--color-warning)",
            }}
          >
            <Bookmark size={13} strokeWidth={2.6} fill="currentColor" />
          </span>
        )}

        {item.vote_average != null && (
          <span
            aria-hidden="true"
            style={{
              position: "absolute",
              bottom: 6,
              right: 6,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "2px 6px",
              borderRadius: "var(--radius-full)",
              background: "rgba(0,0,0,0.65)",
              color: "#fff",
              fontSize: 10.5,
              fontWeight: 700,
            }}
          >
            <Star size={10} fill="var(--color-warning)" color="var(--color-warning)" />
            {item.vote_average.toFixed(1)}
          </span>
        )}
      </div>
      <div
        style={{
          marginTop: 7,
          fontSize: 13,
          fontWeight: 600,
          lineHeight: 1.3,
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          overflowWrap: "anywhere",
        }}
      >
        {item.title}
      </div>
      {meta && <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 2 }}>{meta}</div>}
    </button>
  );
}

export default memo(DiscoverCard);

/** Same footprint as a card, while its row loads. */
export function DiscoverCardSkeleton({ width }: { width: number }) {
  return (
    <div aria-hidden="true" style={{ width, flex: "0 0 auto" }}>
      <div className="skeleton" style={{ width: "100%", aspectRatio: "2 / 3", borderRadius: "var(--radius-lg)" }} />
      <div className="skeleton" style={{ height: 12, width: "80%", marginTop: 9 }} />
      <div className="skeleton" style={{ height: 10, width: "35%", marginTop: 6 }} />
    </div>
  );
}
