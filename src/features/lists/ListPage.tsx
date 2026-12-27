import LoadFailed from "../../components/LoadFailed";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronLeft, ChevronRight, Download, Inbox, ListPlus, MoreHorizontal, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { pushToast } from "../../components/Toaster";
import { call } from "../../lib/transport";
import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { errorMessage, type Peticion } from "../peticiones/types";
import { SkeletonRows } from "../../components/Skeletons";
import { TransferEmpty } from "../transfers/TransferUI";
import { AddTitles, ListForm, Poster } from "./ListDialogs";
import { People } from "./People";
import Podium, { votesText } from "./Podium";
import { describeList, itemState, placeOf, podium, type ItemState, type ListItem, type SharedList } from "./types";
import { useList } from "./useLists";

type Asking = "share" | "delete" | null;

const STATE: Record<ItemState, { es: string; en: string }> = {
  downloaded: { es: "Descargada", en: "Downloaded" },
  ftp: { es: "En el FTP", en: "On the FTP" },
  requested: { es: "Pedida, aún no está en el FTP", en: "Requested, not on the FTP yet" },
  missing: { es: "No está en el FTP", en: "Not on the FTP" },
};

export default function ListPage({
  language,
  accountId,
  id,
  telegram,
  library,
  downloaded,
  requests,
  onBack,
  onOpenTitle,
  onAsk,
}: {
  language: AppLanguage;
  accountId: number;
  id: number;
  /** It can be shared in the group. */
  telegram: boolean;
  library: Set<string>;
  downloaded: Set<string>;
  requests: Peticion[];
  onBack: () => void;
  onOpenTitle: (tmdbId: number, mediaType: "movie" | "tv") => void;
  onAsk: (item: ListItem) => void;
}) {
  const es = language === "es";
  const { value: list, error, put, refresh } = useList(accountId, id);
  const [dialog, setDialog] = useState<"add" | "edit" | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [menu, setMenu] = useState(false);
  /** Taking titles off, instead of voting. */
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  /** Every change answers with the list as it is now. */
  const change = async (command: string, args: Record<string, unknown>) => put(await call<SharedList>(command, { accountId, id, ...args }));
  const run = async (command: string, args: Record<string, unknown>) => {
    setBusy(true);
    try {
      await change(command, args);
    } catch (e) {
      pushToast({ kind: "error", title: es ? "No se ha podido guardar" : "Could not save", subject: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    setFailed("");
    try {
      if (asking === "delete") {
        await call<void>("delete_list", { accountId, id });
        onBack();
        return;
      }
      await change("share_list", {});
      pushToast({ kind: "success", title: es ? "Compartida en Telegram" : "Shared on Telegram", subject: list?.name ?? "" });
      setAsking(null);
    } catch (e) {
      setFailed(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <button type="button" className="lists-back" onClick={onBack}>
      <ChevronLeft size={16} aria-hidden="true" />
      {es ? "Listas" : "Lists"}
    </button>
  );
  if (!list) {
    return (
      <>
        {back}
        {error && <LoadFailed language={language} detail={error} onRetry={() => void refresh()} />}
        {!error && <SkeletonRows label={es ? "Cargando la lista…" : "Loading the list…"} />}
      </>
    );
  }

  const canShare = telegram && !list.closed && list.items.length > 0 && (!list.shared || list.can_manage);
  const shareLabel = list.shared ? (es ? "Volver a compartir" : "Share again") : es ? "Compartir en Telegram" : "Share on Telegram";
  const canRemove = !list.closed && list.items.some((i) => i.can_remove);
  const winners = list.closed ? podium(list.items) : [];
  const rest = list.items.filter((i) => !winners.includes(i));
  const stateOf = (item: ListItem) => itemState(item, library, downloaded, requests);
  const openItem = (item: ListItem) => {
    const state = stateOf(item);
    if (state === "downloaded" || state === "ftp") onOpenTitle(item.tmdb_id, item.media_type);
    else onAsk(item);
  };
  const pick = (what: () => void) => () => {
    setMenu(false);
    what();
  };

  return (
    <>
      {back}
      <header className="lists-head">
        <div>
          <h2>{list.name}</h2>
          <p>{describeList({ ...list, titles: list.items.length, votes: list.items.reduce((n, i) => n + i.votes, 0) }, es)}</p>
        </div>
        <div className="lists-actions">
          {removing ? (
            <Button variant="primary" icon={Check} onClick={() => setRemoving(false)}>
              {es ? "Hecho" : "Done"}
            </Button>
          ) : (
            <>
              {canShare && (
                <Button icon={Send} aria-label={shareLabel} onClick={() => setAsking("share")}>
                  <span className="lists-share">{shareLabel}</span>
                </Button>
              )}
              {!list.closed && (
                <Button variant="primary" icon={Plus} onClick={() => setDialog("add")}>
                  {es ? "Añadir título" : "Add title"}
                </Button>
              )}
              {(list.can_manage || canRemove) && (
                <div className="lists-menu" ref={menuRef}>
                  <IconButton icon={MoreHorizontal} label={es ? "Más opciones" : "More options"} aria-expanded={menu} onClick={() => setMenu(!menu)} />
                  {menu && (
                    <div role="menu">
                      {list.can_manage && (
                        <button type="button" role="menuitem" onClick={pick(() => setDialog("edit"))}>
                          <Pencil size={15} aria-hidden="true" />
                          {es ? "Editar nombre y fecha" : "Edit name and date"}
                        </button>
                      )}
                      {canRemove && (
                        <button type="button" role="menuitem" onClick={pick(() => setRemoving(true))}>
                          <X size={15} aria-hidden="true" />
                          {es ? "Quitar títulos" : "Remove titles"}
                        </button>
                      )}
                      {list.can_manage && (
                        <button type="button" role="menuitem" data-danger onClick={pick(() => setAsking("delete"))}>
                          <Trash2 size={15} aria-hidden="true" />
                          {es ? "Borrar la lista" : "Delete list"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="lists-note">
          {error}
        </p>
      )}

      {list.items.length === 0 ? (
        <TransferEmpty
          icon={ListPlus}
          title={es ? "Todavía no hay títulos" : "No titles yet"}
          body={
            es
              ? "Añade el primero. Vale cualquier película o serie, esté o no en el FTP."
              : "Add the first one. Any movie or series will do, on the FTP or not."
          }
        />
      ) : (
        <>
          {winners.length > 0 && <Podium language={language} items={winners} all={list.items} onOpen={openItem} />}
          <ol className="lists-rows">
            {rest.map((item, n) => {
              const state = stateOf(item);
              const onFtp = state === "downloaded" || state === "ftp";
              const act = () => openItem(item);
              const about = [item.year, ...item.genres.slice(0, 2).map((g) => (GENRE_MAP[g] ? t(language, GENRE_MAP[g] as never) : null))];
              return (
                <li key={item.id}>
                  <span className="lists-number" aria-hidden="true">
                    {winners.length > 0 ? placeOf(list.items, item.votes) : n + 1}
                  </span>
                  <button type="button" className="lists-title" onClick={act}>
                    <Poster path={item.poster_path} />
                    <span>
                      <strong>{item.title}</strong>
                      <small className="lists-about">{about.filter(Boolean).join(", ")}</small>
                      <small data-state={state}>
                        {state === "downloaded" && <Check size={13} aria-hidden="true" />}
                        {es ? STATE[state].es : STATE[state].en}
                      </small>
                    </span>
                  </button>
                  <People names={item.voters} label={es ? "Han votado" : "Voted by"} />
                  {removing ? (
                    item.can_remove && (
                      <IconButton
                        icon={X}
                        variant="danger"
                        disabled={busy}
                        label={`${es ? "Quitar" : "Remove"}: ${item.title}`}
                        onClick={() => void run("remove_from_list", { item: item.id })}
                      />
                    )
                  ) : list.closed ? (
                    <span className="lists-votes">{votesText(item.votes, es)}</span>
                  ) : (
                    <button
                      type="button"
                      className="lists-vote"
                      aria-pressed={item.voted_by_me}
                      aria-label={es ? `Votar ${item.title}, ${item.votes} ${item.votes === 1 ? "voto" : "votos"}` : `Vote for ${item.title}, ${item.votes}`}
                      disabled={busy}
                      onClick={() => void run("vote_in_list", { item: item.id, yes: !item.voted_by_me })}
                    >
                      <ArrowUp size={15} strokeWidth={2.4} aria-hidden="true" />
                      {item.votes}
                    </button>
                  )}
                  <Button
                    className="lists-act"
                    icon={state === "downloaded" ? ChevronRight : onFtp ? Download : Inbox}
                    aria-label={`${state === "downloaded" ? (es ? "Abrir" : "Open") : onFtp ? (es ? "Descargar" : "Download") : es ? "Pedir" : "Request"}: ${item.title}`}
                    onClick={act}
                  >
                    {state === "downloaded" ? (es ? "Abrir" : "Open") : onFtp ? (es ? "Descargar" : "Download") : es ? "Pedir" : "Request"}
                  </Button>
                </li>
              );
            })}
          </ol>
        </>
      )}

      {dialog === "add" && (
        <AddTitles es={es} list={list} onAdd={(mediaType, tmdbId) => change("add_to_list", { mediaType, tmdbId })} onClose={() => setDialog(null)} />
      )}
      {dialog === "edit" && (
        <ListForm es={es} list={list} onSave={(name, until) => change("edit_list", { name, until })} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        open={asking != null}
        tone={asking === "delete" ? "danger" : "primary"}
        title={asking === "delete" ? (es ? "¿Borrar la lista?" : "Delete the list?") : es ? "¿Compartirla en el grupo?" : "Share it in the group?"}
        description={
          asking === "delete"
            ? es
              ? `«${list.name}» se borrará para todo el grupo, con sus votos. Su mensaje de Telegram también.`
              : `"${list.name}" will be deleted for the whole group, with its votes and its Telegram message.`
            : es
              ? `El bot publicará un mensaje con los cinco más votados y botones para votar.${list.shared ? " El mensaje anterior se borra." : " Se actualiza solo con cada voto."}`
              : `The bot will post the five most voted, with buttons to vote.${list.shared ? " The previous message is deleted." : " It updates itself with every vote."}`
        }
        confirmLabel={asking === "delete" ? (es ? "Borrar" : "Delete") : es ? "Compartir" : "Share"}
        busyLabel={asking === "delete" ? (es ? "Borrando…" : "Deleting…") : es ? "Compartiendo…" : "Sharing…"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        busy={busy}
        error={failed || null}
        onConfirm={() => void confirm()}
        onCancel={() => {
          setAsking(null);
          setFailed("");
        }}
      />
    </>
  );
}
