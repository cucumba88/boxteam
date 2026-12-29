import { useKeptState, useScrollMemory } from "../../hooks/useScrollMemory";
import PullToRefresh from "../../components/PullToRefresh";
import LoadFailed from "../../components/LoadFailed";
import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  Inbox,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings as SettingsIcon,
} from "lucide-react";
import { SkeletonCards } from "../../components/Skeletons";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { formInputStandard, selectChevron } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import {
  TransferBody,
  TransferEmpty,
  TransferFilterChips,
  TransferToolbar,
} from "../transfers/TransferUI";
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
import ViewSwitch from "../../shell/ViewSwitch";
import PeticionesAgenda from "./PeticionesAgenda";
import PeticionCard from "./PeticionCard";
import { useDiscoverProviders } from "../discover/useDiscoverRow";
import PeticionDetailDialog from "./PeticionDetailDialog";
import PeticionVoteDialog from "./PeticionVoteDialog";
import { rememberQuality } from "./WishFields";
import {
  byRelease,
  filterRequests,
  GUEST_WAITS,
  isGuest,
  isReleased,
  isStaffRole,
  linksToOffer,
  requestKey,
  type AskResult,
  type Peticion,
  type PeticionStatus,
  type PeticionesFilter,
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

const SHOW_FUTURE_KEY = "boxteam.peticiones.showFuture";

function savedShowFuture(): boolean {
  try {
    return localStorage.getItem(SHOW_FUTURE_KEY) === "1";
  } catch {
    return false;
  }
}

const FUTURE_VIEW_KEY = "boxteam.peticiones.futureView";
type FutureView = "posters" | "calendar";

function savedFutureView(): FutureView {
  try {
    return localStorage.getItem(FUTURE_VIEW_KEY) === "calendar" ? "calendar" : "posters";
  } catch {
    return "posters";
  }
}

const COLUMNS = "repeat(auto-fill, minmax(160px, 1fr))";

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
  const [filter, setFilter] = useKeptState<PeticionesFilter>("peticiones", "filter", () => "open");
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
  const [showFuture, setShowFutureState] = useState(savedShowFuture);
  const setShowFuture = (on: boolean) => {
    setShowFutureState(on);
    try {
      localStorage.setItem(SHOW_FUTURE_KEY, on ? "1" : "0");
    } catch {
      /* storage off */
    }
  };
  const [futureView, setFutureViewState] = useState(savedFutureView);
  const setFutureView = (v: FutureView) => {
    setFutureViewState(v);
    try {
      localStorage.setItem(FUTURE_VIEW_KEY, v);
    } catch {
      /* storage off */
    }
  };
  const calendar = filter === "future" && futureView === "calendar";
  const pet = usePeticiones(connected, sort);
  const autodl = usePeticionAutodl(connected.length > 0);
  const [autodlFor, setAutodlFor] = useState<Peticion | null>(null);
  const saveAutodl = async (r: Peticion, profileId: number | null) => {
    const wasOn = autodl.marks.has(requestKey(r));
    try {
      await autodl.save(r, profileId);
      setAutodlFor(null);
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
  const scroller = useScrollMemory("peticiones", `${filter}:${calendar ? "calendar" : sort}:${query}`);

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

  const inTab = useMemo(() => filterRequests(pet.requests, filter), [pet.requests, filter]);
  const future = useMemo(() => filterRequests(pet.requests, "future"), [pet.requests]);
  /** The list in parts: the future ones never mix with what can be uploaded now. */
  const groups = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const found = (list: Peticion[]) =>
      q ? list.filter((r) => r.title.toLocaleLowerCase().includes(q) || r.created_by.toLocaleLowerCase().includes(q)) : list;
    const parts: { id: string; title?: string; items: Peticion[] }[] = [];
    if (filter === "future") {
      const list = found(futureByRelease ? byRelease(future) : future);
      parts.push(
        { id: "upcoming", title: es ? "Por estrenar" : "Not released yet", items: list.filter((r) => !isReleased(r)) },
        { id: "released", title: es ? "Ya estrenadas, sin plataforma" : "Released, on no platform yet", items: list.filter((r) => isReleased(r)) },
      );
    } else {
      parts.push({ id: "main", items: found(inTab) });
      if (filter === "open" && showFuture) parts.push({ id: "future", title: es ? "Futuras" : "Upcoming", items: found(byRelease(future)) });
    }
    return parts.filter((p) => p.items.length > 0);
  }, [inTab, future, filter, futureByRelease, showFuture, query, es]);
  const providers = useDiscoverProviders();
  const hasFuture = future.length > 0;
  // The last one came out, or its FTP went: that chip is gone.
  useEffect(() => {
    if (filter === "future" && pet.loaded && !hasFuture) setFilter("open");
  }, [filter, pet.loaded, hasFuture, setFilter]);
  const count = (f: PeticionesFilter) =>
    pet.loaded ? filterRequests(pet.requests, f).length : undefined;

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
  const card = (r: Peticion) => (
    <PeticionCard
      key={requestKey(r)}
      r={r}
      providers={providers}
      // Position in the open list (in the chosen order), not after filtering by text.
      rank={filter === "open" ? inTab.indexOf(r) + 1 : null}
      es={es}
      ftp={ftpOf(r)}
      busy={pet.busyKey === requestKey(r)}
      autodl={autodl.marks.has(requestKey(r))}
      autodlBusy={autodl.busyKey === requestKey(r)}
      onAutodl={() => setAutodlFor(r)}
      onVote={() => (r.voted_by_me ? void pet.unvote(r) : setVotingKey(requestKey(r)))}
      onOpen={() => openDetails(r)}
    />
  );
  const listed = filter === "open" && showFuture ? inTab.length + future.length : inTab.length;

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
      <TransferToolbar
        left={
          <TransferFilterChips
            active={filter}
            onChange={setFilter}
            chips={[
              { id: "open", label: es ? "Abiertas" : "Open", count: count("open") },
              ...(hasFuture ? [{ id: "future" as const, label: es ? "Futuras" : "Upcoming", count: count("future") }] : []),
              { id: "mine", label: es ? "Mis votos" : "My votes", count: count("mine") },
              { id: "all", label: es ? "Todas" : "All", count: count("all") },
            ]}
          />
        }
        right={
          <>
            {/* The calendar only goes by date. */}
            {!calendar && <select
              value={filter === "future" && futureByRelease ? "release" : sort}
              onChange={(e) => {
                const to = e.target.value;
                if (filter === "future") setFutureByRelease(to === "release");
                if (to !== "release") setSort(to as PeticionesSort);
              }}
              aria-label={es ? "Orden" : "Order"}
              title={es ? "Orden" : "Order"}
              style={{
                ...formInputStandard,
                ...selectChevron,
                width: "auto",
                flex: "0 0 auto",
                fontSize: 13,
                height: 32,
                padding: "0 30px 0 12px",
                backgroundColor: "var(--color-surface-2)",
                cursor: "pointer",
              }}
            >
              {filter === "future" && <option value="release">{es ? "Próximo estreno" : "Next release"}</option>}
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {es ? s.es : s.en}
                </option>
              ))}
            </select>}
            <label
              style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                // Phone: the search on its own row, the rest below it.
                flex: isMobile ? "1 1 100%" : "1 1 160px",
                maxWidth: isMobile ? undefined : 260,
                order: isMobile ? -1 : undefined,
              }}
            >
              <Search
                size={14}
                aria-hidden="true"
                style={{ position: "absolute", left: 10, color: "var(--color-text-muted)", pointerEvents: "none" }}
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={es ? "Filtrar peticiones" : "Filter requests"}
                aria-label={es ? "Filtrar peticiones" : "Filter requests"}
                style={{ ...formInputStandard, width: "100%", boxSizing: "border-box", paddingLeft: 30, fontSize: 13, height: 32 }}
              />
            </label>
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() => void pet.refresh()}
              disabled={pet.loading}
              aria-label={es ? "Actualizar" : "Refresh"}
              title={es ? "Actualizar" : "Refresh"}
            />
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setAsking(true)} style={isMobile ? { marginLeft: "auto" } : undefined}>
              {es ? "Pedir" : "Request"}
            </Button>
          </>
        }
      />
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
        {filter === "future" && hasFuture && (
          <div style={{ display: "flex" }}>
            <ViewSwitch
              label={es ? "Vista" : "View"}
              modes={[
                { id: "posters", label: es ? "Carteles" : "Posters", icon: LayoutGrid, active: !calendar, select: () => setFutureView("posters") },
                { id: "calendar", label: es ? "Calendario" : "Calendar", icon: CalendarDays, active: calendar, select: () => setFutureView("calendar") },
              ]}
            />
          </div>
        )}
        {filter === "open" && pet.loaded && hasFuture && (
          <label
            data-peticiones-show-future
            style={{ display: "inline-flex", alignItems: "center", gap: 10, alignSelf: "flex-start", justifySelf: "start", minHeight: 32, fontSize: 13, color: "var(--color-text-muted)", cursor: "pointer" }}
          >
            <Toggle checked={showFuture} onChange={setShowFuture} />
            {es ? `Mostrar también las futuras (${future.length})` : `Show upcoming ones too (${future.length})`}
          </label>
        )}
        {!pet.loaded && pet.error ? (
          <LoadFailed language={language} detail={pet.error} onRetry={() => void pet.refresh()} />
        ) : !pet.loaded ? (
          skeleton
        ) : !pet.loading && listed > 0 && groups.length === 0 ? (
          <TransferEmpty
            icon={Search}
            title={es ? "Nada coincide con el filtro" : "Nothing matches the filter"}
            body={es ? "Prueba con otro título o pídelo tú." : "Try another title or request it yourself."}
            action={
              <Button variant="primary" icon={Plus} onClick={() => setAsking(true)}>
                {es ? "Pedir un título" : "Request a title"}
              </Button>
            }
          />
        ) : !pet.loading && listed === 0 && !pet.error ? (
          <TransferEmpty
            icon={Inbox}
            title={
              filter === "mine"
                ? es ? "No has votado nada" : "You haven't voted yet"
                : filter === "open" && hasFuture
                ? es ? "Solo quedan peticiones futuras" : "Only upcoming requests left"
                : es ? "No hay peticiones" : "No requests"
            }
            body={
              es
                ? "Pide una película o una temporada y el grupo podrá votarla."
                : "Ask for a movie or a season and the group can vote for it."
            }
            action={
              <Button variant="primary" icon={Plus} onClick={() => setAsking(true)}>
                {es ? "Pedir un título" : "Request a title"}
              </Button>
            }
          />
        ) : (
          <div style={{ display: "grid", gap: 28 }}>
            {!calendar && groups.map((g) => (
              <section key={g.id} data-peticiones-group={g.id} aria-label={g.title} style={{ display: "grid", gap: 14, minWidth: 0 }}>
                {g.title && (
                  <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "var(--color-text)" }}>
                    {g.title} <span style={{ color: "var(--color-text-muted)", fontWeight: 600, fontSize: 13 }}>{g.items.length}</span>
                  </h2>
                )}
                <div
                  style={{
                    display: "grid",
                    // Same columns and gap as VirtualMediaGrid.
                    gridTemplateColumns: COLUMNS,
                    gap: 16,
                  }}
                >
                  {g.items.map(card)}
                </div>
              </section>
            ))}
            {calendar && <PeticionesAgenda requests={groups.flatMap((g) => g.items)} es={es} ftpOf={ftpOf} onOpen={openDetails} />}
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
          onClose={() => setAutodlFor(null)}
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
