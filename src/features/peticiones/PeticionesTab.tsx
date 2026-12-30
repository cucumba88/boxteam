import { useKeptState, useScrollMemory } from "../../hooks/useScrollMemory";
import PullToRefresh from "../../components/PullToRefresh";
import LoadFailed from "../../components/LoadFailed";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownWideNarrow,
  CalendarDays,
  ChevronDown,
  Inbox,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings as SettingsIcon,
  ThumbsUp,
  X,
} from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import { SkeletonCards } from "../../components/Skeletons";
import Button from "../../components/ui/Button";
import Tooltips from "../../components/ui/Tooltips";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { TransferBody, TransferEmpty } from "../transfers/TransferUI";
import PeticionAskModal from "./PeticionAskModal";
import { usePeticiones } from "./usePeticiones";
import { useFtpAccounts } from "../accounts/accountsStore";
import { quietLink } from "./PeticionesLogin";
import { openTelegramLink } from "./telegramPrompt";
import { useTelegramLogin } from "./useTelegramLogin";
import { usePeticionesLinks } from "./usePeticionesAccount";
import { usePeticionAutodl } from "./autodl";
import PeticionApprovals from "./PeticionApprovals";
import { useIsHouseholdAdmin } from "./household";
import PeticionAutodlDialog from "./PeticionAutodlDialog";
import PeticionesAgenda from "./PeticionesAgenda";
import PeticionCard from "./PeticionCard";
import { useDiscoverProviders } from "../discover/useDiscoverRow";
import PeticionDetailDialog from "./PeticionDetailDialog";
import PeticionVoteDialog from "./PeticionVoteDialog";
import { rememberQuality } from "./WishFields";
import {
  byRelease,
  GUEST_WAITS,
  isGuest,
  isLastVote,
  isReleased,
  isStaffRole,
  linksToOffer,
  requestKey,
  tabRequests,
  type AskResult,
  type Peticion,
  type PeticionStatus,
  type PeticionesTabId,
  type PeticionesSort,
  type PeticionWish,
} from "./types";

const SORT_KEY = "boxteam.peticiones.sort";
const SORTS: { id: PeticionesSort; es: string; en: string }[] = [
  { id: "votes", es: "Más votadas", en: "Most voted" },
  { id: "oldest", es: "Más antiguas", en: "Oldest" },
  { id: "newest", es: "Más recientes", en: "Newest" },
];

function savedSort(): PeticionesSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    if (v === "votes" || v === "oldest" || v === "newest") return v;
  } catch {
    /* storage off */
  }
  return "votes";
}

// A new name: the old one kept «posters» from when it was the default.
const FUTURE_VIEW_KEY = "boxteam.peticiones.futuras.view";
type FutureView = "posters" | "calendar";

function savedFutureView(): FutureView {
  try {
    return localStorage.getItem(FUTURE_VIEW_KEY) === "posters" ? "posters" : "calendar";
  } catch {
    return "calendar";
  }
}

const COLUMNS = "repeat(auto-fill, minmax(160px, 1fr))";
/** Where the phone's header takes «Pedir», by the page's title. */
const HEADER_SLOT = "peticiones-header-slot";

interface PeticionesTabProps {
  language: AppLanguage;
  /** Opens Settings on the Cuentas FTP section. */
  onOpenSettings: () => void;
  /** `requestKey` of a request to show (from the bell). */
  openKey?: string | null;
  /** It has been taken: the same one can be asked for again. */
  onOpened?: () => void;
}

