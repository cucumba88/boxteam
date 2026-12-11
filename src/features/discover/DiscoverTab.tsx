import { useCallback, useMemo, useState } from "react";
import { CalendarClock, Clapperboard, Flame, Star, Tv2 } from "lucide-react";
import PlatformLogo from "../../components/PlatformLogo";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { PROVIDER_BY_ID } from "../../utils/providers";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PeticionAskModal from "../peticiones/PeticionAskModal";
import { usePeticiones } from "../peticiones/usePeticiones";
import type { UseWatchlistReturn } from "../watchlist/useWatchlist";
import DiscoverDetailSheet from "./DiscoverDetailSheet";
import DiscoverHero from "./DiscoverHero";
import DiscoverRow from "./DiscoverRow";
import { buildIndex, statusOf, yearOf } from "./discoverState";
import { DISCOVER_PLATFORMS, TMDB_LOGO, type DiscoverItem, type DiscoverMediaType } from "./types";
import { useDiscoverProviders, useDiscoverRow } from "./useDiscoverRow";

const MEDIA_PREF_KEY = "boxteam.discover.media";

function readMediaPref(): DiscoverMediaType {
  try {
    return localStorage.getItem(MEDIA_PREF_KEY) === "tv" ? "tv" : "movie";
  } catch {
    return "movie";
  }
}

interface DiscoverTabProps {
  language: AppLanguage;
  /** `mediaKey()` of every matched title in the library. */
  libraryKeys: Set<string>;
  watchlist: UseWatchlistReturn;
  /** A request server is linked, so titles can be asked for. */
  peticionesConnected: boolean;
  onOpenInLibrary: (item: DiscoverItem) => void;
  onOpenPeticionesSettings: () => void;
}

/** Plex-style "Descubrir": what's trending, what's coming and what each
 *  streaming platform has, marked with what's already in the library. */
