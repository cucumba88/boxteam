import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import Button from "../../components/ui/Button";
import DiscoverCard, { DiscoverCardSkeleton } from "./DiscoverCard";
import { statusOf, type DiscoverIndex } from "./discoverState";
import type { DiscoverItem, DiscoverQuery } from "./types";
import { useDiscoverRow, useNearViewport } from "./useDiscoverRow";

interface DiscoverRowProps {
  title: ReactNode;
  /** Controls next to the title (e.g. Hoy / Esta semana). */
  extra?: ReactNode;
  query: DiscoverQuery;
  index: DiscoverIndex;
  es: boolean;
  isMobile: boolean;
  showDate?: boolean;
  onOpen: (item: DiscoverItem) => void;
}

const SKELETONS = 8;

/** A titled, horizontally scrolling row of posters (Plex style). */
export default function DiscoverRow({ title, extra, query, index, es, isMobile, showDate, onOpen }: DiscoverRowProps) {
  const [sectionRef, near] = useNearViewport<HTMLElement>();
  const { items, loading, error, retry } = useDiscoverRow(query, near);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [hovered, setHovered] = useState(false);
  const cardWidth = isMobile ? 116 : 156;
  const gap = isMobile ? 10 : 14;
  const pad = isMobile ? 14 : 24;

  const updateEdges = () => {
    const el = scroller.current;
    if (!el) return;
    setEdges({
      start: el.scrollLeft <= 4,
      end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4,
    });
  };

  // New items (or switching Hoy/Semana) start the row from the left.
  useEffect(() => {
    scroller.current?.scrollTo({ left: 0 });
    updateEdges();
  }, [items]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(el.clientWidth - cardWidth, cardWidth), behavior: "smooth" });
  };

  const empty = !loading && !error && items.length === 0;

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
          gap: 10,
          flexWrap: "wrap",
          padding: `0 ${pad}px`,
          marginBottom: 10,
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: isMobile ? 16 : 18,
            fontWeight: 700,
            color: "var(--color-text)",
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          {title}
        </h2>
        {extra}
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
          <Button size="sm" icon={RotateCw} onClick={retry}>
            {es ? "Reintentar" : "Retry"}
          </Button>
        </div>
      ) : empty ? (
        <div style={{ padding: `4px ${pad}px`, color: "var(--color-text-muted)", fontSize: 13 }}>
          {es ? "No hay nada en esta lista ahora mismo." : "Nothing in this list right now."}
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
            {loading
              ? Array.from({ length: SKELETONS }, (_, i) => <DiscoverCardSkeleton key={i} width={cardWidth} />)
              : items.map((item) => (
                  <DiscoverCard
                    key={`${item.media_type}:${item.id}`}
                    item={item}
                    status={statusOf(item, index)}
                    width={cardWidth}
                    es={es}
                    showDate={showDate}
                    onOpen={onOpen}
                  />
                ))}
          </div>
          {!isMobile && !loading && (
            <>
              <ScrollArrow dir={-1} visible={hovered && !edges.start} onClick={() => page(-1)} es={es} />
              <ScrollArrow dir={1} visible={hovered && !edges.end} onClick={() => page(1)} es={es} />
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
  es: boolean;
  onClick: () => void;
}

function ScrollArrow({ dir, visible, es, onClick }: ScrollArrowProps) {
  const [hovered, setHovered] = useState(false);
  const Icon = dir === 1 ? ChevronRight : ChevronLeft;
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-label={dir === 1 ? (es ? "Más títulos" : "More titles") : es ? "Títulos anteriores" : "Previous titles"}
      tabIndex={visible ? 0 : -1}
      style={{
        position: "absolute",
        top: "calc(50% - 40px)",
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
