import { useCallback, useEffect, useMemo, useState } from "react";
import { Bookmark, ChevronDown, Film, Plus, Search, ThumbsUp, Tv } from "lucide-react";
import { pushToast } from "../../components/Toaster";
import Button from "../../components/ui/Button";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PeticionAskModal from "../peticiones/PeticionAskModal";
import { errorMessage } from "../peticiones/types";
import { usePeticiones } from "../peticiones/usePeticiones";
import type { UseWatchlistReturn } from "../watchlist/useWatchlist";
import { plexOffer, type PlexTitle } from "./types";
import { usePlexStatus, usePlexTitles } from "./usePlex";
import "./plex.css";

const TMDB_IMG = "https://image.tmdb.org/t/p/w154";
const HINT_KEY = "boxteam.plex.hintHidden";
const NO_ACCOUNTS: number[] = [];

function hintHidden(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

/** On top of Seguimiento: what the person added to their Plex list and what
 *  BoxTeam can do about it. Nothing when there is nothing to choose. */
export default function PlexInbox({
  language,
  watchlist,
  accounts,
  onOpenAdd,
  onOpenSettings,
  settled,
  onSettled,
}: {
  language: AppLanguage;
  watchlist: UseWatchlistReturn;
  /** FTP accounts to ask through. */
  accounts: number[];
  onOpenAdd?: () => void;
  onOpenSettings: () => void;
  /** Drawn only then, together with the list below, so it pushes nothing. */
  settled: boolean;
  onSettled: () => void;
}) {
  const es = language === "es";
  const status = usePlexStatus();
  const { refresh } = watchlist;
  const onChange = useCallback(() => void refresh(), [refresh]);
  const { titles, loaded, answer, missingSeason } = usePlexTitles(onChange);
  const known = loaded && status !== null;
  useEffect(() => {
    if (settled) return;
    if (known) return onSettled();
    // Plex must not keep the list waiting.
    const timer = window.setTimeout(onSettled, 2500);
    return () => window.clearTimeout(timer);
  }, [known, settled, onSettled]);
  const missing = titles.some((t) => !t.has && t.tmdb_id != null);
  const peticiones = usePeticiones(missing ? accounts : NO_ACCOUNTS);
  const [busy, setBusy] = useState<number | "all" | null>(null);
  const [asking, setAsking] = useState<{ title: PlexTitle; season: number | null } | null>(null);
  const [showFirst, setShowFirst] = useState(false);
  const [hidden, setHidden] = useState(hintHidden);
  const [fresh, first] = useMemo(() => [titles.filter((t) => !t.first), titles.filter((t) => t.first)], [titles]);

  const run = async (key: number | "all", work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
    } catch (e) {
      pushToast({ kind: "error", title: es ? "No se ha podido hacer" : "That didn't work", subject: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const follow = (t: PlexTitle) =>
    run(t.id, async () => {
      if (t.tmdb_id == null) return;
      // Left for the person because it couldn't be done by itself: following
      // it here still downloads what they asked to download.
      const download = status?.mode === "auto" && status.auto_download === true && !t.first;
      if (!t.followed) {
        await watchlist.add({
          tmdb_id: t.tmdb_id,
          tmdb_type: t.media_type,
          title: t.title,
          poster: t.poster ?? undefined,
          year: t.year ?? undefined,
          scope: download && t.media_type === "tv" ? "latest" : "all",
          auto_download: download,
          ...(download && status?.profile_id != null ? { profile_id: status.profile_id } : {}),
        });
      }
      await answer(t.id);
    });

  const ask = (t: PlexTitle) =>
    run(t.id, async () => {
      const season = t.media_type === "tv" && t.tmdb_id != null ? await missingSeason(t.tmdb_id) : null;
      setAsking({ title: t, season });
    });

  const card = (t: PlexTitle) => {
    const offer = plexOffer(t, accounts.length > 0, peticiones.requests, language);
    const Kind = t.media_type === "tv" ? Tv : Film;
    return (
      <li key={t.id} className="plex-card" data-plex-title={t.id}>
        {t.poster ? (
          <img src={`${TMDB_IMG}${t.poster}`} alt="" loading="lazy" className="plex-poster" />
        ) : (
          <span className="plex-poster plex-poster--none" aria-hidden="true">
            <Kind size={20} />
          </span>
        )}
        <div className="plex-card-body">
          <span className="plex-title">
            {t.title}
            {t.year != null && <span className="plex-sub"> {t.year}</span>}
          </span>
          <span className="plex-sub">{offer.text}</span>
          <div className="plex-row">
            {offer.action === "follow" && (
              <Button size="sm" icon={Bookmark} disabled={busy != null} onClick={() => void follow(t)}>
                {es ? "Seguir" : "Follow"}
              </Button>
            )}
            {offer.action === "ask" && (
              <Button size="sm" icon={Plus} disabled={busy != null} onClick={() => void ask(t)}>
                {es ? "Pedir" : "Request"}
              </Button>
            )}
            {offer.action === "vote" && (
              <Button size="sm" icon={ThumbsUp} disabled={busy != null} onClick={() => void ask(t)}>
                {es ? "Votar" : "Vote"}
              </Button>
            )}
            {offer.action === "search" && (accounts.length > 0 || onOpenAdd) && (
              <Button
                size="sm"
                icon={Search}
                onClick={() => (accounts.length > 0 ? setAsking({ title: t, season: null }) : onOpenAdd?.())}
              >
                {es ? "Buscar" : "Search"}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={busy != null} onClick={() => void run(t.id, () => answer(t.id))}>
              {offer.action === "none" ? (es ? "Vale" : "OK") : es ? "Ahora no" : "Not now"}
            </Button>
          </div>
        </div>
      </li>
    );
  };

  if (!settled) return null;
  if (status && !status.connected) {
    if (hidden) return null;
    return (
      <div className="plex-hint">
        <span className="plex-text">
          {es
            ? "¿Guardas títulos en tu lista de Plex? Conéctala y los sigues o los pides desde aquí."
            : "Do you keep titles in your Plex watchlist? Connect it and follow or request them from here."}
        </span>
        <div className="plex-row">
          <Button size="sm" onClick={onOpenSettings}>
            {es ? "Conectar Plex" : "Connect Plex"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setHidden(true);
              try {
                localStorage.setItem(HINT_KEY, "1");
              } catch {
                /* storage off */
              }
            }}
          >
            {es ? "No, gracias" : "No, thanks"}
          </Button>
        </div>
      </div>
    );
  }

  if (titles.length === 0) return null;

  return (
    <section className="plex-inbox" aria-labelledby="plex-inbox-title">
      <h2 id="plex-inbox-title" className="plex-heading">
        {es ? "De tu lista de Plex" : "From your Plex watchlist"}
      </h2>
      {fresh.length > 0 && <ul className="plex-cards">{fresh.map(card)}</ul>}
      {first.length > 0 && (
        <>
          <div className="plex-row">
            <button type="button" className="plex-more" aria-expanded={showFirst} onClick={() => setShowFirst((v) => !v)}>
              <ChevronDown size={15} aria-hidden="true" className={showFirst ? "is-open" : undefined} />
              {es ? `Lo que ya tenías en tu lista (${first.length})` : `Already in your list (${first.length})`}
            </button>
            <Button size="sm" variant="ghost" disabled={busy != null} onClick={() => void run("all", () => answer())}>
              {es ? "Descartar todo" : "Dismiss all"}
            </Button>
          </div>
          {showFirst && <ul className="plex-cards">{first.map(card)}</ul>}
        </>
      )}
      {asking && (
        <PeticionAskModal
          language={language}
          search={peticiones.search}
          seasons={peticiones.seasons}
          accounts={accounts}
          onAsk={peticiones.ask}
          initial={
            asking.title.tmdb_id == null
              ? undefined
              : {
                  id: asking.title.tmdb_id,
                  title: asking.title.title,
                  release_date: asking.title.year != null ? `${asking.title.year}-01-01` : undefined,
                  poster_path: asking.title.poster ?? undefined,
                  media_type: asking.title.media_type,
                }
          }
          initialSeason={asking.season ?? undefined}
          initialSearch={asking.title.tmdb_id == null ? { query: asking.title.title, mediaType: asking.title.media_type } : undefined}
          onDone={(result) => {
            const id = asking.title.id;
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
            void run(id, () => answer(id));
          }}
          onClose={() => setAsking(null)}
        />
      )}
    </section>
  );
}
