import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import Button from "../../components/ui/Button";
import { POSTER_LAYOUT } from "../../lib/posterSize";
import { usePrefs } from "../../utils/userPrefs";
import DiscoverCard, { DiscoverCardSkeleton, type QuickAction } from "./DiscoverCard";
import { discoverWithoutExcluded } from "../../utils/exclusions";
import { personalRow, statusOf, type DiscoverIndex } from "./discoverState";
import type { DiscoverItem, DiscoverKind, DiscoverProvider, DiscoverQuery } from "./types";
import { useDiscoverRow, useNearViewport, type DiscoverRowState } from "./useDiscoverRow";

interface DiscoverRowProps {
  title: ReactNode;
  /** Muted hint at the right of the title ("Últimas semanas"). */
  hint?: ReactNode;
  /** Poster of the title the row is about; the hint then goes under the title. */
  cover?: string | null;
  query: DiscoverQuery;
  /** Already fetched by the page (the hero's row): no second request. */
  preloaded?: DiscoverRowState;
  index: DiscoverIndex;
  today: string;
  es: boolean;
  isMobile: boolean;
  canRequest: boolean;
  providers: Map<number, DiscoverProvider>;
  onOpen: (item: DiscoverItem) => void;
  onQuickAction: (item: DiscoverItem, action: QuickAction) => void;
  /** Tells the page whether this row has anything to show. */
  onEmpty?: (kind: DiscoverKind, empty: boolean) => void;
}

const SKELETONS = 8;

/** A titled, horizontally scrolling row of posters (Plex style). */
export default function DiscoverRow({
  title,
  hint,
  cover,
  query,
  preloaded,
  index,
  today,
  es,
  isMobile,
  canRequest,
  providers,
  onOpen,
  onQuickAction,
  onEmpty,
}: DiscoverRowProps) {
  const [sectionRef, near] = useNearViewport<HTMLElement>();
  const own = useDiscoverRow(query, near && !preloaded);
  const { items: found, loading, error, retry } = preloaded ?? own;
  const prefs = usePrefs();
  const { posterSize } = prefs;
  // The rows of what's on the FTP are already about them.
  const items = useMemo(() => (query.kind === "library" ? discoverWithoutExcluded(found, prefs.excluded) : personalRow(found, prefs, index.library)), [found, query.kind, prefs, index.library]);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [hovered, setHovered] = useState(false);
  const cardWidth = POSTER_LAYOUT[posterSize][isMobile ? "phoneRow" : "row"];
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

  // Another platform or media type starts the row from the left; fresher
  // titles for the same row leave it where it is.
  useEffect(() => {
    // Braces: newer browsers return a promise, which React would call.
    scroller.current?.scrollTo({ left: 0 });
  }, [query.mediaType, query.provider]);
  useEffect(updateEdges, [items]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(el.clientWidth - cardWidth, cardWidth), behavior: "smooth" });
  };

  const empty = !loading && !error && items.length === 0;
  useEffect(() => onEmpty?.(query.kind, empty), [onEmpty, query.kind, empty]);

  // Like an empty shelf, an empty row just isn't shown (e.g. upcoming films
  // on one platform: TMDB only lists a film's platform once it's out).
  if (empty) return null;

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
          <Button size="sm" icon={RotateCw} onClick={retry}>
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
            {loading
              ? Array.from({ length: SKELETONS }, (_, i) => <DiscoverCardSkeleton key={i} width={cardWidth} />)
              : items.map((item) => (
                  <DiscoverCard
                    key={`${item.media_type}:${item.id}`}
                    item={item}
                    status={statusOf(item, index)}
                    kind={query.kind}
                    today={today}
                    width={cardWidth}
                    es={es}
                    canRequest={canRequest}
                    providers={providers}
                    onOpen={onOpen}
                    onQuickAction={onQuickAction}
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
