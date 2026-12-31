import { useRowMemory } from "../hooks/useScrollMemory";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import { POSTER_LAYOUT } from "../lib/posterSize";
import { usePrefs } from "../utils/userPrefs";
import Button from "./ui/Button";

interface PosterRowProps {
  title: ReactNode;
  /** Muted hint, or a link, at the right of the title. */
  hint?: ReactNode;
  /** Poster of the title the row is about; the hint then goes under the title. */
  cover?: string | null;
  /** Only placeholders inside: no arrows yet. */
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  /** Changes when the row is about something else: back to the left. */
  view?: string;
  es: boolean;
  /** The posters, each `usePosterRowWidth()` wide. */
  children: ReactNode;
  sectionRef?: Ref<HTMLElement>;
}

/** How wide a poster is in these rows. */
export function usePosterRowWidth(): number {
  const isMobile = useIsMobile();
  return POSTER_LAYOUT[usePrefs().posterSize][isMobile ? "phoneRow" : "row"];
}

/** A titled, horizontally scrolling row of posters (Plex style). */
export default function PosterRow({ title, hint, cover, loading = false, error, onRetry, view = "", es, children, sectionRef }: PosterRowProps) {
  const isMobile = useIsMobile();
  const cardWidth = usePosterRowWidth();
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [hovered, setHovered] = useState(false);
  const gap = isMobile ? 10 : 14;
  const pad = isMobile ? 14 : 24;

  const updateEdges = () => {
    const el = scroller.current;
    if (!el) return;
    const start = el.scrollLeft <= 4;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setEdges((now) => (now.start === start && now.end === end ? now : { start, end }));
  };

  // Something else starts from the left; fresher titles for the same row, or
  // coming back to it, leave it where it was.
  useRowMemory(scroller, view, loading || !!error);
  useEffect(updateEdges, [children]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(el.clientWidth - cardWidth, cardWidth), behavior: "smooth" });
  };

  return (
    <section
      ref={sectionRef}
      aria-busy={loading}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ marginBottom: isMobile ? 22 : 30 }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: `0 ${pad}px`,
          marginBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          {cover && (
            <img
              src={cover}
              alt=""
              style={{
                width: isMobile ? 32 : 36,
                aspectRatio: "2 / 3",
                objectFit: "cover",
                flexShrink: 0,
                borderRadius: 6,
                border: "1px solid var(--color-border)",
              }}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <h2
              style={{
                margin: 0,
                fontSize: isMobile ? 16 : 18,
                fontWeight: 700,
                color: "var(--color-text)",
                overflowWrap: "anywhere",
              }}
            >
              {title}
            </h2>
            {hint && cover !== undefined && (
              <div style={{ marginTop: 2, fontSize: 12.5, color: "var(--color-text-muted)" }}>{hint}</div>
            )}
          </div>
        </div>
        {hint && cover === undefined && (
          <span style={{ fontSize: 12.5, color: "var(--color-text-muted)", whiteSpace: "nowrap" }}>{hint}</span>
        )}
      </div>

      {error ? (
        <div
          role="alert"
          style={{
            margin: `0 ${pad}px`,
            padding: "14px 16px",
            borderRadius: "var(--radius-lg)",
            border: "1px dashed var(--color-border)",
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            color: "var(--color-text-muted)",
            fontSize: 13,
          }}
        >
          <span style={{ flex: 1, minWidth: 180 }}>{error}</span>
          <Button size="sm" icon={RotateCw} onClick={onRetry}>
            {es ? "Reintentar" : "Retry"}
          </Button>
        </div>
      ) : (
        <div style={{ position: "relative" }}>
          <div
            ref={scroller}
            onScroll={updateEdges}
            className="discover-row-scroller"
            style={{
              display: "flex",
              gap,
              overflowX: "auto",
              overflowY: "hidden",
              scrollSnapType: "x mandatory",
              scrollPaddingLeft: pad,
              padding: `4px ${pad}px 8px`,
              scrollbarWidth: "none",
              WebkitOverflowScrolling: "touch",
            }}
          >
            {children}
          </div>
          {!isMobile && !loading && (
            <>
              <ScrollArrow dir={-1} visible={hovered && !edges.start} onClick={() => page(-1)} label={es ? "Títulos anteriores" : "Previous titles"} />
              <ScrollArrow dir={1} visible={hovered && !edges.end} onClick={() => page(1)} label={es ? "Más títulos" : "More titles"} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

interface ScrollArrowProps {
  dir: 1 | -1;
  visible: boolean;
  label: string;
  top?: number | string;
  onClick: () => void;
}

export function ScrollArrow({ dir, visible, label, top = "calc(50% - 40px)", onClick }: ScrollArrowProps) {
  const [hovered, setHovered] = useState(false);
  const Icon = dir === 1 ? ChevronRight : ChevronLeft;
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-label={label}
      tabIndex={visible ? 0 : -1}
      style={{
        position: "absolute",
        top,
        [dir === 1 ? "right" : "left"]: 8,
        width: 40,
        height: 40,
        borderRadius: "var(--radius-full)",
        border: "1px solid var(--color-border)",
        background: hovered ? "var(--color-primary)" : "color-mix(in srgb, var(--color-surface) 92%, transparent)",
        color: hovered ? "#fff" : "var(--color-text)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        boxShadow: "0 6px 18px rgba(0,0,0,0.35)",
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? "auto" : "none",
        transition: "opacity 0.15s ease, background 0.15s ease, color 0.15s ease",
      }}
    >
      <Icon size={20} />
    </button>
  );
}