export default function PeticionesTab({ language, onOpenSettings, openKey = null, onOpened }: PeticionesTabProps) {
  const es = language === "es";
  const isMobile = useIsMobile();
  const { links, connected, loading: linksLoading, failed: linksFailed, refresh: refreshLinks } = usePeticionesLinks();
  /** Where to offer signing in while there is no account yet. */
  const offer = connected.length === 0 ? linksToOffer(links)[0] ?? null : null;
  const telegram = useTelegramLogin(offer);
  const approves = useIsHouseholdAdmin();
  const ftpAccounts = useFtpAccounts();
  /** Requests from more than one FTP: each one says which. */
  const several = connected.length > 1;
  const [tab, setTab] = useKeptState<PeticionesTabId>("peticiones", "tab", () => "open");
  /** Only what I voted, in whichever tab. */
  const [mine, setMine] = useKeptState("peticiones", "mine", () => false);
  const [sort, setSortState] = useState<PeticionesSort>(savedSort);
  const setSort = (s: PeticionesSort) => {
    setSortState(s);
    try {
      localStorage.setItem(SORT_KEY, s);
    } catch {
      /* storage off */
    }
  };
  /** «Futuras» goes by release until another order is chosen there. */
  const [futureByRelease, setFutureByRelease] = useKeptState("peticiones", "futureByRelease", () => true);
  const [futureView, setFutureViewState] = useState(savedFutureView);
  const setFutureView = (v: FutureView) => {
    setFutureViewState(v);
    try {
      localStorage.setItem(FUTURE_VIEW_KEY, v);
    } catch {
      /* storage off */
    }
  };
  const calendar = tab === "future" && futureView === "calendar";
  const pet = usePeticiones(connected, sort);
  const autodl = usePeticionAutodl(connected.length > 0);
  const [autodlFor, setAutodlFor] = useState<Peticion | null>(null);
  /** The profile was asked for from the details: back to them afterwards. */
  const [autodlBack, setAutodlBack] = useState<string | null>(null);
  const closeAutodl = () => {
    setAutodlFor(null);
    if (autodlBack) setDetailKey(autodlBack);
    setAutodlBack(null);
  };
  const saveAutodl = async (r: Peticion, profileId: number | null) => {
    const wasOn = autodl.marks.has(requestKey(r));
    try {
      await autodl.save(r, profileId);
      if (autodlFor) closeAutodl();
      const on = profileId != null;
      pushToast({
        kind: "success",
        title: on
          ? wasOn
            ? es ? "Perfil de la descarga automática cambiado" : "Auto-download profile changed"
            : es ? "Se descargará sola cuando esté en el FTP" : "It will download by itself once it's on the FTP"
          : es ? "Descarga automática desactivada" : "Auto-download turned off",
        subject: r.title,
      });
    } catch (e) {
      pushToast({
        kind: "error",
        title: es ? "No se pudo cambiar la descarga automática" : "Could not change auto-download",
        subject: e instanceof Error ? e.message : String(e),
      });
    }
  };
  const [asking, setAsking] = useState(false);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const detail = detailKey != null ? pet.requests.find((r) => requestKey(r) === detailKey) ?? null : null;
  useEffect(() => {
    if (openKey == null) return;
    setDetailKey(openKey);
    onOpened?.();
  }, [openKey, onOpened]);
  const [votingKey, setVotingKey] = useState<string | null>(null);
  const votingOn = votingKey != null ? pet.requests.find((r) => requestKey(r) === votingKey) ?? null : null;
  const [query, setQuery] = useKeptState("peticiones", "query", () => "");
  /** The search is an icon until it is used, and stays open while it has text. */
  const [searchOpen, setSearchOpen] = useState(false);
  const searching = searchOpen || query !== "";
  const searchButton = useRef<HTMLButtonElement>(null);
  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    // The field goes: the keyboard stays where it was.
    requestAnimationFrame(() => searchButton.current?.focus());
  };
  const scroller = useScrollMemory("peticiones", `${tab}:${mine}:${calendar ? "calendar" : sort}:${query}`);
  const [withdrawKey, setWithdrawKey] = useState<string | null>(null);
  const withdrawing = withdrawKey != null ? pet.requests.find((r) => requestKey(r) === withdrawKey && isLastVote(r)) ?? null : null;
  // The header mounts again after a ficha or Ajustes: look it up each time.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = document.getElementById(HEADER_SLOT);
    if (el !== headerSlot) setHeaderSlot(el);
  });

  const onAsked = (result: AskResult) => {
    const title = result.request.title;
    const text =
      result.outcome === "created"
        ? es ? "Petición creada" : "Request created"
        : result.outcome === "voted"
          ? es ? "Ya estaba pedida: has sumado tu voto" : "Already requested: your vote was added"
          : result.outcome === "waiting"
            ? es ? "Enviada para que la aprueben" : "Sent for approval"
          : result.outcome === "updated"
            ? es ? "Cambios guardados" : "Changes saved"
            : es ? "Ya la habías pedido" : "You had already asked for it";
    pushToast({ kind: result.outcome === "already_voted" ? "info" : "success", title: text, subject: title });
  };

  const inTab = useMemo(() => tabRequests(pet.requests, tab, mine), [pet.requests, tab, mine]);
  const future = useMemo(() => tabRequests(pet.requests, "future", mine), [pet.requests, mine]);
  /** The open ones in the chosen order, whatever is filtered: a card's rank. */
  const ranked = useMemo(() => tabRequests(pet.requests, "open"), [pet.requests]);
  const found = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return (list: Peticion[]) => (q ? list.filter((r) => r.title.toLocaleLowerCase().includes(q) || r.created_by.toLocaleLowerCase().includes(q)) : list);
  }, [query]);
  /** The list in parts: the future ones never mix with what can be uploaded now. */
  const groups = useMemo(() => {
    const parts: { id: string; title?: string; items: Peticion[] }[] = [];
    if (tab === "future") {
      const list = found(futureByRelease ? byRelease(future) : future);
      const upcoming = list.filter((r) => !isReleased(r));
      const released = list.filter((r) => isReleased(r));
      if (isMobile) {
        parts.push(
          { id: "upcoming", title: es ? "Por estrenar" : "Not released yet", items: upcoming },
          { id: "released", title: es ? "Aún sin plataforma" : "Not on any platform yet", items: released },
        );
      } else {
        // One after another, as in the other tabs: two short blocks left half
        // of a wide screen empty. Each card says which it is.
        parts.push({ id: "future", items: [...upcoming, ...released] });
      }
    } else {
      parts.push({ id: "main", items: found(inTab) });
    }
    return parts.filter((p) => p.items.length > 0);
  }, [inTab, future, tab, futureByRelease, found, es, isMobile]);
  const providers = useDiscoverProviders();
  const hasFuture = useMemo(() => tabRequests(pet.requests, "future").length > 0, [pet.requests]);
  // The last one came out, or its FTP went: that tab is gone.
  useEffect(() => {
    if (tab === "future" && pet.loaded && !hasFuture) setTab("open");
  }, [tab, pet.loaded, hasFuture, setTab]);
  const count = (t: PeticionesTabId) => (pet.loaded ? tabRequests(pet.requests, t, mine).length : undefined);
  const myCount = pet.loaded ? pet.requests.filter((r) => r.voted_by_me).length : undefined;

  const skeleton = <SkeletonCards label={es ? "Cargando peticiones…" : "Loading requests…"} columns={COLUMNS} gap={16} />;
  if (linksFailed) return <LoadFailed language={language} detail={linksFailed} onRetry={refreshLinks} />;
  if (linksLoading) return <TransferBody>{skeleton}</TransferBody>;

  if (connected.length === 0) {
    const noServer = links.length === 0;
    if (isGuest(links)) {
      return (
        <div style={{ height: "100%", overflowY: "auto" }}>
          <TransferEmpty icon={Inbox} title={es ? "Aún no puedes pedir" : "You can't ask yet"} body={es ? GUEST_WAITS.es : GUEST_WAITS.en} />
        </div>
      );
    }
    return (
      <div style={{ height: "100%", overflowY: "auto" }}>
        {approves && !noServer && (
          <div style={{ padding: "24px var(--page-x) 0" }}>
            <PeticionApprovals language={language} showFtp={links.length > 1} />
          </div>
        )}
        <TransferEmpty
          icon={Inbox}
          title={noServer ? (es ? "Peticiones sin configurar" : "Requests not set up") : telegram ? (es ? "Conecta tu Telegram" : "Connect your Telegram") : es ? "Entra para ver las peticiones" : "Sign in to see the requests"}
          body={
            noServer
              ? es
                ? "Añade la dirección del servidor de peticiones en Ajustes para ver lo que pide el grupo, pedir títulos y votar."
                : "Add the request server's address in Settings to see what the group asks for, request titles and vote."
              : telegram
                ? es
                  ? "Con él ves lo que pide el grupo, pides títulos y votas. Sin otra cuenta ni otra contraseña."
                  : "With it you see what the group asks for, request titles and vote. No other account or password."
              : es
                ? "Entra en Ajustes para ver lo que pide el grupo, pedir títulos y votar."
                : "Sign in from Settings to see what the group asks for, request titles and vote."
          }
          action={
            telegram && offer != null ? (
              <div style={{ display: "grid", gap: 10, justifyItems: "center", fontSize: 12, color: "var(--color-text-muted)" }}>
                <Button variant="primary" icon={Send} onClick={() => openTelegramLink(offer)}>
                  {es ? "Conectar Telegram" : "Connect Telegram"}
                </Button>
                <button type="button" style={quietLink} onClick={onOpenSettings}>
                  {es ? "Ya tengo usuario y contraseña" : "I already have a username and password"}
                </button>
              </div>
            ) : (
              <Button variant="primary" icon={SettingsIcon} onClick={onOpenSettings}>
                {es ? "Ir a Ajustes" : "Open Settings"}
              </Button>
            )
          }
        />
      </div>
    );
  }

  const saveVote = async (r: Peticion, wish: PeticionWish) => {
    const result = await pet.vote(r, wish);
    // On an error the dialog closes too: the message shows above the list.
    setVotingKey(null);
    if (!result) return;
    if (result.outcome === "already_voted") {
      // Another vote of the same account holds it: nothing was changed.
      pushToast({ kind: "info", title: es ? "Ya está pedida y no se puede cambiar" : "Already requested: it can't be changed", subject: r.title });
      return;
    }
    rememberQuality(wish.quality);
    pushToast({
      kind: "success",
      title: result.outcome === "waiting" ? (es ? "Enviada para que la aprueben" : "Sent for approval") : r.voted_by_me ? (es ? "Cambios guardados" : "Changes saved") : es ? "Voto sumado" : "Vote added",
      subject: r.title,
    });
  };

  const saveNote = async (r: Peticion, note: string) => {
    if (!(await pet.setNote(r, note))) return false;
    pushToast({ kind: "success", title: note.trim() ? (es ? "Nota guardada" : "Note saved") : es ? "Nota quitada" : "Note removed", subject: r.title });
    return true;
  };

  const changeStatus = async (r: Peticion, status: PeticionStatus, reason?: string) => {
    // On an error the details stay open and show it.
    if (!(await pet.setStatus(r, status, reason))) return;
    setDetailKey(null);
    const done: Record<PeticionStatus, string> = es
      ? { pending: "Petición reabierta", accepted: "Petición aceptada", uploaded: "Marcada como subida", rejected: "Petición rechazada" }
      : { pending: "Request reopened", accepted: "Request accepted", uploaded: "Marked as uploaded", rejected: "Request rejected" };
    pushToast({ kind: "success", title: done[status], subject: r.title });
  };

  const openDetails = (r: Peticion) => {
    // The details show errors too: not one from before.
    pet.clearError();
    setDetailKey(requestKey(r));
  };
  const ftpOf = (r: Peticion) => (several ? ftpAccounts.find((a) => a.id === r.account_id) : undefined);
  const unvote = (r: Peticion) => {
    if (!isLastVote(r)) return void pet.unvote(r);
    // It would vanish under the details: they close, and it asks first.
    setDetailKey(null);
    setWithdrawKey(requestKey(r));
  };
  const card = (r: Peticion) => (
    <PeticionCard
      key={requestKey(r)}
      r={r}
      providers={providers}
      // Position in the open list (in the chosen order), not after filtering.
      rank={tab === "open" ? ranked.indexOf(r) + 1 : null}
      es={es}
      ftp={ftpOf(r)}
      busy={pet.busyKey === requestKey(r)}
      autodl={autodl.marks.has(requestKey(r))}
      autodlBusy={autodl.busyKey === requestKey(r)}
      onAutodl={() => setAutodlFor(r)}
      onVote={() => (r.voted_by_me ? unvote(r) : setVotingKey(requestKey(r)))}
      onOpen={() => openDetails(r)}
    />
  );
  const grid = (id: string, items: Peticion[], title?: string) => (
    <section key={id} data-peticiones-group={id} aria-label={title} style={{ display: "grid", gap: 14, minWidth: 0 }}>
      {title && (
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "var(--color-text)" }}>
          {title} <span style={{ color: "var(--color-text-muted)", fontWeight: 600, fontSize: 13 }}>{items.length}</span>
        </h2>
      )}
      {/* Same columns and gap as VirtualMediaGrid. */}
      <div className="peticiones-grid">{items.map(card)}</div>
    </section>
  );
  const askButton = (
    <Button size="sm" variant="primary" icon={Plus} onClick={() => setAsking(true)}>
      {es ? "Pedir" : "Request"}
    </Button>
  );
  const askAction = (
    <Button variant="primary" icon={Plus} onClick={() => setAsking(true)}>
      {es ? "Pedir un título" : "Request a title"}
    </Button>
  );
  const sortValue = tab === "future" && futureByRelease ? "release" : sort;
  const sortOptions = (
    <>
      {tab === "future" && <option value="release">{es ? "Próximo estreno" : "Next release"}</option>}
      {SORTS.map((s) => (
        <option key={s.id} value={s.id}>
          {es ? s.es : s.en}
        </option>
      ))}
    </>
  );
  const sortName = sortValue === "release" ? (es ? "Próximo estreno" : "Next release") : SORTS.filter((o) => o.id === sortValue).map((o) => (es ? o.es : o.en))[0];
  const onSort = (to: string) => {
    if (tab === "future") setFutureByRelease(to === "release");
    if (to !== "release") setSort(to as PeticionesSort);
  };
  const orderLabel = es ? "Ordenar por" : "Sort by";
  const searchLabel = es ? "Buscar peticiones" : "Search requests";
  const views = [
    { id: "posters" as const, label: es ? "Carteles" : "Posters", icon: LayoutGrid },
    { id: "calendar" as const, label: es ? "Calendario" : "Calendar", icon: CalendarDays },
  ];
  const otherView = views[calendar ? 0 : 1];
  const tabs: { id: PeticionesTabId; label: string }[] = [
    { id: "open", label: es ? "Abiertas" : "Open" },
    ...(hasFuture ? [{ id: "future" as const, label: es ? "Futuras" : "Upcoming" }] : []),
    { id: "resolved", label: es ? "Resueltas" : "Resolved" },
  ];
  /** «Abiertas» is empty, but not the tab next to it. */
  const onlyFuture = tab === "open" && !mine && future.length > 0;
  const nothing = !pet.loading && !pet.error && inTab.length === 0;
  const noMatch = !pet.loading && inTab.length > 0 && groups.length === 0;

  return (
    <PullToRefresh language={language} onRefresh={() => pet.refresh()}>
    <div
      ref={scroller}
      data-peticiones-pane
      // Same reserved scrollbar space as the library: same card size in both.
      className="media-grid-scroller"
      style={{
        height: "100%",
        overscrollBehavior: "contain",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Tooltips />
      {headerSlot && createPortal(askButton, headerSlot)}
      <div className="peticiones-bar">
        <div className="peticiones-bar-row">
          <div className="peticiones-tabs" role="group" aria-label={es ? "Peticiones" : "Requests"}>
            {tabs.map((t) => (
              <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label}
                {count(t.id) != null && <span>{count(t.id)}</span>}
              </button>
            ))}
          </div>
          <div className="peticiones-tools">
            {/* On a phone the search takes the row while it is in use. */}
            {!(searching && isMobile) && (
              <>
                <button
                  type="button"
                  className="peticiones-tool peticiones-mine"
                  aria-pressed={mine}
                  onClick={() => setMine(!mine)}
                  data-tip={es ? "Solo lo que has pedido o votado" : "Only what you asked or voted for"}
                >
                  <ThumbsUp size={16} strokeWidth={2.2} fill={mine ? "currentColor" : "none"} aria-hidden="true" />
                  {es ? "Míos" : "Mine"}
                  {mine && myCount != null && <span className="peticiones-n">{myCount}</span>}
                </button>
                {/* The calendar only goes by date, and the resolved by the latest. */}
                {!calendar && tab !== "resolved" && (
                  <span className="peticiones-tool peticiones-order" data-tip={orderLabel}>
                    <ArrowDownWideNarrow size={18} strokeWidth={2.2} aria-hidden="true" />
                    <span aria-hidden="true" data-tip-word>
                      {sortName}
                    </span>
                    <ChevronDown size={15} strokeWidth={2.2} aria-hidden="true" />
                    <select value={sortValue} onChange={(e) => onSort(e.target.value)} aria-label={orderLabel}>
                      {/* The title of the menu a phone opens. */}
                      <optgroup label={orderLabel}>{sortOptions}</optgroup>
                    </select>
                  </span>
                )}
                {tab === "future" &&
                  (isMobile ? (
                    // No hover on a phone: one button that names the view it leads to.
                    <button type="button" className="peticiones-tool peticiones-view" onClick={() => setFutureView(otherView.id)}>
                      <otherView.icon size={18} strokeWidth={2.2} aria-hidden="true" />
                      <span>{otherView.label}</span>
                    </button>
                  ) : (
                    <div className="peticiones-views" role="group" aria-label={es ? "Vista" : "View"}>
                      {views.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          className="peticiones-tool"
                          aria-pressed={futureView === v.id}
                          aria-label={v.label}
                          data-tip={v.label}
                          onClick={() => setFutureView(v.id)}
                        >
                          <v.icon size={18} strokeWidth={2.2} aria-hidden="true" />
                          <span data-tip-word>{v.label}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                <span className="peticiones-sep" aria-hidden="true" />
              </>
            )}
            {searching ? (
              <span className="peticiones-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  autoFocus={searchOpen}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.stopPropagation();
                    closeSearch();
                  }}
                  placeholder={searchLabel}
                  aria-label={searchLabel}
                />
                <button
                  type="button"
                  className="peticiones-tool"
                  aria-label={es ? "Cerrar la búsqueda" : "Close the search"}
                  data-tip={es ? "Cerrar la búsqueda" : "Close the search"}
                  onClick={closeSearch}
                >
                  <X size={16} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </span>
            ) : (
              <button
                ref={searchButton}
                type="button"
                className="peticiones-tool"
                aria-label={searchLabel}
                data-tip={searchLabel}
                onClick={() => setSearchOpen(true)}
              >
                <Search size={18} strokeWidth={2.2} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="peticiones-tool peticiones-refresh"
              onClick={() => void pet.refresh()}
              disabled={pet.loading}
              aria-label={es ? "Actualizar la lista" : "Refresh the list"}
              data-tip={es ? "Actualizar la lista" : "Refresh the list"}
            >
              <RefreshCw size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
            {!headerSlot && askButton}
          </div>
        </div>
      </div>
      <TransferBody wide>
        {approves && <PeticionApprovals language={language} showFtp={several} />}
        {pet.error && pet.loaded && (
          <div
            role="alert"
            style={{
              padding: "10px 14px",
              borderRadius: "var(--radius)",
              background: "color-mix(in srgb, var(--color-danger) 12%, transparent)",
              color: "var(--color-danger)",
              fontSize: 13,
            }}
          >
            {pet.error}
          </div>
        )}
        {!pet.loaded && pet.error ? (
          <LoadFailed language={language} detail={pet.error} onRetry={() => void pet.refresh()} />
        ) : !pet.loaded ? (
          skeleton
        ) : (
          <div style={{ display: "grid", gap: 28 }}>
            {noMatch ? (
              <TransferEmpty
                icon={Search}
                title={es ? "Nada coincide con el filtro" : "Nothing matches the filter"}
                body={es ? "Prueba con otro título o pídelo tú." : "Try another title or request it yourself."}
                action={askAction}
              />
            ) : nothing ? (
              <TransferEmpty
                icon={Inbox}
                title={
                  mine
                    ? myCount === 0
                      ? es ? "No has votado nada" : "You haven't voted yet"
                      : es ? "Aquí no hay nada tuyo" : "Nothing of yours here"
                    : onlyFuture
                    ? es ? "Solo quedan peticiones futuras" : "Only upcoming requests left"
                    : tab === "resolved"
                    ? es ? "Aún no hay peticiones resueltas" : "No resolved requests yet"
                    : es ? "No hay peticiones" : "No requests"
                }
                body={
                  mine && myCount !== 0
                    ? es ? "Mira en las otras pestañas, o quita «Míos» para ver lo de todos." : "Look in the other tabs, or turn off \"Mine\" to see everyone's."
                    : onlyFuture
                    ? es ? "Las que hay aún no están en ninguna plataforma." : "The ones there are aren't on any platform yet."
                    : tab === "resolved"
                    ? es ? "Aquí quedan las que ya se han subido y las rechazadas." : "The uploaded and the rejected ones end up here."
                    : es
                    ? "Pide una película o una temporada y el grupo podrá votarla."
                    : "Ask for a movie or a season and the group can vote for it."
                }
                action={
                  onlyFuture ? (
                    <Button variant="primary" icon={CalendarDays} onClick={() => setTab("future")}>
                      {es ? `Ver las futuras (${future.length})` : `See the upcoming ones (${future.length})`}
                    </Button>
                  ) : (
                    askAction
                  )
                }
              />
            ) : calendar ? (
              <PeticionesAgenda requests={groups.flatMap((g) => g.items)} es={es} providers={providers} ftpOf={ftpOf} onOpen={openDetails} />
            ) : (
              groups.map((g) => grid(g.id, g.items, g.title))
            )}
          </div>
        )}
      </TransferBody>
      {autodlFor && (
        <PeticionAutodlDialog
          language={language}
          request={autodlFor}
          currentProfile={autodl.marks.get(requestKey(autodlFor)) ?? null}
          busy={autodl.busyKey === requestKey(autodlFor)}
          onSave={(profileId) => void saveAutodl(autodlFor, profileId)}
          onClose={closeAutodl}
        />
      )}
      {detail && (
        <PeticionDetailDialog
          language={language}
          request={detail}
          staff={isStaffRole(links.find((l) => l.account_id === detail.account_id)?.role)}
          through={links.find((l) => l.account_id === detail.account_id)?.through}
          showFtp={several}
          busy={pet.busyKey === requestKey(detail)}
          error={pet.error}
          autodlProfile={autodl.marks.get(requestKey(detail)) ?? null}
          autodlBusy={autodl.busyKey === requestKey(detail)}
          onAutodl={(on) => {
            if (!on) return void saveAutodl(detail, null);
            // Turning it on, or changing it, asks for the profile.
            setAutodlBack(requestKey(detail));
            setDetailKey(null);
            setAutodlFor(detail);
          }}
          onUnvote={() => unvote(detail)}
          onEditVote={() => {
            setDetailKey(null);
            setVotingKey(requestKey(detail));
          }}
          onStatus={(status, reason) => void changeStatus(detail, status, reason)}
          onSaveNote={(note) => saveNote(detail, note)}
          onClose={() => setDetailKey(null)}
        />
      )}
      {votingOn && (
        <PeticionVoteDialog
          language={language}
          request={votingOn}
          busy={pet.busyKey === requestKey(votingOn)}
          onSave={(wish) => void saveVote(votingOn, wish)}
          onClose={() => setVotingKey(null)}
        />
      )}
      <ConfirmDialog
        open={withdrawing != null}
        title={es ? "Retirar la petición" : "Withdraw the request"}
        description={
          withdrawing?.waiting
            ? es
              ? `«${withdrawing.title}» todavía está sin aprobar. Si la retiras, no se pedirá.`
              : `"${withdrawing.title}" still needs approval. If you withdraw it, it won't be requested.`
            : es
            ? `Tu voto es el único de «${withdrawing?.title}». Si lo quitas, la petición se retira y desaparece de la lista.`
            : `Yours is the only vote on "${withdrawing?.title}". Removing it withdraws the request.`
        }
        confirmLabel={es ? "Retirar" : "Withdraw"}
        cancelLabel={es ? "Mantener" : "Keep"}
        onCancel={() => setWithdrawKey(null)}
        onConfirm={() => {
          setWithdrawKey(null);
          if (withdrawing) void pet.unvote(withdrawing);
        }}
      />
      {asking && (
        <PeticionAskModal
          language={language}
          search={pet.search}
          seasons={pet.seasons}
          accounts={connected}
          onAsk={pet.ask}
          onDone={onAsked}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
    </PullToRefresh>
  );
}
