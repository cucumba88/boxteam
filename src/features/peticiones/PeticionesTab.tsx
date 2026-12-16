import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Check,
  CircleCheck,
  Clapperboard,
  Clock,
  Download,
  Inbox,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  StickyNote,
  ThumbsUp,
  Tv2,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import ConfirmDialog from "../../components/ConfirmDialog";
import { pushToast } from "../../components/Toaster";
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
import { usePeticionesAccount } from "./usePeticionesAccount";
import { canAutodl, usePeticionAutodl } from "./autodl";
import PeticionAutodlDialog from "./PeticionAutodlDialog";
import PeticionVoteDialog from "./PeticionVoteDialog";
import { rememberQuality } from "./WishFields";
import {
  filterRequests,
  isOpen,
  isStaffRole,
  qualityBadges,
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

const TMDB_IMG = "https://image.tmdb.org/t/p/w342";

interface PeticionesTabProps {
  language: AppLanguage;
  /** Opens Settings on the Peticiones section. */
  onOpenSettings: () => void;
}

const STATUS_META: Record<PeticionStatus, { icon: LucideIcon; es: string; en: string }> = {
  pending: { icon: Clock, es: "Pendiente", en: "Pending" },
  accepted: { icon: Check, es: "Aceptada", en: "Accepted" },
  uploaded: { icon: CircleCheck, es: "Subida", en: "Uploaded" },
  rejected: { icon: X, es: "Rechazada", en: "Rejected" },
};

export default function PeticionesTab({ language, onOpenSettings }: PeticionesTabProps) {
  const es = language === "es";
  const account = usePeticionesAccount();
  const connected = Boolean(account.status?.connected);
  const staff = connected && isStaffRole(account.status?.role);
  const [filter, setFilter] = useState<PeticionesFilter>("open");
  const [sort, setSortState] = useState<PeticionesSort>(savedSort);
  const setSort = (s: PeticionesSort) => {
    setSortState(s);
    try {
      localStorage.setItem(SORT_KEY, s);
    } catch {
      /* storage off */
    }
  };
  const pet = usePeticiones(connected, sort);
  const autodl = usePeticionAutodl(connected);
  const [autodlFor, setAutodlFor] = useState<Peticion | null>(null);
  const saveAutodl = async (r: Peticion, profileId: number | null) => {
    const wasOn = autodl.marks.has(r.id);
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
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [noting, setNoting] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [votingId, setVotingId] = useState<number | null>(null);
  const votingOn = votingId != null ? pet.requests.find((r) => r.id === votingId) ?? null : null;
  const [query, setQuery] = useState("");

  const onAsked = (result: AskResult) => {
    const title = result.request.title;
    const text =
      result.outcome === "created"
        ? es ? "Petición creada" : "Request created"
        : result.outcome === "voted"
          ? es ? "Ya estaba pedida: has sumado tu voto" : "Already requested: your vote was added"
          : result.outcome === "updated"
            ? es ? "Cambios guardados" : "Changes saved"
            : es ? "Ya la habías pedido" : "You had already asked for it";
    pushToast({ kind: result.outcome === "already_voted" ? "info" : "success", title: text, subject: title });
  };

  const inTab = useMemo(() => filterRequests(pet.requests, filter), [pet.requests, filter]);
  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return inTab;
    return inTab.filter(
      (r) => r.title.toLocaleLowerCase().includes(q) || r.created_by.toLocaleLowerCase().includes(q),
    );
  }, [inTab, query]);
  const count = (f: PeticionesFilter) =>
    pet.loaded ? filterRequests(pet.requests, f).length : undefined;

  if (account.loading) return null;

  if (!account.status?.server_url || !connected) {
    const noServer = !account.status?.server_url;
    return (
      <div style={{ height: "100%", overflowY: "auto" }}>
        <TransferEmpty
          icon={Inbox}
          title={noServer ? (es ? "Peticiones sin configurar" : "Requests not set up") : es ? "Conecta tu cuenta" : "Connect your account"}
          body={
            noServer
              ? es
                ? "Añade la dirección del servidor de peticiones en Ajustes para ver lo que pide el grupo, pedir títulos y votar."
                : "Add the request server's address in Settings to see what the group asks for, request titles and vote."
              : es
                ? "Entra con tu usuario de peticiones en Ajustes. Si no tienes, pídeselo al bot de Telegram con /peticiones."
                : "Sign in with your request account in Settings. No account? Ask the Telegram bot with /peticiones."
          }
          action={
            <Button variant="primary" icon={SettingsIcon} onClick={onOpenSettings}>
              {es ? "Ir a Ajustes" : "Open Settings"}
            </Button>
          }
        />
      </div>
    );
  }

  const saveVote = async (r: Peticion, wish: PeticionWish) => {
    const result = await pet.vote(r, wish);
    // On an error the dialog closes too: the message shows above the list.
    setVotingId(null);
    if (!result) return;
    rememberQuality(wish.quality);
    pushToast({
      kind: "success",
      title: r.voted_by_me ? (es ? "Cambios guardados" : "Changes saved") : es ? "Voto sumado" : "Vote added",
      subject: r.title,
    });
  };

  const saveNote = async (r: Peticion) => {
    if (await pet.setNote(r, note)) {
      setNoting(null);
      pushToast({ kind: "success", title: note.trim() ? (es ? "Nota guardada" : "Note saved") : es ? "Nota quitada" : "Note removed", subject: r.title });
    }
  };

  const reject = async (r: Peticion) => {
    if (await pet.setStatus(r, "rejected", reason)) {
      setRejecting(null);
      setReason("");
    }
  };

  return (
    <div
      style={{
        height: "100%",
        overflowY: "auto",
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
              { id: "mine", label: es ? "Mis votos" : "My votes", count: count("mine") },
              { id: "all", label: es ? "Todas" : "All", count: count("all") },
            ]}
          />
        }
        right={
          <>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as PeticionesSort)}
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
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {es ? s.es : s.en}
                </option>
              ))}
            </select>
            <label
              style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                flex: "1 1 160px",
                maxWidth: 260,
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
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setAsking(true)}>
              {es ? "Pedir" : "Request"}
            </Button>
          </>
        }
      />
      <TransferBody>
        {pet.error && (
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
        {!pet.loading && inTab.length > 0 && shown.length === 0 ? (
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
        ) : !pet.loading && inTab.length === 0 && !pet.error ? (
          <TransferEmpty
            icon={Inbox}
            title={
              filter === "mine"
                ? es ? "No has votado nada" : "You haven't voted yet"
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
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              gap: "20px 14px",
            }}
          >
            {shown.map((r) => (
              <PeticionCard
                key={r.id}
                r={r}
                // Position in the open list (in the chosen order), not after filtering by text.
                rank={filter === "open" ? inTab.indexOf(r) + 1 : null}
                es={es}
                staff={staff}
                busy={pet.busyId === r.id}
                autodl={autodl.marks.has(r.id)}
                autodlBusy={autodl.busyId === r.id}
                onAutodl={() => setAutodlFor(r)}
                rejecting={rejecting === r.id}
                reason={reason}
                onReason={setReason}
                onVote={() => (r.voted_by_me ? void pet.unvote(r) : setVotingId(r.id))}
                onEditVote={() => setVotingId(r.id)}
                onStatus={(s) => void pet.setStatus(r, s)}
                onStartReject={() => {
                  setRejecting(r.id);
                  setReason("");
                }}
                onCancelReject={() => setRejecting(null)}
                onReject={() => void reject(r)}
                noting={noting === r.id}
                note={note}
                onNote={setNote}
                onStartNote={() => {
                  setNoting(r.id);
                  setRejecting(null);
                  setNote(r.admin_note ?? "");
                }}
                onCancelNote={() => setNoting(null)}
                onSaveNote={() => void saveNote(r)}
              />
            ))}
          </div>
        )}
      </TransferBody>
      {autodlFor && (
        <PeticionAutodlDialog
          language={language}
          request={autodlFor}
          currentProfile={autodl.marks.get(autodlFor.id) ?? null}
          busy={autodl.busyId === autodlFor.id}
          onSave={(profileId) => void saveAutodl(autodlFor, profileId)}
          onClose={() => setAutodlFor(null)}
        />
      )}
      {votingOn && (
        <PeticionVoteDialog
          language={language}
          request={votingOn}
          busy={pet.busyId === votingOn.id}
          onSave={(wish) => void saveVote(votingOn, wish)}
          onClose={() => setVotingId(null)}
        />
      )}
      {asking && (
        <PeticionAskModal
          language={language}
          search={pet.search}
          seasons={pet.seasons}
          onAsk={pet.ask}
          onDone={onAsked}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}

interface PeticionCardProps {
  r: Peticion;
  /** 1-based position in the open list, or null. */
  rank: number | null;
  es: boolean;
  staff: boolean;
  busy: boolean;
  /** Marked to download by itself once it's on the FTP. */
  autodl: boolean;
  autodlBusy: boolean;
  onAutodl: () => void;
  rejecting: boolean;
  reason: string;
  onReason: (v: string) => void;
  onVote: () => void;
  /** Change the quality or note of my vote. */
  onEditVote: () => void;
  onStatus: (s: PeticionStatus) => void;
  onStartReject: () => void;
  onCancelReject: () => void;
  onReject: () => void;
  noting: boolean;
  note: string;
  onNote: (v: string) => void;
  onStartNote: () => void;
  onCancelNote: () => void;
  onSaveNote: () => void;
}

const pill: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  minHeight: 22,
  padding: "0.16rem 0.5rem",
  borderRadius: 999,
  border: "1px solid color-mix(in srgb, white 16%, transparent)",
  color: "#fff",
  fontSize: 11,
  fontWeight: 800,
  lineHeight: 1,
  whiteSpace: "nowrap",
  boxShadow: "0 2px 8px color-mix(in srgb, black 40%, transparent)",
  backdropFilter: "blur(6px)",
  WebkitBackdropFilter: "blur(6px)",
};

const STATUS_BG: Record<PeticionStatus, string> = {
  pending: "color-mix(in srgb, black 72%, transparent)",
  accepted: "color-mix(in srgb, var(--color-primary) 85%, black 10%)",
  uploaded: "color-mix(in srgb, var(--color-success) 80%, black 12%)",
  rejected: "color-mix(in srgb, var(--color-danger) 80%, black 12%)",
};

function PeticionCard({
  r,
  rank,
  es,
  staff,
  busy,
  autodl,
  autodlBusy,
  onAutodl,
  rejecting,
  reason,
  onReason,
  onVote,
  onEditVote,
  onStatus,
  onStartReject,
  onCancelReject,
  onReject,
  noting,
  note,
  onNote,
  onStartNote,
  onCancelNote,
  onSaveNote,
}: PeticionCardProps) {
  const meta = STATUS_META[r.status];
  const StatusIcon = meta.icon;
  const open = isOpen(r.status);
  const seasonCode =
    r.media_type === "tv" && r.season != null
      ? r.season === 0
        ? es ? "Especiales" : "Specials"
        : `${es ? "T" : "S"}${String(r.season).padStart(2, "0")}`
      : null;
  const date = new Date(r.created_at * 1000).toLocaleDateString(es ? "es-ES" : "en-GB", {
    day: "numeric",
    month: "short",
  });
  // Removing the only vote on a pending request deletes it on the server, so
  // that click asks first instead of making the card vanish.
  const lastVote = r.status === "pending" && r.voted_by_me && r.votes <= 1;
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  useEffect(() => {
    if (!lastVote) setConfirmWithdraw(false);
  }, [lastVote]);
  const clickVote = () => {
    if (lastVote) setConfirmWithdraw(true);
    else onVote();
  };
  const badges = qualityBadges(r);
  const memberNotes = (r.voters ?? []).filter((v) => v.note);
  const canEditVote = open && r.voted_by_me;
  const autodlLabel = autodl
    ? es
      ? "Se descargará sola cuando esté en el FTP. Pulsa para cambiar el perfil o desactivarlo."
      : "It will download by itself once it's on the FTP. Click to change the profile or turn it off."
    : es
      ? "Descargar automáticamente cuando esté en el FTP"
      : "Download automatically once it's on the FTP";
  const voteLabel = !open
    ? `${r.votes} ${es ? "votos" : "votes"}`
    : r.voted_by_me
      ? lastVote
        ? es ? "Quitar mi voto (retira la petición)" : "Remove my vote (withdraws the request)"
        : es ? "Quitar mi voto" : "Remove my vote"
      : es ? "Votar" : "Vote";

  return (
    <article
      className="media-card"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minWidth: 0,
        opacity: busy ? 0.6 : 1,
        transition: "opacity 0.15s ease",
      }}
    >
      <div
        className="media-card-poster"
        style={{
          position: "relative",
          aspectRatio: "2 / 3",
          borderRadius: "var(--radius-lg)",
          overflow: "hidden",
          background: "var(--color-surface-2)",
          border: "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
          transition: "border-color 0.18s ease, box-shadow 0.18s ease",
        }}
      >
        {r.poster_path ? (
          <img
            className="media-card-img loaded"
            loading="lazy"
            decoding="async"
            src={`${TMDB_IMG}${r.poster_path}`}
            alt={r.title}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
              filter: r.status === "rejected" ? "grayscale(0.85)" : undefined,
              transition: "transform 0.2s ease",
            }}
          />
        ) : (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--color-text-muted)",
            }}
          >
            {r.media_type === "tv" ? (
              <Tv2 size={34} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <Clapperboard size={34} strokeWidth={1.8} aria-hidden="true" />
            )}
          </div>
        )}
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "linear-gradient(to top, rgba(0,0,0,0.78) 0%, transparent 42%)",
            pointerEvents: "none",
          }}
        />
        <div style={{ position: "absolute", top: 8, left: 8, right: 8, display: "flex", justifyContent: "space-between", gap: 6 }}>
          <span style={{ ...pill, background: STATUS_BG[r.status] }}>
            <StatusIcon size={12} strokeWidth={2.6} aria-hidden="true" />
            {es ? meta.es : meta.en}
          </span>
          {seasonCode && <span style={{ ...pill, background: "color-mix(in srgb, black 72%, transparent)" }}>{seasonCode}</span>}
        </div>
        <button
          type="button"
          onClick={clickVote}
          disabled={busy || !open}
          aria-pressed={open ? r.voted_by_me : undefined}
          aria-label={voteLabel}
          title={voteLabel}
          style={{
            ...pill,
            position: "absolute",
            left: 8,
            bottom: 8,
            minHeight: 32,
            padding: "0 12px",
            gap: 6,
            fontSize: 13,
            fontFamily: "inherit",
            cursor: open ? "pointer" : "default",
            background: r.voted_by_me
              ? "var(--color-primary)"
              : "color-mix(in srgb, black 62%, transparent)",
            borderColor: r.voted_by_me
              ? "color-mix(in srgb, white 30%, transparent)"
              : "color-mix(in srgb, white 22%, transparent)",
            transition: "background 0.15s ease, transform 0.1s ease",
          }}
        >
          <ThumbsUp
            size={15}
            strokeWidth={2.4}
            fill={r.voted_by_me ? "currentColor" : "none"}
            aria-hidden="true"
          />
          {r.votes}
        </button>
        {(canAutodl(r) || autodl) && (
          <button
            type="button"
            onClick={onAutodl}
            disabled={autodlBusy}
            aria-pressed={autodl}
            aria-label={autodlLabel}
            title={autodlLabel}
            style={{
              ...pill,
              position: "absolute",
              right: 8,
              bottom: 8,
              minHeight: 32,
              minWidth: 32,
              padding: "0 9px",
              justifyContent: "center",
              fontFamily: "inherit",
              cursor: autodlBusy ? "wait" : "pointer",
              opacity: autodlBusy ? 0.6 : 1,
              background: autodl
                ? "color-mix(in srgb, var(--color-success) 85%, black 10%)"
                : "color-mix(in srgb, black 62%, transparent)",
              borderColor: autodl
                ? "color-mix(in srgb, white 30%, transparent)"
                : "color-mix(in srgb, white 22%, transparent)",
              transition: "background 0.15s ease",
            }}
          >
            <Download size={15} strokeWidth={2.4} aria-hidden="true" />
            {autodl && <span style={{ fontSize: 12 }}>Auto</span>}
          </button>
        )}
      </div>

      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <div
          title={r.title}
          style={{
            fontSize: 13,
            fontWeight: 700,
            color: "var(--color-text)",
            lineHeight: 1.3,
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 2,
            overflow: "hidden",
            overflowWrap: "anywhere",
          }}
        >
          {rank != null && rank > 0 && (
            <span
              title={es ? `Puesto ${rank}` : `Rank ${rank}`}
              style={{ color: "var(--color-primary)", fontVariantNumeric: "tabular-nums", marginRight: 5 }}
            >
              #{rank}
            </span>
          )}
          {r.title}
        </div>
        <div
          style={{
            fontSize: 12,
            color: "var(--color-text-muted)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={es ? `Pedida por ${r.created_by} el ${date}` : `Asked by ${r.created_by} on ${date}`}
        >
          {r.year ? `${r.year} · ` : ""}
          {r.created_by} · {date}
        </div>
        {(badges.length > 0 || canEditVote) && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, marginTop: 3 }}>
            {badges.map((b) => (
              <span
                key={b.quality}
                title={`${b.count} ${b.count === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"} · ${b.quality === "uhd" ? "2160p" : "1080p"}`}
                style={{
                  padding: "2px 7px",
                  borderRadius: 5,
                  fontSize: 11,
                  fontWeight: 800,
                  lineHeight: 1.35,
                  color: b.quality === "uhd" ? "#fff" : "var(--color-text)",
                  background: b.quality === "uhd" ? "var(--color-primary)" : "var(--color-surface-2)",
                  border: `1px solid ${b.quality === "uhd" ? "transparent" : "var(--color-border)"}`,
                }}
              >
                {b.label}
              </span>
            ))}
            {canEditVote && (
              <button
                type="button"
                onClick={onEditVote}
                disabled={busy}
                aria-label={es ? `Cambiar mi voto en ${r.title}` : `Change my vote on ${r.title}`}
                style={{
                  background: "none",
                  border: "none",
                  padding: "2px 2px",
                  fontFamily: "inherit",
                  fontSize: 12,
                  color: "var(--color-primary)",
                  cursor: "pointer",
                  transition: "color 0.15s ease",
                }}
              >
                {es ? "Cambiar" : "Change"}
              </button>
            )}
          </div>
        )}
        {memberNotes.map((v) => (
          <div
            key={v.username}
            title={`${v.username}: ${v.note}`}
            style={{
              marginTop: 4,
              padding: "5px 8px",
              borderRadius: "var(--radius)",
              fontSize: 12,
              lineHeight: 1.35,
              color: "var(--color-text)",
              background: "color-mix(in srgb, var(--color-primary) 12%, transparent)",
              border: "1px solid color-mix(in srgb, var(--color-primary) 30%, transparent)",
              overflowWrap: "anywhere",
            }}
          >
            <strong>{v.username}</strong>
            {v.quality ? ` (${v.quality.toUpperCase()})` : ""}: {v.note}
          </div>
        ))}
        {r.status === "rejected" && r.reject_reason && (
          <div
            title={r.reject_reason}
            style={{
              fontSize: 12,
              color: "var(--color-danger)",
              lineHeight: 1.35,
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: 2,
              overflow: "hidden",
              overflowWrap: "anywhere",
            }}
          >
            {r.reject_reason}
          </div>
        )}
        {r.admin_note && (
          <div
            title={r.admin_note}
            style={{
              marginTop: 4,
              padding: "5px 8px",
              borderRadius: "var(--radius)",
              fontSize: 12,
              lineHeight: 1.35,
              color: "var(--color-text)",
              background: "color-mix(in srgb, var(--color-warning) 10%, transparent)",
              border: "1px solid color-mix(in srgb, var(--color-warning) 30%, transparent)",
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: 3,
              overflow: "hidden",
              overflowWrap: "anywhere",
            }}
          >
            <StickyNote
              size={11}
              strokeWidth={2.4}
              aria-label={es ? "Nota" : "Note"}
              style={{ color: "var(--color-warning)", marginRight: 5, verticalAlign: "-1px" }}
            />
            {r.admin_note}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmWithdraw}
        title={es ? "Retirar la petición" : "Withdraw the request"}
        description={
          es
            ? `Tu voto es el único de «${r.title}». Si lo quitas, la petición se retira y desaparece de la lista.`
            : `Yours is the only vote on "${r.title}". Removing it withdraws the request.`
        }
        confirmLabel={es ? "Retirar" : "Withdraw"}
        cancelLabel={es ? "Mantener" : "Keep"}
        onCancel={() => setConfirmWithdraw(false)}
        onConfirm={() => {
          setConfirmWithdraw(false);
          onVote();
        }}
      />

      {staff &&
        (noting ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <textarea
              autoFocus
              value={note}
              maxLength={300}
              rows={3}
              onChange={(e) => onNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSaveNote();
                }
                if (e.key === "Escape") onCancelNote();
              }}
              placeholder={es ? "Nota para todos (vacía = quitar)" : "Note for everyone (empty = remove)"}
              aria-label={es ? "Nota de la petición" : "Request note"}
              style={{ ...formInputStandard, width: "100%", boxSizing: "border-box", fontSize: 13, resize: "vertical", fontFamily: "inherit" }}
            />
            <div style={{ display: "flex", gap: 6 }}>
              <Button size="sm" variant="primary" disabled={busy} onClick={onSaveNote} style={{ flex: 1 }}>
                {es ? "Guardar nota" : "Save note"}
              </Button>
              <IconButton size="sm" variant="ghost" icon={X} label={es ? "Cancelar" : "Cancel"} onClick={onCancelNote} />
            </div>
          </div>
        ) : rejecting ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              autoFocus
              value={reason}
              maxLength={300}
              onChange={(e) => onReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onReject();
                if (e.key === "Escape") onCancelReject();
              }}
              placeholder={es ? "Motivo (opcional)" : "Reason (optional)"}
              aria-label={es ? "Motivo del rechazo" : "Reject reason"}
              style={{ ...formInputStandard, width: "100%", boxSizing: "border-box", fontSize: 13 }}
            />
            <div style={{ display: "flex", gap: 6 }}>
              <Button size="sm" variant="danger" disabled={busy} onClick={onReject} style={{ flex: 1 }}>
                {es ? "Rechazar" : "Reject"}
              </Button>
              <IconButton size="sm" variant="ghost" icon={X} label={es ? "Cancelar" : "Cancel"} onClick={onCancelReject} />
            </div>
          </div>
        ) : (
          <div
            role="group"
            aria-label={es ? "Gestionar petición" : "Manage request"}
            style={{ display: "flex", gap: 6 }}
          >
            {r.status === "pending" && (
              <IconButton size="sm" icon={Check} label={es ? "Aceptar" : "Accept"} disabled={busy} onClick={() => onStatus("accepted")} />
            )}
            {open && (
              <IconButton size="sm" icon={Upload} label={es ? "Marcar como subida" : "Mark as uploaded"} disabled={busy} onClick={() => onStatus("uploaded")} />
            )}
            {open && (
              <IconButton size="sm" variant="ghost" icon={X} label={es ? "Rechazar" : "Reject"} disabled={busy} onClick={onStartReject} />
            )}
            {!open && (
              <IconButton size="sm" variant="ghost" icon={RotateCcw} label={es ? "Reabrir" : "Reopen"} disabled={busy} onClick={() => onStatus("pending")} />
            )}
            <IconButton
              size="sm"
              variant="ghost"
              icon={StickyNote}
              label={r.admin_note ? (es ? "Editar nota" : "Edit note") : es ? "Añadir nota" : "Add note"}
              disabled={busy}
              onClick={onStartNote}
            />
          </div>
        ))}
    </article>
  );
}
