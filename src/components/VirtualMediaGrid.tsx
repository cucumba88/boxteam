import { accountOf, fileKey, titleGroupKey } from "../features/accounts/accountItems";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MediaItem } from "../hooks/useIndexing";
import type { DownloadItem } from "../hooks/useDownloads";
import { savedScroll, useScrollMemory } from "../hooks/useScrollMemory";
import { POSTER_LAYOUT } from "../lib/posterSize";
import { usePrefs, type PosterInfo } from "../utils/userPrefs";
import MediaCard from "./MediaCard";
import { firstCharBucket } from "../utils/alphaJump";
import { getLocalizedTitle, type AppLanguage } from "../utils/mediaLanguage";

export interface JumpRequest {
  /** Item index into the full items[] array. */
  index: number;
  /** Increments per click so the same index re-triggers a scroll. */
  tick: number;
}

// Phones get a fixed number of posters per row whatever their width.
const PHONE_WIDTH = 520;
const PADDING_BOTTOM = 104; // ~6.5rem, room for the pagination-less floating UI
/** Height under the poster: the gap, the title line and the meta row. */
function metaHeight(info: PosterInfo): number {
  const meta = info.year || info.rating || info.extra;
  return info.title ? (meta ? 46 : 28) : meta ? 27 : 0;
}
const VISIBLE_RANGE_DEBOUNCE_MS = 150;

/** One array per account, so a card's props don't change on every render. */
const singleAccounts = new Map<number, number[]>();
function singleAccount(id: number): number[] {
  const ids = singleAccounts.get(id) ?? [id];
  singleAccounts.set(id, ids);
  return ids;
}

