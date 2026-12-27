import { memo } from "react";
import { LoaderCircle } from "lucide-react";
import { SkeletonPoster } from "./Skeletons";
import { useIsMobile } from "../hooks/useIsMobile";
import { POSTER_LAYOUT } from "../lib/posterSize";
import { usePrefs } from "../utils/userPrefs";

/**
 * Placeholder card grid shown while the initial `get_all_media` fetch is in
 * flight. Mirrors `VirtualMediaGrid` geometry (the poster size chosen, 16px gap,
 * 24px padding) and `MediaCard` shape (2:3 poster + title + meta line) so
 * the layout doesn't shift when real cards arrive.
 *
 * Uses the global `.skeleton` shimmer class from index.css.
 */
interface SkeletonGridProps {
  count?: number;
  /** What the app is doing right now ("Preparando tu biblioteca…"). */
  caption?: string;
  /** Smaller second line under the caption. */
  detail?: string;
}

function SkeletonGrid({ count = 12, caption, detail }: SkeletonGridProps) {
  const isMobile = useIsMobile();
  const layout = POSTER_LAYOUT[usePrefs().posterSize];
  return (
    <div
      aria-busy="true"
      aria-label={caption ?? "Loading library"}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        padding: isMobile ? "6px 14px 0" : "24px 24px 0",
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? `repeat(${layout.phoneColumns}, 1fr)` : `repeat(auto-fill, minmax(${layout.min}px, 1fr))`,
          gap: isMobile ? 10 : 16,
        }}
      >
        {Array.from({ length: count }, (_, i) => (
          <SkeletonPoster key={i} />
        ))}
      </div>
      {caption && (
        <div
          role="status"
          aria-live="polite"
          style={{
            // Over the cards: taking its own row made them jump up on loading.
            position: "absolute",
            left: "50%",
            bottom: isMobile ? "calc(var(--mobile-tabbar-height) + 16px)" : 28,
            transform: "translateX(-50%)",
            width: "max-content",
            maxWidth: "calc(100% - 32px)",
            boxSizing: "border-box",
            padding: "10px 16px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            border: "1px solid var(--color-border)",
            borderRadius: "var(--radius-lg)",
            background: "var(--color-surface)",
            boxShadow: "0 12px 32px rgb(0 0 0 / 0.35)",
            color: "var(--color-text)",
          }}
        >
          <LoaderCircle
            size={18}
            strokeWidth={2.2}
            aria-hidden="true"
            style={{
              color: "var(--color-primary)",
              animation: "spin 1.1s linear infinite",
              flexShrink: 0,
            }}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: 14, fontWeight: 650 }}>{caption}</span>
            {detail && (
              <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                {detail}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default memo(SkeletonGrid);
