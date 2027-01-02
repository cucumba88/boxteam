import { Fragment, memo, useState } from "react";
import { Bookmark, Check, Download, Film, Inbox, Star } from "lucide-react";
import type { DiscoverItem, DiscoverKind, DiscoverProvider, DiscoverStatus } from "./types";
import { DISCOVER_PLATFORMS, TMDB_POSTER } from "./types";
import { cardDate, episodeLabel } from "./discoverState";
import { genreNames } from "./recommendations";
import { countryCodes, countryName } from "../../utils/countries";
import PlatformBadge, { visibleProviders } from "./PlatformBadge";

/** What the round button on a poster does. */
export type QuickAction = "library" | "request" | "follow" | "following";

/** The poster's one-tap action: open what's already there, ask for it, or
 *  follow it (upcoming titles, or when no request server is linked). */
export function quickActionOf(status: DiscoverStatus, kind: DiscoverKind, canRequest: boolean): QuickAction {
  if (status.inLibrary || kind === "library") return "library";
  if (status.following) return "following";
  if (kind !== "upcoming" && canRequest && !status.requested) return "request";
  return "follow";
}

interface DiscoverCardProps {
  item: DiscoverItem;
  status: DiscoverStatus;
  kind: DiscoverKind;
  today: string;
  width: number;
  es: boolean;
  canRequest: boolean;
  providers: Map<number, DiscoverProvider>;
  onOpen: (item: DiscoverItem) => void;
  onQuickAction: (item: DiscoverItem, action: QuickAction) => void;
}

/** One poster of a Descubrir row: its platforms, episode, when it comes
 *  out, what the user already has of it and a one-tap action. */
function DiscoverCard({ item, status, kind, today, width, es, canRequest, providers, onOpen, onQuickAction }: DiscoverCardProps) {
  const [hovered, setHovered] = useState(false);
  const [broken, setBroken] = useState(false);
  // Everything in these rows is on the FTP: say what it is instead.
  const onFtp = kind === "library";
  const when = onFtp ? genreNames(item.genres, es ? "es" : "en").join(", ") : cardDate(item, kind, today, es);
  const episode = episodeLabel(item, es);
  const platforms = visibleProviders(item, providers, DISCOVER_PLATFORMS).slice(0, 3);
  const codes = countryCodes(platforms.map((id) => item.countries?.[id] ?? { countries: [] }));
  const poster = item.poster_path && !broken ? `${TMDB_POSTER}${item.poster_path}` : null;
  const action = quickActionOf(status, kind, canRequest);

  const state = onFtp
    ? null
    : status.inLibrary
    ? { label: es ? "En biblioteca" : "In library", color: "var(--color-success)" }
    : status.requested
      ? { label: es ? "Pedida" : "Requested", color: "var(--color-primary)" }
      : status.uploaded
        ? { label: es ? "Subida" : "Uploaded", color: "var(--color-teal)" }
        : status.following
          ? { label: es ? "Siguiendo" : "Following", color: "var(--color-warning)" }
          : null;

  // A narrow card has room for one of the two; the tick on the poster
  // already says it is in the library.
  const narrow = width < 140;
  const showWhen = !!when && (!narrow || !state || status.inLibrary);
  const showState = !!state && (!narrow || !showWhen);

  const actionMeta = {
    library: onFtp
      ? { icon: Download, label: es ? `Descargar ${item.title}` : `Download ${item.title}`, bg: "var(--color-primary)", fill: false }
      : { icon: Check, label: es ? "Ver en la biblioteca" : "Open in library", bg: "var(--color-success)", fill: false },
    request: { icon: Inbox, label: es ? `Pedir ${item.title}` : `Request ${item.title}`, bg: "var(--color-primary)", fill: false },
    follow: { icon: Bookmark, label: es ? `Seguir ${item.title}` : `Follow ${item.title}`, bg: "var(--color-primary)", fill: false },
    following: { icon: Bookmark, label: es ? `Siguiendo ${item.title}` : `Following ${item.title}`, bg: "rgba(0,0,0,0.65)", fill: true },
  }[action];

  const label = [item.title, episode, when, state?.label].filter(Boolean).join(", ");

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ width, flex: "0 0 auto", position: "relative", scrollSnapAlign: "start", color: "var(--color-text)" }}
    >
      <button
        type="button"
        onClick={() => onOpen(item)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        aria-label={label}
        data-discover-card={`${item.media_type}:${item.id}`}
        style={{
          display: "block",
          width: "100%",
          padding: 0,
          background: "transparent",
          border: "none",
          cursor: "pointer",
          textAlign: "left",
          color: "inherit",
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

          {platforms.length > 0 && (
            <span
              data-card-platforms={platforms.join(",")}
              style={{ position: "absolute", top: 6, left: 6, display: "flex", gap: 3 }}
            >
              {platforms.map((id, i) => (
                <Fragment key={id}>
                  <PlatformBadge providerId={id} providers={providers} size={narrow ? 20 : 24} />
                  {codes[i] && (
                    <span
                      data-card-country={codes[i]}
                      title={countryName(codes[i], es)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        height: narrow ? 20 : 24,
                        padding: "0 5px",
                        borderRadius: 6,
                        background: "rgba(0,0,0,0.72)",
                        color: "#fff",
                        fontSize: narrow ? 10 : 11,
                        fontWeight: 700,
                      }}
                    >
                      {codes[i]}
                    </span>
                  )}
                </Fragment>
              ))}
            </span>
          )}

          {episode && (
            <span
              data-card-episode
              style={{
                position: "absolute",
                bottom: 6,
                left: 6,
                maxWidth: "calc(100% - 12px)",
                padding: "2px 7px",
                borderRadius: "var(--radius-full)",
                background: item.new_series ? "var(--color-warning)" : "rgba(0,0,0,0.72)",
                color: item.new_series ? "#1a1a1a" : "#fff",
                fontSize: 10.5,
                fontWeight: 700,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {episode}
            </span>
          )}

          {item.vote_average != null && (kind === "top_rated" || onFtp) && (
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
        {(showWhen || showState) && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 6,
              fontSize: 11.5,
              marginTop: 2,
              whiteSpace: "nowrap",
            }}
          >
            <span style={{ color: "var(--color-text-muted)", overflow: "hidden", textOverflow: "ellipsis" }}>
              {showWhen && when}
            </span>
            {showState && (
              <span data-card-state style={{ color: state.color, fontWeight: 650, flexShrink: 0 }}>
                {state.label}
              </span>
            )}
          </div>
        )}
      </button>

      <button
        type="button"
        data-quick-action={action}
        aria-label={actionMeta.label}
        title={actionMeta.label}
        onClick={() => onQuickAction(item, action)}
        style={{
          position: "absolute",
          top: 6,
          right: 6,
          width: narrow ? 28 : 32,
          height: narrow ? 28 : 32,
          borderRadius: "var(--radius-full)",
          border: "none",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: actionMeta.bg,
          color: action === "following" ? "var(--color-warning)" : "#fff",
          cursor: "pointer",
          boxShadow: "0 2px 8px rgba(0,0,0,0.4)",
          transform: hovered ? "translateY(-3px)" : "none",
          transition: "transform 0.15s ease",
        }}
      >
        <actionMeta.icon size={narrow ? 14 : 16} strokeWidth={2.6} fill={actionMeta.fill ? "currentColor" : "none"} />
      </button>
    </div>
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
