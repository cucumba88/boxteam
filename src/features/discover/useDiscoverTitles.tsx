import { useCallback, useMemo, useState } from "react";
import { pushToast } from "../../components/Toaster";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PeticionAskModal from "../peticiones/PeticionAskModal";
import type { UsePeticionesReturn } from "../peticiones/usePeticiones";
import type { UseWatchlistReturn } from "../watchlist/useWatchlist";
import type { QuickAction } from "./DiscoverCard";
import DiscoverDetailSheet from "./DiscoverDetailSheet";
import { buildIndex, statusOf, todayIso, yearOf } from "./discoverState";
import type { DiscoverItem } from "./types";
import { useDiscoverProviders } from "./useDiscoverRow";

interface Options {
  language: AppLanguage;
  /** `mediaKey()` of every matched title in the library. */
  libraryKeys: Set<string>;
  watchlist: UseWatchlistReturn;
  peticiones: UsePeticionesReturn;
  /** FTP accounts whose request server the user is signed in to. */
  peticionesAccounts: number[];
  onOpenInLibrary: (item: DiscoverItem) => void;
  onOpenPeticionesSettings: () => void;
}

/** What a TMDB title does when pressed, wherever its poster is: the sheet,
 *  follow, ask for it. `rowProps` go to every row; `dialogs`, on the page. */
export function useDiscoverTitles({ language, libraryKeys, watchlist, peticiones, peticionesAccounts, onOpenInLibrary, onOpenPeticionesSettings }: Options) {
  const es = language === "es";
  const [openItem, setOpenItem] = useState<DiscoverItem | null>(null);
  const [asking, setAsking] = useState<DiscoverItem | null>(null);
  const today = useMemo(() => todayIso(), []);
  const peticionesConnected = peticionesAccounts.length > 0;
  const providers = useDiscoverProviders();

  const index = useMemo(
    () => buildIndex(libraryKeys, peticionesConnected ? peticiones.requests : [], watchlist.items),
    [libraryKeys, peticionesConnected, peticiones.requests, watchlist.items],
  );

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
      else if (action === "request") setAsking(item);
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
    [es, follow, onOpenInLibrary],
  );

  const rowProps = { index, today, es, canRequest: peticionesConnected, providers, onOpen: setOpenItem, onQuickAction: quickAction };
  const openStatus = openItem ? statusOf(openItem, index) : null;

  const dialogs = (
    <>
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
          accounts={peticionesAccounts}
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
                  : result.outcome === "waiting"
                    ? es ? "Enviada para que la aprueben" : "Sent for approval"
                  : result.outcome === "updated"
                    ? es ? "Cambios guardados" : "Changes saved"
                    : es ? "Voto añadido" : "Vote added",
              subject: result.request.title,
            });
          }}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );

  return { rowProps, dialogs };
}
