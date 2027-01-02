import { useState } from "react";
import { Bookmark, Check, Inbox, Info, Star } from "lucide-react";
import Button from "../../components/ui/Button";
import { quickActionOf, type QuickAction } from "./DiscoverCard";
import { releaseChip, yearOf } from "./discoverState";
import { countriesShort } from "../../utils/countries";
import { PROVIDER_BY_ID } from "../../utils/providers";
import PlatformBadge, { visibleProviders } from "./PlatformBadge";
import {
  DISCOVER_PLATFORMS,
  TMDB_BACKDROP,
  TMDB_BACKDROP_PHONE,
  type DiscoverItem,
  type DiscoverProvider,
  type DiscoverStatus,
} from "./types";

interface DiscoverHeroProps {
  item: DiscoverItem | null;
  status: DiscoverStatus | null;
  loading: boolean;
  today: string;
  es: boolean;
  isMobile: boolean;
  canRequest: boolean;
  providers: Map<number, DiscoverProvider>;
  onOpen: (item: DiscoverItem) => void;
  onQuickAction: (item: DiscoverItem, action: QuickAction) => void;
}

/** The most popular fresh release, big, above the rows: its platform, how
 *  long it's been out and the one action that fits it. */
export default function DiscoverHero({
  item,
  status,
  loading,
  today,
  es,
  isMobile,
  canRequest,
  providers,
  onOpen,
  onQuickAction,
}: DiscoverHeroProps) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const height = isMobile ? 260 : 380;
  const margin = isMobile ? "0 14px 24px" : "0 24px 32px";

  if (loading) {
    return <div className="skeleton" aria-hidden="true" style={{ height, margin, borderRadius: "var(--radius-lg)" }} />;
  }
  if (!item || !status) return null;

  const year = yearOf(item.release_date);
  const platform = visibleProviders(item, providers, DISCOVER_PLATFORMS)[0];
  const platformName = platform ? (providers.get(platform)?.provider_name ?? PROVIDER_BY_ID.get(platform)?.name) : undefined;
  const country = platform ? item.countries?.[platform] : undefined;
  const chip = releaseChip(item, today, es);
  const action = quickActionOf(status, "recent", canRequest);
  const primary = {
    library: { icon: Check, label: es ? "Ver en la biblioteca" : "Open in library" },
    request: { icon: Inbox, label: es ? "Pedir" : "Request" },
    follow: { icon: Bookmark, label: es ? "Seguir" : "Follow" },
    following: { icon: Bookmark, label: es ? "Siguiendo" : "Following" },
  }[action];

  const pill = {
    display: "inline-flex",
    alignItems: "center",
    gap: 7,
    padding: "4px 10px 4px 5px",
    borderRadius: "var(--radius-full)",
    fontSize: 12.5,
    fontWeight: 700,
  } as const;

  return (
    <section
      aria-label={es ? "Destacado" : "Featured"}
      data-testid="discover-hero"
      style={{
        position: "relative",
        height,
        margin,
        borderRadius: "var(--radius-lg)",
        overflow: "hidden",
        border: "1px solid var(--color-border)",
        background:
          "linear-gradient(135deg, color-mix(in srgb, var(--color-primary) 40%, var(--color-surface)), var(--color-surface-2))",
      }}
    >
      {item.backdrop_path && (
        <img
          key={item.backdrop_path}
          src={`${isMobile ? TMDB_BACKDROP_PHONE : TMDB_BACKDROP}${item.backdrop_path}`}
          alt=""
          decoding="async"
          className={`img-fade${loaded === item.backdrop_path ? " loaded" : ""}`}
          onLoad={() => setLoaded(item.backdrop_path ?? null)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", objectPosition: "center 25%" }}
        />
      )}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: isMobile
            ? "linear-gradient(to top, rgba(0,0,0,0.9) 15%, rgba(0,0,0,0.15) 80%)"
            : "linear-gradient(to right, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.6) 42%, rgba(0,0,0,0) 78%)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: isMobile ? 16 : 36,
          right: isMobile ? 16 : "45%",
          bottom: isMobile ? 16 : 34,
          color: "#fff",
          display: "flex",
          flexDirection: "column",
          gap: isMobile ? 7 : 12,
        }}
      >
        {(platform || chip) && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {platform && (
              <span style={{ ...pill, background: "rgba(0,0,0,0.55)", border: "1px solid rgba(255,255,255,0.18)" }}>
                <PlatformBadge providerId={platform} providers={providers} size={20} />
                {[platformName, country && countriesShort(country, es)].filter(Boolean).join(" · ")}
              </span>
            )}
            {chip && (
              <span
                data-testid="discover-hero-chip"
                style={{
                  ...pill,
                  padding: "4px 10px",
                  color: "color-mix(in srgb, var(--color-success) 70%, #fff)",
                  background: "color-mix(in srgb, var(--color-success) 16%, rgba(0,0,0,0.5))",
                  border: "1px solid color-mix(in srgb, var(--color-success) 55%, transparent)",
                }}
              >
                {chip}
              </span>
            )}
          </div>
        )}
        <h2
          style={{
            margin: 0,
            fontSize: isMobile ? 24 : 40,
            fontWeight: 800,
            lineHeight: 1.08,
            overflowWrap: "anywhere",
            textShadow: "0 2px 12px rgba(0,0,0,0.5)",
          }}
        >
          {item.title}
        </h2>
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, opacity: 0.88, flexWrap: "wrap" }}>
          <span>{item.media_type === "tv" ? (es ? "Serie" : "Series") : es ? "Película" : "Movie"}</span>
          {year && <span>· {year}</span>}
          {item.vote_average != null && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
              · <Star size={13} fill="var(--color-warning)" color="var(--color-warning)" />
              {item.vote_average.toFixed(1)}
            </span>
          )}
          {status.inLibrary && (
            <span style={{ color: "var(--color-success)", fontWeight: 700 }}>
              · {es ? "En tu biblioteca" : "In your library"}
            </span>
          )}
          {!status.inLibrary && status.requested && <span style={{ fontWeight: 700 }}>· {es ? "Pedida" : "Requested"}</span>}
        </div>
        {!isMobile && item.overview && (
          <p
            style={{
              margin: 0,
              fontSize: 14.5,
              lineHeight: 1.55,
              opacity: 0.88,
              display: "-webkit-box",
              WebkitLineClamp: 3,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {item.overview}
          </p>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            variant="primary"
            icon={primary.icon}
            onClick={() => onQuickAction(item, action)}
            size={isMobile ? "sm" : "md"}
            data-hero-action={action}
          >
            {primary.label}
          </Button>
          <Button
            variant="secondary"
            icon={Info}
            onClick={() => onOpen(item)}
            size={isMobile ? "sm" : "md"}
            style={{ background: "rgba(255,255,255,0.12)", color: "#fff", borderColor: "rgba(255,255,255,0.28)" }}
          >
            {es ? "Ver detalles" : "Details"}
          </Button>
        </div>
      </div>
    </section>
  );
}
