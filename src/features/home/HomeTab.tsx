import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, House, SlidersHorizontal } from "lucide-react";
import MediaCard from "../../components/MediaCard";
import PosterRow, { usePosterRowWidth } from "../../components/PosterRow";
import Button from "../../components/ui/Button";
import type { DownloadItem } from "../../hooks/useDownloads";
import type { MediaItem } from "../../hooks/useIndexing";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useScrollMemory } from "../../hooks/useScrollMemory";
import { useBackClose } from "../../lib/backClose";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { TabId } from "../../utils/tabs";
import { usePrefs } from "../../utils/userPrefs";
import { fileKey } from "../accounts/accountItems";
import DiscoverRow from "../discover/DiscoverRow";
import { mediaKey, relativeDay, todayIso } from "../discover/discoverState";
import { extraSeeds } from "../discover/recommendations";
import { TMDB_POSTER, type DiscoverItem } from "../discover/types";
import { useDiscoverTitles } from "../discover/useDiscoverTitles";
import { useRecommendations } from "../discover/useRecommendations";
import { getAddedTimestamp } from "../library/titles";
import { lastList, type OpenList } from "../lists/lastOpenList";
import { describeList } from "../lists/types";
import { useAllLists, useList } from "../lists/useLists";
import { requestKey } from "../peticiones/types";
import { usePeticiones } from "../peticiones/usePeticiones";
import { TransferEmpty } from "../transfers/TransferUI";
import type { UseWatchlistReturn } from "../watchlist/useWatchlist";
import HomeEditor from "./HomeEditor";
import { HOME_CARDS, HOME_ROWS, type HomeBlock } from "./homeBlocks";
import { activeDownloads, forYou, homeTitles, myRequests, percent, readySince, sinceYesterday } from "./homeData";
import "../lists/lists.css";
import "./home.css";

/** Lines in a card of the summary. */
const LINES = 3;
const NONE: number[] = [];
const noRetry = () => {};
const nothing = () => {};
type RowProps = ReturnType<typeof useDiscoverTitles>["rowProps"];

const posterUrl = (path: string | null | undefined) => (!path ? null : path.startsWith("/") ? `${TMDB_POSTER}${path}` : path);

interface HomeTabProps {
  language: AppLanguage;
  /** The library, without what this person left out. */
  items: MediaItem[];
  loading: boolean;
  defaultAccount: number;
  libraryKeys: Set<string>;
  watchlist: UseWatchlistReturn;
  downloads: DownloadItem[];
  posterOf: (download: DownloadItem) => string | null;
  peticionesAccounts: number[];
  /** The ones whose lists the caller can see. */
  listAccounts: number[];
  onOpenTab: (tab: TabId) => void;
  onOpenItem: (item: MediaItem) => void;
  onOpenTitle: (tmdbId: number, mediaType: "movie" | "tv") => void;
  onOpenRequest: (key: string) => void;
  onOpenPeticionesSettings: () => void;
  /** Only to look at, in the welcome. */
  preview?: boolean;
}

/** «Inicio»: what happened since yesterday, and rows of posters. Each person
 *  chooses which, with «Personalizar». */
