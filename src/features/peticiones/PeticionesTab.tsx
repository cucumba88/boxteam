import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Check,
  CircleCheck,
  Clapperboard,
  Clock,
  Inbox,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  ThumbsUp,
  Tv2,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { pushToast } from "../../components/Toaster";
import { formInputStandard } from "../../lib/formStyles";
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
import {
  isOpen,
  isStaffRole,
  type AskResult,
  type Peticion,
  type PeticionStatus,
  type PeticionesFilter,
} from "./types";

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
  const pet = usePeticiones(filter, connected);
  const [asking, setAsking] = useState(false);
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [query, setQuery] = useState("");

  const onAsked = (result: AskResult) => {
    const title = result.request.title;
    const text =
      result.outcome === "created"
        ? es ? "Petición creada" : "Request created"
        : result.outcome === "voted"
          ? es ? "Ya estaba pedida: has sumado tu voto" : "Already requested: your vote was added"
          : es ? "Ya la habías pedido" : "You had already asked for it";
    pushToast({ kind: result.outcome === "already_voted" ? "info" : "success", title: text, subject: title });
  };

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return pet.requests;
    return pet.requests.filter(
      (r) => r.title.toLocaleLowerCase().includes(q) || r.created_by.toLocaleLowerCase().includes(q),
    );
  }, [pet.requests, query]);
  const counts = pet.requests.length;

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
              { id: "open", label: es ? "Abiertas" : "Open", count: filter === "open" ? counts : undefined },
              { id: "mine", label: es ? "Mis votos" : "My votes", count: filter === "mine" ? counts : undefined },
              { id: "all", label: es ? "Todas" : "All", count: filter === "all" ? counts : undefined },
            ]}
          />
        }
        right={
          <>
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
        {!pet.loading && pet.requests.length > 0 && shown.length === 0 ? (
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
        ) : !pet.loading && pet.requests.length === 0 && !pet.error ? (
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
                es={es}
                staff={staff}
                busy={pet.busyId === r.id}
                rejecting={rejecting === r.id}
                reason={reason}
                onReason={setReason}
                onVote={() => void (r.voted_by_me ? pet.unvote(r) : pet.vote(r))}
                onStatus={(s) => void pet.setStatus(r, s)}
                onStartReject={() => {
                  setRejecting(r.id);
                  setReason("");
                }}
                onCancelReject={() => setRejecting(null)}
                onReject={() => void reject(r)}
              />
            ))}
          </div>
        )}
      </TransferBody>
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
  es: boolean;
  staff: boolean;
  busy: boolean;
  rejecting: boolean;
  reason: string;
  onReason: (v: string) => void;
  onVote: () => void;
  onStatus: (s: PeticionStatus) => void;
  onStartReject: () => void;
  onCancelReject: () => void;
  onReject: () => void;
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
  es,
  staff,
  busy,
  rejecting,
  reason,
  onReason,
  onVote,
  onStatus,
  onStartReject,
  onCancelReject,
  onReject,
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
      </div>

      {confirmWithdraw && (
        <div
          role="alertdialog"
          aria-label={es ? "Retirar la petición" : "Withdraw the request"}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            padding: 10,
            borderRadius: "var(--radius)",
            border: "1px solid color-mix(in srgb, var(--color-danger) 35%, transparent)",
            background: "color-mix(in srgb, var(--color-danger) 8%, transparent)",
            fontSize: 12,
            color: "var(--color-text)",
            lineHeight: 1.4,
          }}
        >
          <span>
            {es
              ? "Eres el único voto. Si lo quitas, la petición se retira y desaparece."
              : "Yours is the only vote. Removing it withdraws the request."}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setConfirmWithdraw(false);
                onVote();
              }}
              style={{ flex: 1 }}
            >
              {es ? "Retirar" : "Withdraw"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmWithdraw(false)}>
              {es ? "Mantener" : "Keep"}
            </Button>
          </div>
        </div>
      )}

      {staff &&
        (rejecting ? (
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
          </div>
        ))}
    </article>
  );
}