export default function DiscoverTab({
  language,
  libraryKeys,
  watchlist,
  peticionesConnected,
  onOpenInLibrary,
  onOpenPeticionesSettings,
}: DiscoverTabProps) {
  const es = language === "es";
  const isMobile = useIsMobile();
  const [media, setMedia] = useState<DiscoverMediaType>(readMediaPref);
  const [trendWindow, setTrendWindow] = useState<"trending_day" | "trending_week">("trending_day");
  const [openItem, setOpenItem] = useState<DiscoverItem | null>(null);
  const [asking, setAsking] = useState<DiscoverItem | null>(null);
  const peticiones = usePeticiones("all", peticionesConnected);
  const hero = useDiscoverRow({ kind: "trending_day", mediaType: media }, true);
  const tmdbProviders = useDiscoverProviders();

  const index = useMemo(
    () => buildIndex(libraryKeys, peticionesConnected ? peticiones.requests : [], watchlist.items),
    [libraryKeys, peticionesConnected, peticiones.requests, watchlist.items],
  );

  const pickMedia = (next: DiscoverMediaType) => {
    setMedia(next);
    try {
      localStorage.setItem(MEDIA_PREF_KEY, next);
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  };

  const heroItem = hero.items.find((i) => i.backdrop_path) ?? hero.items[0] ?? null;
  const pad = isMobile ? 14 : 24;

  const follow = useCallback(
    async (item: DiscoverItem) => {
      await watchlist.add({
        tmdb_id: item.id,
        tmdb_type: item.media_type,
        title: item.title,
        poster: item.poster_path ?? undefined,
        overview: item.overview ?? undefined,
        release_date: item.release_date ?? undefined,
        year: yearOf(item.release_date) ?? undefined,
        scope: "all",
        auto_download: false,
      });
    },
    [watchlist],
  );

  // The sheet shows the change itself (button + badge): no toast, which on
  // a phone would cover the sheet's buttons.
  const unfollow = useCallback(
    async (watchlistId: number) => {
      await watchlist.remove(watchlistId);
    },
    [watchlist],
  );

  const segment = (value: DiscoverMediaType, label: string, Icon: typeof Clapperboard) => {
    const active = media === value;
    return (
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={() => pickMedia(value)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          border: "none",
          borderRadius: "var(--radius-full)",
          padding: isMobile ? "7px 14px" : "7px 16px",
          fontSize: 13.5,
          fontWeight: 650,
          cursor: "pointer",
          background: active ? "var(--color-primary)" : "transparent",
          color: active ? "#fff" : "var(--color-text-muted)",
          transition: "background 0.15s ease, color 0.15s ease",
        }}
      >
        <Icon size={15} aria-hidden="true" />
        {label}
      </button>
    );
  };

  const windowChip = (value: "trending_day" | "trending_week", label: string) => {
    const active = trendWindow === value;
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={() => setTrendWindow(value)}
        style={{
          border: "1px solid var(--color-border)",
          borderRadius: "var(--radius-full)",
          padding: "3px 10px",
          fontSize: 12,
          fontWeight: 600,
          cursor: "pointer",
          background: active ? "var(--color-surface-2)" : "transparent",
          color: active ? "var(--color-text)" : "var(--color-text-muted)",
          transition: "background 0.15s ease, color 0.15s ease",
        }}
      >
        {label}
      </button>
    );
  };

  const openStatus = openItem ? statusOf(openItem, index) : null;

  return (
    // The section area doesn't scroll by itself: like the other tabs,
    // Descubrir is its own vertical scroller.
    <div
      data-testid="discover-scroller"
      style={{
        height: "100%",
        overflowY: "auto",
        overscrollBehavior: "contain",
        padding: `${isMobile ? 12 : 20}px 0 ${isMobile ? 96 : 40}px`,
        minWidth: 0,
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          padding: `0 ${pad}px`,
          marginBottom: isMobile ? 14 : 20,
        }}
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--color-text-muted)", maxWidth: 520 }}>
          {es
            ? "Tendencias, estrenos y lo que hay en cada plataforma. Lo que ya tienes en el FTP lleva la marca verde."
            : "Trending titles, upcoming releases and what each platform has. Green means it's already on the FTP."}
        </p>
        <div
          role="tablist"
          aria-label={es ? "Tipo de contenido" : "Content type"}
          style={{
            display: "inline-flex",
            gap: 2,
            padding: 3,
            borderRadius: "var(--radius-full)",
            background: "var(--color-surface)",
            border: "1px solid var(--color-border)",
          }}
        >
          {segment("movie", es ? "Películas" : "Movies", Clapperboard)}
          {segment("tv", es ? "Series" : "Series", Tv2)}
        </div>
      </div>

      <DiscoverHero
        item={heroItem}
        status={heroItem ? statusOf(heroItem, index) : null}
        loading={hero.loading}
        es={es}
        isMobile={isMobile}
        onOpen={setOpenItem}
      />

      <DiscoverRow
        title={
          <>
            <Flame size={18} color="var(--color-warning)" aria-hidden="true" />
            {es ? "Tendencias" : "Trending"}
          </>
        }
        extra={
          <div style={{ display: "inline-flex", gap: 6 }}>
            {windowChip("trending_day", es ? "Hoy" : "Today")}
            {windowChip("trending_week", es ? "Esta semana" : "This week")}
          </div>
        }
        query={{ kind: trendWindow, mediaType: media }}
        index={index}
        es={es}
        isMobile={isMobile}
        onOpen={setOpenItem}
      />

      <DiscoverRow
        title={
          <>
            <CalendarClock size={18} color="var(--color-teal)" aria-hidden="true" />
            {es ? "Próximos estrenos" : "Coming soon"}
          </>
        }
        query={{ kind: "upcoming", mediaType: media }}
        index={index}
        es={es}
        isMobile={isMobile}
        showDate
        onOpen={setOpenItem}
      />

      {DISCOVER_PLATFORMS.map((id) => {
        const builtIn = PROVIDER_BY_ID.get(id);
        const tmdb = tmdbProviders.get(id);
        const name = tmdb?.provider_name ?? builtIn?.name;
        if (!name) return null;
        return (
          <DiscoverRow
            key={id}
            title={
              <>
                {tmdb?.logo_path ? (
                  <img
                    src={`${TMDB_LOGO}${tmdb.logo_path}`}
                    alt=""
                    width={28}
                    height={28}
                    style={{ borderRadius: "var(--radius)", display: "block", flexShrink: 0 }}
                  />
                ) : (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 28,
                      height: 28,
                      borderRadius: "var(--radius)",
                      background: "var(--color-surface-2)",
                      color: "var(--color-text)",
                    }}
                  >
                    <PlatformLogo providerId={id} size={15} />
                  </span>
                )}
                {es ? `En ${name}` : `On ${name}`}
              </>
            }
            query={{ kind: "provider", mediaType: media, provider: id }}
            index={index}
            es={es}
            isMobile={isMobile}
            onOpen={setOpenItem}
          />
        );
      })}

      <DiscoverRow
        title={
          <>
            <Star size={18} color="var(--color-warning)" aria-hidden="true" />
            {es ? "Las mejor valoradas" : "Top rated"}
          </>
        }
        query={{ kind: "top_rated", mediaType: media }}
        index={index}
        es={es}
        isMobile={isMobile}
        onOpen={setOpenItem}
      />

      <p style={{ margin: 0, padding: `0 ${pad}px`, fontSize: 11.5, color: "var(--color-text-muted)" }}>
        {es
          ? "Datos de TMDB. La disponibilidad por plataforma es la de España."
          : "Data from TMDB. Platform availability is for Spain."}
      </p>

      {openItem && openStatus && (
        <DiscoverDetailSheet
          item={openItem}
          status={openStatus}
          es={es}
          canRequest={peticionesConnected}
          onClose={() => setOpenItem(null)}
          onOpenInLibrary={(item) => {
            setOpenItem(null);
            onOpenInLibrary(item);
          }}
          onRequest={(item) => {
            setOpenItem(null);
            setAsking(item);
          }}
          onOpenPeticionesSettings={() => {
            setOpenItem(null);
            onOpenPeticionesSettings();
          }}
          onFollow={follow}
          onUnfollow={unfollow}
        />
      )}

      {asking && (
        <PeticionAskModal
          language={language}
          search={peticiones.search}
          seasons={peticiones.seasons}
          onAsk={peticiones.ask}
          initial={{
            id: asking.id,
            title: asking.title,
            release_date: asking.release_date ?? undefined,
            poster_path: asking.poster_path ?? undefined,
            vote_average: asking.vote_average ?? undefined,
            media_type: asking.media_type,
          }}
          onDone={(result) => {
            pushToast({
              kind: "success",
              title:
                result.outcome === "created"
                  ? es ? "Petición enviada" : "Request sent"
                  : es ? "Voto añadido" : "Vote added",
              subject: result.request.title,
            });
          }}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}
