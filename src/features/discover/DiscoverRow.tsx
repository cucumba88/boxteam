import { useEffect, useMemo, type ReactNode } from "react";
import PosterRow, { usePosterRowWidth } from "../../components/PosterRow";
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
  const cardWidth = usePosterRowWidth();
  // The rows of what's on the FTP are already about them.
  const items = useMemo(() => (query.kind === "library" ? discoverWithoutExcluded(found, prefs.excluded) : personalRow(found, prefs, index.library)), [found, query.kind, prefs, index.library]);

  const empty = !loading && !error && items.length === 0;
  useEffect(() => onEmpty?.(query.kind, empty), [onEmpty, query.kind, empty]);

  // Like an empty shelf, an empty row just isn't shown (e.g. upcoming films
  // on one platform: TMDB only lists a film's platform once it's out).
  if (empty) return null;

  return (
    <PosterRow
      sectionRef={sectionRef}
      title={title}
      hint={hint}
      cover={cover}
      loading={loading}
      error={error}
      onRetry={retry}
      view={`${query.mediaType}:${query.provider}`}
      es={es}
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
    </PosterRow>
  );
}
