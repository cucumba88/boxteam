import { Info, Star, TrendingUp } from "lucide-react";
import Button from "../../components/ui/Button";
import { yearOf } from "./discoverState";
import { TMDB_BACKDROP, type DiscoverItem, type DiscoverStatus } from "./types";

interface DiscoverHeroProps {
  item: DiscoverItem | null;
  status: DiscoverStatus | null;
  loading: boolean;
  es: boolean;
  isMobile: boolean;
  onOpen: (item: DiscoverItem) => void;
}

/** The day's top trending title, big, above the rows. */
export default function DiscoverHero({ item, status, loading, es, isMobile, onOpen }: DiscoverHeroProps) {
  const height = isMobile ? 220 : 340;
  const margin = isMobile ? "0 14px 22px" : "0 24px 30px";

  if (loading) {
    return <div className="skeleton" aria-hidden="true" style={{ height, margin, borderRadius: "var(--radius-lg)" }} />;
  }
  if (!item) return null;

  const year = yearOf(item.release_date);
  return (
    <section
      aria-label={es ? "Destacado" : "Featured"}
      style={{
        position: "relative",
        height,
        margin,
        borderRadius: "var(--radius-lg)",
        overflow: "hidden",
        border: "1px solid var(--color-border)",
        background: item.backdrop_path
          ? `center 25% / cover no-repeat url(${TMDB_BACKDROP}${item.backdrop_path})`
          : "linear-gradient(135deg, color-mix(in srgb, var(--color-primary) 40%, var(--color-surface)), var(--color-surface-2))",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: isMobile
            ? "linear-gradient(to top, rgba(0,0,0,0.88) 10%, rgba(0,0,0,0.1) 75%)"
            : "linear-gradient(to right, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.55) 45%, rgba(0,0,0,0) 80%)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: isMobile ? 16 : 32,
          right: isMobile ? 16 : "45%",
          bottom: isMobile ? 16 : 30,
          color: "#fff",
          display: "flex",
          flexDirection: "column",
          gap: isMobile ? 6 : 10,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11.5,
            fontWeight: 700,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "color-mix(in srgb, var(--color-primary) 55%, #fff)",
          }}
        >
          <TrendingUp size={14} aria-hidden="true" />
          {es ? "Lo más visto hoy" : "Trending today"}
        </span>
        <h2
          style={{
            margin: 0,
            fontSize: isMobile ? 22 : 34,
            fontWeight: 800,
            lineHeight: 1.1,
            overflowWrap: "anywhere",
            textShadow: "0 2px 12px rgba(0,0,0,0.5)",
          }}
        >
          {item.title}
        </h2>
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, opacity: 0.9, flexWrap: "wrap" }}>
          <span>{item.media_type === "tv" ? (es ? "Serie" : "Series") : es ? "Película" : "Movie"}</span>
          {year && <span>{year}</span>}
          {item.vote_average != null && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
              <Star size={13} fill="var(--color-warning)" color="var(--color-warning)" />
              {item.vote_average.toFixed(1)}
            </span>
          )}
          {status?.inLibrary && (
            <span style={{ color: "var(--color-success)", fontWeight: 700 }}>
              {es ? "✓ En tu biblioteca" : "✓ In your library"}
            </span>
          )}
          {!status?.inLibrary && status?.requested && (
            <span style={{ fontWeight: 700 }}>{es ? "Pedida" : "Requested"}</span>
          )}
        </div>
        {!isMobile && item.overview && (
          <p
            style={{
              margin: 0,
              fontSize: 14,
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
        <div>
          <Button variant="primary" icon={Info} onClick={() => onOpen(item)} size={isMobile ? "sm" : "md"}>
            {es ? "Más información" : "More info"}
          </Button>
        </div>
      </div>
    </section>
  );
}
