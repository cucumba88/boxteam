import { useMemo, useState } from "react";
import {
  Check,
  CircleCheck,
  Clock,
  Inbox,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings as SettingsIcon,
  ThumbsUp,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import Button from "../../components/ui/Button";
import StatusBadge, { type BadgeTone } from "../../components/ui/StatusBadge";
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

const TMDB_IMG = "https://image.tmdb.org/t/p/w154";

interface PeticionesTabProps {
  language: AppLanguage;
  /** Opens Settings on the Peticiones section. */
  onOpenSettings: () => void;
}

const STATUS_META: Record<PeticionStatus, { tone: BadgeTone; icon: LucideIcon; es: string; en: string }> = {
  pending: { tone: "neutral", icon: Clock, es: "Pendiente", en: "Pending" },
  accepted: { tone: "primary", icon: Check, es: "Aceptada", en: "Accepted" },
  uploaded: { tone: "success", icon: CircleCheck, es: "Subida", en: "Uploaded" },
  rejected: { tone: "danger", icon: X, es: "Rechazada", en: "Rejected" },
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

  const counts = useMemo(() => pet.requests.length, [pet.requests]);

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
        {!pet.loading && pet.requests.length === 0 && !pet.error ? (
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
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 330px), 1fr))",
              gap: 12,
            }}
          >
            {pet.requests.map((r) => (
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
  const open = isOpen(r.status);
  const kind =
    r.media_type === "tv"
      ? `${es ? "Serie" : "Series"} · ${r.season === 0 ? (es ? "Especiales" : "Specials") : `${es ? "Temporada" : "Season"} ${r.season}`}`
      : es ? "Película" : "Movie";
  const date = new Date(r.created_at * 1000).toLocaleDateString(es ? "es-ES" : "en-GB", {
    day: "numeric",
    month: "short",
  });
  return (
    <article
      style={{
        borderRadius: "var(--radius-lg)",
        border: "1px solid color-mix(in srgb, var(--color-border) 78%, transparent)",
        background: "var(--color-surface)",
        padding: 12,
        display: "flex",
        gap: 12,
        minWidth: 0,
        opacity: busy ? 0.7 : 1,
        transition: "opacity 0.15s ease",
      }}
    >
      {r.poster_path ? (
        <img
          loading="lazy"
          src={`${TMDB_IMG}${r.poster_path}`}
          alt=""
          style={{ width: 64, height: 96, objectFit: "cover", borderRadius: "var(--radius)", flexShrink: 0 }}
        />
      ) : (
        <div style={{ width: 64, height: 96, borderRadius: "var(--radius)", background: "var(--color-surface-2)", flexShrink: 0 }} />
      )}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              title={r.title}
              style={{
                fontSize: 14,
                fontWeight: 700,
                color: "var(--color-text)",
                lineHeight: 1.35,
                overflowWrap: "anywhere",
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: 2,
                overflow: "hidden",
              }}
            >
              {r.title}
              {r.year ? <span style={{ color: "var(--color-text-muted)", fontWeight: 500 }}> ({r.year})</span> : null}
            </div>
            <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 2 }}>{kind}</div>
          </div>
          <StatusBadge tone={meta.tone} icon={meta.icon} style={{ flexShrink: 0 }}>
            {es ? meta.es : meta.en}
          </StatusBadge>
        </div>
        <div style={{ fontSize: 12, color: "var(--color-text-muted)", overflowWrap: "anywhere" }}>
          {es ? `Pedida por ${r.created_by} · ${date}` : `Asked by ${r.created_by} · ${date}`}
        </div>
        {r.status === "rejected" && r.reject_reason && (
          <div style={{ fontSize: 12, color: "var(--color-danger)", overflowWrap: "anywhere" }}>
            {es ? "Motivo: " : "Reason: "}
            {r.reject_reason}
          </div>
        )}

        {rejecting ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 2 }}>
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
              style={{ ...formInputStandard, width: "100%", boxSizing: "border-box" }}
            />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Button size="sm" variant="danger" icon={X} disabled={busy} onClick={onReject}>
                {es ? "Rechazar" : "Reject"}
              </Button>
              <Button size="sm" variant="ghost" onClick={onCancelReject}>
                {es ? "Cancelar" : "Cancel"}
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: "auto" }}>
            {open ? (
              <Button
                size="sm"
                variant={r.voted_by_me ? "secondary" : "primary"}
                icon={ThumbsUp}
                disabled={busy}
                onClick={onVote}
                aria-pressed={r.voted_by_me}
                title={r.voted_by_me ? (es ? "Quitar mi voto" : "Remove my vote") : es ? "Votar" : "Vote"}
              >
                {r.votes} · {r.voted_by_me ? (es ? "Quitar voto" : "Unvote") : es ? "Votar" : "Vote"}
              </Button>
            ) : (
              <span style={{ fontSize: 12, color: "var(--color-text-muted)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                <ThumbsUp size={13} aria-hidden="true" /> {r.votes}
              </span>
            )}
            {staff && r.status === "pending" && (
              <Button size="sm" variant="secondary" icon={Check} disabled={busy} onClick={() => onStatus("accepted")}>
                {es ? "Aceptar" : "Accept"}
              </Button>
            )}
            {staff && open && (
              <Button size="sm" variant="secondary" icon={Upload} disabled={busy} onClick={() => onStatus("uploaded")}>
                {es ? "Subida" : "Uploaded"}
              </Button>
            )}
            {staff && open && (
              <Button size="sm" variant="ghost" icon={X} disabled={busy} onClick={onStartReject}>
                {es ? "Rechazar" : "Reject"}
              </Button>
            )}
            {staff && !open && (
              <Button size="sm" variant="ghost" icon={RotateCcw} disabled={busy} onClick={() => onStatus("pending")}>
                {es ? "Reabrir" : "Reopen"}
              </Button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