export default memo(function VirtualMediaGrid({
  items,
  selecting,
  checkedIds,
  onToggleCheck,
  onCardSelect,
  onDownload,
  resetKey,
  language,
  badgeMap,
  downloadMap,
  titleAccounts,
  hideEpisodeBadge = false,
  showFileSize = false,
  disableQuickAction = false,
  jumpRequest,
  onVisibleRangeChange,
  onActiveLetterChange,
  section,
}: {
  items: MediaItem[];
  selecting: boolean;
  checkedIds: Set<number>;
  onToggleCheck: (id: number) => void;
  onCardSelect: (item: MediaItem) => void;
  onDownload: (item: MediaItem) => void;
  resetKey: string;
  language: AppLanguage;
  badgeMap: Record<
    number,
    {
      downloaded?: boolean;
      inEmby?: boolean;
      plexInLibrary?: boolean;
      embyInLibrary?: boolean;
      cache?: string;
      debug?: string;
    }
  >;
  downloadMap: Map<string, DownloadItem>;
  /** Accounts that hold each title; only with more than one account. */
  titleAccounts?: Map<string, number[]>;
  hideEpisodeBadge?: boolean;
  showFileSize?: boolean;
  disableQuickAction?: boolean;
  jumpRequest?: JumpRequest;
  onVisibleRangeChange?: (start: number, end: number) => void;
  /**
   * Fires when the bucket letter of the first visible item changes
   * (e.g. "M" → "N"). Safe to drive React state — changes roughly once per
   * row of scrolled content.
   */
  onActiveLetterChange?: (letter: string) => void;
  /** Whose position to keep (see useScrollMemory); `resetKey` is its view. */
  section: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const memory = useScrollMemory(section, resetKey);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      return memory(node);
    },
    [memory],
  );
  const [containerWidth, setContainerWidth] = useState(0);

  // Track container width so column count + row height can react to resize.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { posterSize, posterInfo } = usePrefs();
  const layout = POSTER_LAYOUT[posterSize];
  const phone = containerWidth > 0 && containerWidth <= PHONE_WIDTH;
  const gap = phone ? 10 : 16;
  const paddingX = phone ? 14 : 24;
  const paddingTop = phone ? 6 : 24;

  const columns = useMemo(() => {
    if (phone) return layout.phoneColumns;
    const usable = Math.max(0, containerWidth - paddingX * 2);
    if (usable <= 0) return 1;
    return Math.max(1, Math.floor((usable + gap) / (layout.min + gap)));
  }, [containerWidth, phone, gap, paddingX, layout]);

  const rowCount = Math.ceil(items.length / columns);

  const cardWidth = useMemo(() => {
    const usable = Math.max(0, containerWidth - paddingX * 2);
    if (usable <= 0 || columns <= 0) return layout.min;
    return (usable - gap * (columns - 1)) / columns;
  }, [containerWidth, columns, gap, paddingX, layout]);

  const rowHeight = useMemo(
    () => cardWidth * 1.5 + metaHeight(posterInfo) + gap,
    [cardWidth, gap, posterInfo],
  );

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    // Smaller overscan = fewer card mounts when scrolling fast. 2 still
    // gives a row above + below the viewport so cards never pop in
    // mid-scroll, but halves the per-render reconciliation work vs. 4.
    overscan: 2,
    // The virtualizer scrolls here on mount.
    initialOffset: () => savedScroll(section, resetKey),
  });

  // Re-measure when the row height changes (resize / column count change).
  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  // Track mount time so we ignore any `jumpRequest` whose `tick` predates
  // this mount. Without this, tab / filter / sort changes (which remount
  // the grid via `key={viewResetKey}`) would re-run a stale scrollToIndex
  // from the previous tab's last A-Z click and land the new grid
  // mid-content instead of at the top.
  const mountTickRef = useRef<number>(0);
  useEffect(() => {
    mountTickRef.current = Date.now();
  }, []);

  // A-Z jump: scroll the row containing `index` into view.
  useLayoutEffect(() => {
    if (!jumpRequest) return;
    if (jumpRequest.tick < mountTickRef.current) return;
    if (columns <= 0) return;
    const targetRow = Math.floor(jumpRequest.index / columns);
    if (Number.isNaN(targetRow) || targetRow < 0) return;
    rowVirtualizer.scrollToIndex(targetRow, {
      align: "start",
      behavior: "smooth",
    });
  }, [jumpRequest, columns, rowVirtualizer]);

  // Latest-callback refs so scroll-driven effects don't re-run when the
  // parent passes new inline arrow functions every render.
  const onRangeRef = useRef(onVisibleRangeChange);
  useEffect(() => {
    onRangeRef.current = onVisibleRangeChange;
  }, [onVisibleRangeChange]);
  const onActiveLetterRef = useRef(onActiveLetterChange);
  useEffect(() => {
    onActiveLetterRef.current = onActiveLetterChange;
  }, [onActiveLetterChange]);
  const onCardSelectRef = useRef(onCardSelect);
  useEffect(() => {
    onCardSelectRef.current = onCardSelect;
  }, [onCardSelect]);
  const onToggleCheckRef = useRef(onToggleCheck);
  useEffect(() => {
    onToggleCheckRef.current = onToggleCheck;
  }, [onToggleCheck]);
  const onDownloadRef = useRef(onDownload);
  useEffect(() => {
    onDownloadRef.current = onDownload;
  }, [onDownload]);
  const selectingRef = useRef(selecting);
  useEffect(() => {
    selectingRef.current = selecting;
  }, [selecting]);

  // Stable handlers — referentially constant for the component's lifetime so
  // the memo'd MediaCards downstream don't re-render on every scroll-driven
  // grid render. They read live state via refs above.
  const handleMediaSelect = useCallback((item: MediaItem) => {
    if (selectingRef.current) onToggleCheckRef.current(item.id);
    else onCardSelectRef.current(item);
  }, []);
  const handleMediaDownload = useCallback((item: MediaItem) => {
    onDownloadRef.current(item);
  }, []);
  const virtualRows = rowVirtualizer.getVirtualItems();
  // Indexes coming from `getVirtualItems()` include overscan, so the topmost
  // entry is actually above the viewport. Derive the truly visible first row
  // from scrollOffset instead so the active-letter highlight tracks the row
  // the user actually sees at the top.
  const scrollOffset = rowVirtualizer.scrollOffset ?? 0;
  const firstVisibleRow =
    rowHeight > 0 ? Math.max(0, Math.floor(scrollOffset / rowHeight)) : 0;
  const overscanFirstRow = virtualRows[0]?.index ?? 0;
  const overscanLastRow =
    virtualRows[virtualRows.length - 1]?.index ?? overscanFirstRow;
  // Active-letter emission: only fires when the bucket of the top-visible
  // item changes (~once per row scrolled, not per pixel). Safe to drive
  // React state with this.
  const lastEmittedLetterRef = useRef<string | null>(null);
  useEffect(() => {
    if (items.length === 0) return;
    const idx = firstVisibleRow * columns;
    const item = items[idx];
    if (!item) return;
    const letter = firstCharBucket(getLocalizedTitle(item, language));
    if (letter === lastEmittedLetterRef.current) return;
    lastEmittedLetterRef.current = letter;
    onActiveLetterRef.current?.(letter);
  }, [firstVisibleRow, columns, items, language]);
  useEffect(() => {
    if (!onRangeRef.current) return;
    if (items.length === 0) return;
    // Badge fetching wants the overscan range so cards just outside the
    // viewport already have badges when they scroll in.
    const start = overscanFirstRow * columns;
    const end = Math.min(items.length, (overscanLastRow + 1) * columns);
    const cb = onRangeRef.current;
    const handle = window.setTimeout(
      () => cb(start, end),
      VISIBLE_RANGE_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(handle);
  }, [overscanFirstRow, overscanLastRow, columns, items.length]);

  const rowToItems = useCallback(
    (rowIdx: number): MediaItem[] => {
      const start = rowIdx * columns;
      return items.slice(start, start + columns);
    },
    [items, columns],
  );

  return (
    <div
      ref={attach}
      // Its scrollbar space is always reserved: card height depends on the
      // width, so a scrollbar that comes and goes resizes the cards forever.
      className="media-grid-scroller"
      style={{
        height: "100%",
        // Prevent iOS Safari from handing off the scroll gesture to a
        // parent scroll container when the user reaches top/bottom.
        overscrollBehavior: "contain",
        paddingLeft: paddingX,
        paddingRight: paddingX,
        paddingTop,
        paddingBottom: 0,
      }}
    >
      <div
        style={{
          height: rowVirtualizer.getTotalSize() + PADDING_BOTTOM,
          position: "relative",
          width: "100%",
        }}
      >
        {virtualRows.map((vrow) => {
          const rowItems = rowToItems(vrow.index);
          return (
            <div
              key={vrow.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${vrow.start}px)`,
                height: vrow.size,
                display: "grid",
                gridTemplateColumns: `repeat(${columns}, 1fr)`,
                gap,
                paddingBottom: gap,
              }}
            >
              {rowItems.map((item) => (
                <div
                  key={item.id}
                  data-alpha={firstCharBucket(getLocalizedTitle(item, language))}
                  style={{ position: "relative", minWidth: 0 }}
                >
                  {selecting && (
                    <label
                      onClick={(e) => {
                        // The MediaCard click handler is the canonical toggle
                        // in selecting mode (covers the whole card surface).
                        // Stop propagation so a precise tap on the checkbox
                        // doesn't fire both handlers and end up a no-op.
                        e.stopPropagation();
                      }}
                      style={{
                        position: "absolute",
                        top: 4,
                        left: 4,
                        zIndex: 10,
                        width: 32,
                        height: 32,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: 8,
                        background:
                          "color-mix(in srgb, var(--color-bg) 65%, transparent)",
                        backdropFilter: "blur(4px)",
                        WebkitBackdropFilter: "blur(4px)",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checkedIds.has(item.id)}
                        onChange={() => onToggleCheck(item.id)}
                        style={{
                          width: 20,
                          height: 20,
                          cursor: "pointer",
                          accentColor: "var(--color-primary)",
                        }}
                      />
                    </label>
                  )}
                  <MediaCard
                    item={item}
                    language={language}
                    badges={badgeMap[item.id]}
                    downloadItem={downloadMap.get(fileKey(item))}
                    accountIds={
                      titleAccounts &&
                      (disableQuickAction || hideEpisodeBadge
                        ? titleAccounts.get(titleGroupKey(item))
                        : singleAccount(accountOf(item)))
                    }
                    hideEpisodeBadge={hideEpisodeBadge}
                    showFileSize={showFileSize}
                    disableQuickAction={disableQuickAction}
                    selectionMode={selecting}
                    compact={phone ? columns > 2 : posterSize === "small"}
                    tiny={phone && columns > 3}
                    large={posterSize === "large"}
                    info={posterInfo}
                    onDownload={handleMediaDownload}
                    onSelect={handleMediaSelect}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
});
