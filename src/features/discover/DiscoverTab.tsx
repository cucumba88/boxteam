import { useCallback, useMemo, useState, type ReactNode } from "react";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { PROVIDER_BY_ID } from "../../utils/providers";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PeticionAskModal from "../peticiones/PeticionAskModal";
import { usePeticiones } from "../peticiones/usePeticiones";
import { usePeticionesProfiles } from "../peticiones/usePeticionesProfiles";
import { useWhenLinked } from "../peticiones/useWhenLinked";
import type { UseWatchlistReturn } from "../watchlist/useWatchlist";
import type { QuickAction } from "./DiscoverCard";
import DiscoverDetailSheet from "./DiscoverDetailSheet";
import DiscoverHero from "./DiscoverHero";
import DiscoverRow from "./DiscoverRow";
import PlatformBadge from "./PlatformBadge";
import { buildIndex, statusOf, todayIso, yearOf } from "./discoverState";
import { DISCOVER_PLATFORMS, type DiscoverItem, type DiscoverKind, type DiscoverMediaFilter } from "./types";
import { useDiscoverProviders, useDiscoverRow } from "./useDiscoverRow";

const MEDIA_PREF_KEY = "boxteam.discover.media";
const PLATFORM_PREF_KEY = "boxteam.discover.platform";

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string | null) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice just isn't remembered.
  }
}

function readMediaPref(): DiscoverMediaFilter {
  const v = readPref(MEDIA_PREF_KEY);
  return v === "movie" || v === "tv" ? v : "all";
}

function readPlatformPref(): number | null {
  const v = Number(readPref(PLATFORM_PREF_KEY));
  return DISCOVER_PLATFORMS.includes(v) ? v : null;
}

interface DiscoverTabProps {
  language: AppLanguage;
  /** `mediaKey()` of every matched title in the library. */
  libraryKeys: Set<string>;
  watchlist: UseWatchlistReturn;
  /** A request server is linked, so titles can be asked for. */
  /** FTP accounts whose request server the user is signed in to. */
  peticionesAccounts: number[];
  onOpenInLibrary: (item: DiscoverItem) => void;
  onOpenPeticionesSettings: () => void;
}

/** "Descubrir": what's just come out, what's trending in Spain, what's
 *  coming and the best rated, for every platform or one, marked with what
 *  the user already has and with a one-tap action on each poster. */