export default function HomeTab(props: HomeTabProps) {
  const { language, items, loading, defaultAccount, watchlist, downloads, peticionesAccounts, listAccounts, onOpenTab, onOpenTitle, preview } = props;
  const es = language === "es";
  const isMobile = useIsMobile();
  const { home } = usePrefs();
  const [editing, setEditing] = useState(false);
  useBackClose(() => setEditing(false), editing);
  const remember = useScrollMemory("home", editing ? "edit" : "");

  const on = (id: HomeBlock) => home.blocks.some((block) => block.id === id && block.on);
  const withGroup = peticionesAccounts.length > 0;
  // Descubrir's titles say what was asked for, so they need them too.
  const wantsRequests = (["since", "requests", "foryou", "released", "list"] as const).some(on);
  const peticiones = usePeticiones(wantsRequests ? peticionesAccounts : NONE);
  const { rowProps, dialogs } = useDiscoverTitles({
    language,
    libraryKeys: props.libraryKeys,
    watchlist,
    peticiones,
    peticionesAccounts,
    onOpenInLibrary: (item) => onOpenTitle(item.id, item.media_type),
    onOpenPeticionesSettings: props.onOpenPeticionesSettings,
  });

  const today = todayIso();
  const titles = useMemo(() => {
    const followed = new Set(watchlist.items.map((w) => mediaKey(w.tmdb_type, w.tmdb_id)));
    return homeTitles(items, followed, defaultAccount, new Date());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today`: past midnight «desde ayer» moves
  }, [items, watchlist.items, defaultAccount, today]);

  const link = (label: string, tab: TabId) => (
    <button type="button" className="home-link" onClick={() => onOpenTab(tab)}>
      {label}
      <ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" />
    </button>
  );

  // ── Summary ──
  const active = activeDownloads(downloads);
  const mine = myRequests(peticiones.requests, new Date());
  const ready = readySince(peticiones.requests, sinceYesterday(new Date()));
  const fact = (count: number, one: Parameters<typeof t>[1], many: Parameters<typeof t>[1], tab: TabId) =>
    count > 0 && (
      <button type="button" className="home-fact" onClick={() => onOpenTab(tab)}>
        <strong>{count}</strong> {t(language, count === 1 ? one : many)}
      </button>
    );
  const line = (key: string, poster: string | null, title: string, detail: ReactNode, onClick: () => void) => (
    <button key={key} type="button" className="home-line" onClick={onClick}>
      {poster ? <img src={poster} alt="" loading="lazy" /> : <span className="home-line-blank" />}
      <span>
        <strong>{title}</strong>
        {detail}
      </span>
    </button>
  );
  const cards: Partial<Record<HomeBlock, () => ReactNode>> = {
    since: () =>
      loading ? <p>{t(language, "common.loading")}</p> : titles.newTitles + ready === 0 ? (
        <p>{t(language, "home.nothingNew")}</p>
      ) : (
        <>
          {fact(titles.newTitles, "home.newTitle", "home.newTitles", "all")}
          {fact(titles.newFollowed, "home.newFollowed", "home.newFollowed", "watchlist")}
          {fact(ready, "home.readyOne", "home.ready", "peticiones")}
        </>
      ),
    downloads: () =>
      active.slice(0, LINES).map((d) =>
        line(
          fileKey(d),
          posterUrl(props.posterOf(d)),
          d.media_title || d.filename,
          <>
            <small>
              {d.status === "downloading" ? `${percent(d)} %` : d.status === "paused" ? `${t(language, "home.paused")} · ${percent(d)} %` : t(language, "home.queued")}
            </small>
            <span className="home-bar"><i style={{ width: `${percent(d)}%` }} /></span>
          </>,
          () => onOpenTab("downloads"),
        ),
      ),
    requests: () =>
      mine.length === 0 ? (
        <p>
          {peticiones.loaded ? t(language, "home.noRequests") : peticiones.error || t(language, "common.loading")}
        </p>
      ) : (
        mine.slice(0, LINES).map((r) =>
          line(
            requestKey(r),
            posterUrl(r.poster_path),
            r.season == null ? r.title : `${r.title} · ${es ? "T" : "S"}${r.season}`,
            r.status === "uploaded" ? (
              <small className="home-done">{t(language, "home.onFtp")}</small>
            ) : (
              <small>
                {t(language, r.status === "accepted" ? "home.accepted" : "home.waiting")}
                {" · "}
                {r.votes} {t(language, r.votes === 1 ? "home.vote" : "home.votes")}
              </small>
            ),
            () => (r.status === "uploaded" && rowProps.index.library.has(mediaKey(r.media_type, r.tmdb_id)) ? onOpenTitle(r.tmdb_id, r.media_type) : props.onOpenRequest(requestKey(r))),
          ),
        )
      ),
  };
  const hasCard = (id: HomeBlock) => (id === "downloads" ? active.length > 0 : id !== "requests" || withGroup);
  const shownCards = home.blocks.filter((block) => block.on && HOME_CARDS.some((id) => id === block.id) && hasCard(block.id));

  // ── Rows ──
  const openList = (open: OpenList) => {
    lastList.open = open;
    onOpenTab("lists");
  };
  const library = (title: string, list: MediaItem[], go: ReactNode, episodes: boolean) =>
    (loading || list.length > 0) && (
      <PosterRow title={title} hint={go} loading={loading} es={es}>
        {list.map((item) => (
          <LibraryPoster key={item.id} item={item} language={language} today={today} episodes={episodes} onOpen={props.onOpenItem} />
        ))}
      </PosterRow>
    );
  const rows: Partial<Record<HomeBlock, () => ReactNode>> = {
    followed: () => library(t(language, "home.followed"), titles.followed, link(t(language, "nav.watchlist"), "watchlist"), true),
    recent: () => library(t(language, "home.recent"), titles.recent, link(t(language, "home.seeLibrary"), "all"), false),
    foryou: () => (
      <ForYou
        title={t(language, "home.foryou")}
        extra={watchlist.loading || (withGroup && peticiones.loading) ? null : [...extraSeeds(peticiones.requests, watchlist.items).keys()].join(",")}
        rowProps={rowProps}
      />
    ),
    released: () => (
      <DiscoverRow title={t(language, "home.released")} hint={link(t(language, "nav.discover"), "discover")} query={{ kind: "recent", mediaType: "all" }} {...rowProps} />
    ),
    lists: () => listAccounts.length > 0 && <GroupLists title={t(language, "home.lists")} hint={link(t(language, "nav.lists"), "lists")} accounts={listAccounts} es={es} onOpen={openList} />,
    list: () =>
      home.list && listAccounts.includes(home.list.account) && (
        <OneList key={`${home.list.account}:${home.list.id}`} open={{ accountId: home.list.account, id: home.list.id }} rowProps={rowProps} label={t(language, "home.seeList")} onOpen={openList} />
      ),
  };
  const shownRows = home.blocks.filter((block) => block.on && HOME_ROWS.some((id) => id === block.id));

  const customise = (
    <Button size="sm" variant={editing ? "primary" : undefined} icon={editing ? undefined : SlidersHorizontal} onClick={() => setEditing(!editing)}>
      {t(language, editing ? "welcome.done" : "home.customise")}
    </Button>
  );

  return (
    <div ref={preview ? undefined : remember} className="home">
      <div className="home-top">
        <p>{t(language, editing ? "home.editHint" : "home.subtitle")}</p>
        {customise}
      </div>
      {editing ? (
        <div className="home-editor"><HomeEditor language={language} /></div>
      ) : (
        <>
          {shownCards.length > 0 && (
            <div className="home-cards">
              {shownCards.map(({ id }) => (
                <section key={id} data-home={id}>
                  <h2>{t(language, `home.${id}`)}</h2>
                  {cards[id]?.()}
                  {id === "downloads" && active.length > LINES && link(t(language, "home.moreDownloads", { count: active.length - LINES }), "downloads")}
                  {id === "requests" && mine.length > LINES && link(t(language, "home.allRequests"), "peticiones")}
                </section>
              ))}
            </div>
          )}
          {shownRows.map(({ id }) => <div key={id} data-home={id}>{rows[id]?.()}</div>)}
          {shownCards.length + shownRows.length === 0 && (
            <TransferEmpty
              icon={House}
              title={t(language, "home.emptyTitle")}
              body={t(language, "home.emptyText")}
              action={<Button variant="primary" onClick={() => setEditing(true)}>{t(language, "home.customise")}</Button>}
            />
          )}
          {isMobile && <div className="home-end" />}
        </>
      )}
      {!preview && dialogs}
    </div>
  );
}

/** A title of the library, with the day it arrived. */
function LibraryPoster({ item, language, today, episodes, onOpen }: {
  item: MediaItem;
  language: AppLanguage;
  today: string;
  episodes: boolean;
  onOpen: (item: MediaItem) => void;
}) {
  const { posterSize, posterInfo } = usePrefs();
  const isMobile = useIsMobile();
  const width = usePosterRowWidth();
  const added = getAddedTimestamp(item);
  const when = item.indexed_at ? relativeDay(todayIso(new Date(added)), today, language === "es") : null;
  return (
    <div
      className="home-poster"
      role="button"
      tabIndex={0}
      style={{ width }}
      onClick={() => onOpen(item)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onOpen(item);
      }}
    >
      <MediaCard
        item={item}
        language={language}
        hideEpisodeBadge={!episodes}
        disableQuickAction
        compact={isMobile || posterSize === "small"}
        large={posterSize === "large"}
        info={posterInfo}
        onDownload={nothing}
      />
      {when && <small>{when}</small>}
    </div>
  );
}

function ForYou({ title, extra, rowProps }: { title: string; extra: string | null; rowProps: RowProps }) {
  const recs = useRecommendations("all", null, extra);
  const found = useMemo(() => forYou(recs.rows), [recs.rows]);
  return (
    <DiscoverRow
      title={title}
      query={{ kind: "library", mediaType: "all" }}
      preloaded={{ items: found, loading: recs.loading, error: "", retry: noRetry }}
      {...rowProps}
    />
  );
}

function OneList({ open, rowProps, label, onOpen }: { open: OpenList; rowProps: RowProps; label: string; onOpen: (open: OpenList) => void }) {
  const { value: list } = useList(open.accountId, open.id);
  const items = useMemo(
    () =>
      (list?.items ?? []).map((i): DiscoverItem => ({
        id: i.tmdb_id,
        media_type: i.media_type,
        title: i.title,
        poster_path: i.poster_path,
        release_date: i.year ? `${i.year}-01-01` : null,
        genres: i.genres,
      })),
    [list],
  );
  if (!list) return null;
  return (
    <DiscoverRow
      title={list.name}
      hint={<button type="button" className="home-link" onClick={() => onOpen(open)}>{label}<ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" /></button>}
      query={{ kind: "library", mediaType: "all" }}
      preloaded={{ items, loading: false, error: "", retry: noRetry }}
      {...rowProps}
    />
  );
}

function GroupLists({ title, hint, accounts, es, onOpen }: { title: string; hint: ReactNode; accounts: number[]; es: boolean; onOpen: (open: OpenList) => void }) {
  const { value: lists } = useAllLists(accounts);
  if (!lists?.length) return null;
  return (
    <PosterRow title={title} hint={hint} es={es}>
      {lists.map(({ accountId, card }) => (
        <button key={`${accountId}:${card.id}`} type="button" className="home-list" onClick={() => onOpen({ accountId, id: card.id })}>
          <span className="lists-collage" aria-hidden="true">
            {Array.from({ length: 4 }, (_, i) => {
              const poster = posterUrl(card.posters[i]);
              return poster ? <img key={i} src={poster} alt="" loading="lazy" /> : <span key={i} />;
            })}
          </span>
          <span className="home-list-text">
            <strong>{card.name}</strong>
            <small>{describeList(card, es)}</small>
          </span>
        </button>
      ))}
    </PosterRow>
  );
}