export default function DiscoverTab({
  language,
  libraryKeys,
  watchlist,
  peticionesAccounts,
  onOpenInLibrary,
  onOpenPeticionesSettings,
}: DiscoverTabProps) {
  const es = language === "es";
  const isMobile = useIsMobile();
  const [media, setMedia] = useState<DiscoverMediaFilter>(readMediaPref);
  const [platform, setPlatform] = useState<number | null>(readPlatformPref);
  const [openItem, setOpenItem] = useState<DiscoverItem | null>(null);
  const [asking, setAsking] = useState<DiscoverItem | null>(null);
  const today = useMemo(() => todayIso(), []);
  const peticionesConnected = peticionesAccounts.length > 0;
  const peticiones = usePeticiones(peticionesAccounts);
  const { whenLinked, ready } = useWhenLinked(peticionesAccounts, usePeticionesProfiles(peticionesAccounts), es);
  const recent = useDiscoverRow({ kind: "recent", mediaType: media, provider: platform }, true);
  const tmdbProviders = useDiscoverProviders();

  const index = useMemo(
    () => buildIndex(libraryKeys, peticionesConnected ? peticiones.requests : [], watchlist.items),
    [libraryKeys, peticionesConnected, peticiones.requests, watchlist.items],
  );

  const pickMedia = (next: DiscoverMediaFilter) => {
    setMedia(next);
    writePref(MEDIA_PREF_KEY, next);
  };
  const pickPlatform = (next: number | null) => {
    setPlatform(next);
    writePref(PLATFORM_PREF_KEY, next == null ? null : String(next));
  };

  const heroItem = recent.items.find((i) => i.backdrop_path) ?? recent.items[0] ?? null;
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

  // The poster's round button. Stopping following needs a confirmation,
  // which lives in the sheet, so "following" opens it.
  const quickAction = useCallback(
    (item: DiscoverItem, action: QuickAction) => {
      if (action === "library") onOpenInLibrary(item);
      else if (action === "request") whenLinked(() => setAsking(item));
      else if (action === "following") setOpenItem(item);
      else {
        follow(item)
          .then(() =>
            pushToast({ kind: "success", title: es ? "Siguiendo" : "Following", subject: item.title }),
          )
          .catch(() =>
            pushToast({ kind: "error", title: es ? "No se ha podido seguir" : "Couldn't follow", subject: item.title }),
          );
      }
    },
    [es, follow, onOpenInLibrary, whenLinked],
  );

  const segment = (value: DiscoverMediaFilter, label: string) => {
    const active = media === value;
    return (
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={() => pickMedia(value)}
        style={{
          border: "none",
          borderRadius: "var(--radius-full)",
          padding: isMobile ? "6px 13px" : "7px 16px",
          fontSize: 13.5,
          fontWeight: 650,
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

  const chip = (id: number | null, label: string, icon?: ReactNode) => {
    const active = platform === id;
    return (
      <button
        key={id ?? "all"}
        type="button"
        aria-pressed={active}
        data-platform-chip={id ?? "all"}
        onClick={() => pickPlatform(id)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          flex: "0 0 auto",
          padding: icon ? "5px 14px 5px 6px" : "5px 16px",
          minHeight: 36,
          borderRadius: "var(--radius-full)",
          border: `1px solid ${active ? "var(--color-primary)" : "var(--color-border)"}`,
          background: active ? "color-mix(in srgb, var(--color-primary) 22%, var(--color-surface))" : "var(--color-surface)",
          color: active ? "var(--color-text)" : "var(--color-text-muted)",
          fontSize: 13.5,
          fontWeight: 650,
          cursor: "pointer",
          whiteSpace: "nowrap",
          transition: "background 0.15s ease, border-color 0.15s ease, color 0.15s ease",
        }}
      >
        {icon}
        {label}
      </button>
    );
  };

  const rows: { kind: DiscoverKind; title: string; hint: string }[] = [
    {
      kind: "recent",
      title: es ? "Recién estrenado" : "Just released",
      hint: es ? "Últimas semanas" : "Last few weeks",
    },
    {
      kind: "trending",
      title: platform == null ? (es ? "Tendencias en España" : "Trending in Spain") : es ? "Lo más popular" : "Most popular",
      hint: es ? "Lo más visto ahora" : "Most watched now",
    },
    {
      kind: "upcoming",
      title: es ? "Próximamente" : "Coming soon",
      hint: es ? "Síguelo y no te lo pierdas" : "Follow it so you don't miss it",
    },
    {
      kind: "top_rated",
      title: es ? "Mejor valoradas" : "Top rated",
      hint: platform == null ? (es ? "De todos los tiempos" : "All time") : es ? "Lo mejor de la plataforma" : "Best on this platform",
    },
  ];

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
          marginBottom: 12,
        }}
      >
        <p style={{ margin: 0, fontSize: 14, color: "var(--color-text-muted)" }}>
          {es ? "Lo nuevo y lo que llega a tus plataformas" : "What's new and what's coming to your platforms"}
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
          {segment("all", es ? "Todo" : "All")}
          {segment("movie", es ? "Películas" : "Movies")}
          {segment("tv", es ? "Series" : "Series")}
        </div>
      </div>

      <div
        role="group"
        aria-label={es ? "Plataforma" : "Platform"}
        className="discover-row-scroller"
        style={{
          display: "flex",
          gap: 8,
          overflowX: "auto",
          scrollbarWidth: "none",
          padding: `2px ${pad}px 4px`,
          marginBottom: isMobile ? 16 : 22,
        }}
      >
        {chip(null, es ? "Todas" : "All")}
        {DISCOVER_PLATFORMS.map((id) => {
          const name = tmdbProviders.get(id)?.provider_name ?? PROVIDER_BY_ID.get(id)?.name;
          if (!name) return null;
          return chip(id, name, <PlatformBadge providerId={id} providers={tmdbProviders} size={24} />);
        })}
      </div>

      <DiscoverHero
        item={heroItem}
        status={heroItem ? statusOf(heroItem, index) : null}
        loading={recent.loading}
        today={today}
        es={es}
        isMobile={isMobile}
        canRequest={peticionesConnected}
        providers={tmdbProviders}
        onOpen={setOpenItem}
        onQuickAction={quickAction}
      />

      {rows.map((row) => (
        <DiscoverRow
          key={row.kind}
          title={row.title}
          hint={isMobile ? undefined : row.hint}
          query={{ kind: row.kind, mediaType: media, provider: platform }}
          preloaded={row.kind === "recent" ? recent : undefined}
          index={index}
          today={today}
          es={es}
          isMobile={isMobile}
          canRequest={peticionesConnected}
          providers={tmdbProviders}
          onOpen={setOpenItem}
          onQuickAction={quickAction}
        />
      ))}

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
            whenLinked(() => setAsking(item));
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
          accounts={ready}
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
                  : result.outcome === "updated"
                    ? es ? "Cambios guardados" : "Changes saved"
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
