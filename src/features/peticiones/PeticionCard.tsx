import "./peticionCard.css";
import { useEffect, useState, type CSSProperties } from "react";
import {
  CalendarClock,
  Check,
  CircleCheck,
  Clapperboard,
  Clock,
  Hourglass,
  MessageSquare,
  StickyNote,
  ThumbsUp,
  Tv2,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import { AccountDot } from "../accounts/AccountTag";
import type { FtpAccountSummary } from "../accounts/types";
import { canAutodl } from "./autodl";
import PlatformBadge from "../discover/PlatformBadge";
import type { DiscoverProvider } from "../discover/types";
import { PROVIDER_LIST } from "../../utils/providers";
import { isFuture, isOpen, platformIds, qualityBadges, releaseShort, releaseText, type Peticion, type PeticionStatus } from "./types";

export const TMDB_IMG = "https://image.tmdb.org/t/p/w342";

const STATUS_META: Record<PeticionStatus, { icon: LucideIcon; es: string; en: string }> = {
  pending: { icon: Clock, es: "Pendiente", en: "Pending" },
  accepted: { icon: Check, es: "Aceptada", en: "Accepted" },
  uploaded: { icon: CircleCheck, es: "Subida", en: "Uploaded" },
  rejected: { icon: X, es: "Rechazada", en: "Rejected" },
};

export const pill: CSSProperties = {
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

/** The state as it is shown: an ask without its yes is not «Pendiente» yet. */
export function stateOf(r: Peticion): { icon: LucideIcon; es: string; en: string; background: string } {
  if (r.waiting) {
    return { icon: Hourglass, es: "Por aprobar", en: "To approve", background: "color-mix(in srgb, var(--color-warning) 70%, black 30%)" };
  }
  return { ...STATUS_META[r.status], background: STATUS_BG[r.status] };
}

export function seasonCode(r: Peticion, es: boolean): string | null {
  if (r.media_type !== "tv" || r.season == null) return null;
  if (r.season === 0) return es ? "Especiales" : "Specials";
  return `${es ? "T" : "S"}${String(r.season).padStart(2, "0")}`;
}

/** "UHD 2" "HD 1": what people chose. */
export function QualityBadges({ r, es }: { r: Peticion; es: boolean }) {
  return (
    <>
      {qualityBadges(r).map((b) => (
        <span
          key={b.quality}
          title={`${b.count} ${b.count === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"} · ${b.quality === "uhd" ? "2160p" : "1080p"}`}
          style={{
            padding: "2px 7px",
            borderRadius: 5,
            fontSize: 11,
            fontWeight: 800,
            lineHeight: 1.35,
            whiteSpace: "nowrap",
            color: b.quality === "uhd" ? "#fff" : "var(--color-text)",
            background: b.quality === "uhd" ? "var(--color-primary)" : "var(--color-surface-2)",
            border: `1px solid ${b.quality === "uhd" ? "transparent" : "var(--color-border)"}`,
          }}
        >
          {b.label}
        </span>
      ))}
    </>
  );
}

/** Not out yet, whatever its state: accepting it doesn't change that. */
export function FuturePill({ es }: { es: boolean }) {
  return (
    <span style={{ ...pill, boxShadow: "none", color: "#1a1a1a", borderColor: "transparent", background: "#f6bd4b" }}>
      <CalendarClock size={12} strokeWidth={2.6} aria-hidden="true" />
      {es ? "Futura" : "Upcoming"}
    </span>
  );
}

/** At the foot of a future one's poster: that it is, and when it comes out. */
function Upcoming({ r, es }: { r: Peticion; es: boolean }) {
  if (!isFuture(r)) return null;
  return (
    <span
      data-peticion-future
      title={releaseText(r, es) ?? undefined}
      style={{ position: "absolute", bottom: 8, left: 8, right: 8, display: "grid", gap: 5, justifyItems: "start" }}
    >
      <FuturePill es={es} />
      <span style={{ ...line, maxWidth: "100%", color: "#fff", fontSize: 11.5, fontWeight: 600, lineHeight: 1.3 }}>{releaseShort(r, es)}</span>
    </span>
  );
}

/** Most logos on a poster; the rest are in the details. */
const MAX_LOGOS = 4;

/** Where an open request can be watched now, at the foot of its poster. */
function Platforms({ r, es, providers }: { r: Peticion; es: boolean; providers: Map<number, DiscoverProvider> }) {
  const names = r.platforms ?? [];
  if (!isOpen(r.status) || isFuture(r) || names.length === 0) return null;
  const ids = platformIds(names, [
    ...[...providers.values()].map((p) => ({ id: p.provider_id, name: p.provider_name })),
    ...PROVIDER_LIST,
  ]);
  const text = [r.release_state === "rent" && (es ? "Alquiler" : "Rent"), ids.length === 0 && names[0]].filter(Boolean).join(" · ");
  const label = releaseText(r, es) ?? undefined;
  return (
    <span
      data-peticion-platforms
      role="img"
      aria-label={label}
      title={label}
      style={{ position: "absolute", bottom: 8, left: 8, right: 8, display: "flex", alignItems: "center", gap: 4 }}
    >
      {text && (
        <span style={{ ...pill, minWidth: 0, background: "color-mix(in srgb, black 72%, transparent)" }}>
          <span style={{ ...line, lineHeight: 1.3 }}>{text}</span>
        </span>
      )}
      {ids.slice(0, r.release_state === "rent" ? MAX_LOGOS - 2 : MAX_LOGOS).map((id) => (
        <PlatformBadge key={id} providerId={id} providers={providers} size={24} />
      ))}
    </span>
  );
}

interface PeticionCardProps {
  r: Peticion;
  /** TMDB's platforms by id, for the logos. */
  providers: Map<number, DiscoverProvider>;
  /** 1-based position in the open list, or null. */
  rank: number | null;
  es: boolean;
  /** Set when there are requests from more than one FTP. */
  ftp?: FtpAccountSummary;
  busy: boolean;
  /** Marked to download by itself once it's on the FTP. */
  autodl: boolean;
  autodlBusy: boolean;
  onAutodl: () => void;
  onVote: () => void;
  onOpen: () => void;
}

const line: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

/** Poster, three lines and the two actions, always: every card is the same height. Notes,
 *  reasons and the staff's buttons are in the details, one click away. */
export default function PeticionCard({ r, providers, rank, es, ftp, busy, autodl, autodlBusy, onAutodl, onVote, onOpen }: PeticionCardProps) {
  const meta = stateOf(r);
  const StatusIcon = meta.icon;
  const open = isOpen(r.status);
  const season = seasonCode(r, es);
  const date = new Date(r.created_at * 1000).toLocaleDateString(es ? "es-ES" : "en-GB", {
    day: "numeric",
    month: "short",
  });
  // Removing the only vote on a pending request deletes it on the server, so
  // that click asks first instead of making the card vanish.
  const lastVote = r.status === "pending" && r.voted_by_me && (r.waiting || r.votes <= 1);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgBroken, setImgBroken] = useState(false);
  const poster = r.poster_path && !imgBroken ? `${TMDB_IMG}${r.poster_path}` : null;
  useEffect(() => {
    if (!lastVote) setConfirmWithdraw(false);
  }, [lastVote]);
  const clickVote = () => {
    if (lastVote) setConfirmWithdraw(true);
    else onVote();
  };
  const hasQuality = qualityBadges(r).length > 0;
  const memberNotes = (r.voters ?? []).filter((v) => v.note).length;
  const autodlLabel = autodl
    ? es
      ? "Se descargará sola cuando esté en el FTP. Pulsa para cambiar el perfil o desactivarlo."
      : "It will download by itself once it's on the FTP. Click to change the profile or turn it off."
    : es
      ? "Descargar automáticamente cuando esté en el FTP"
      : "Download automatically once it's on the FTP";
  const voteLabel = r.waiting
    ? es ? "Retirar la petición" : "Withdraw the request"
    : !open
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
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: "0.4rem",
        minWidth: 0,
        opacity: busy ? 0.6 : 1,
        transition: "opacity 0.15s ease",
      }}
    >
      {/* Covers the card; voting and auto-download sit above it. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={es ? `Ver la petición de ${r.title}` : `See the request for ${r.title}`}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 1,
          background: "none",
          border: "none",
          padding: 0,
          borderRadius: "var(--radius-lg)",
          cursor: "pointer",
        }}
      />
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
        {poster ? (
          <img
            className={`media-card-img ${imgLoaded ? "loaded" : ""}`}
            loading="lazy"
            decoding="async"
            src={poster}
            alt={r.title}
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgBroken(true)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
              filter: r.status === "rejected" ? "grayscale(0.85)" : undefined,
              opacity: imgLoaded ? 1 : 0,
              transition: "opacity 0.3s ease, transform 0.2s ease",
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
          <span style={{ ...pill, background: meta.background }}>
            <StatusIcon size={12} strokeWidth={2.6} aria-hidden="true" />
            {es ? meta.es : meta.en}
          </span>
          {season && <span style={{ ...pill, background: "color-mix(in srgb, black 72%, transparent)" }}>{season}</span>}
        </div>
        {ftp && (
          <span
            title={`FTP · ${ftp.name}`}
            data-peticion-ftp={ftp.id}
            style={{
              ...pill,
              position: "absolute",
              top: 36,
              left: 8,
              maxWidth: "calc(100% - 16px)",
              background: "color-mix(in srgb, black 72%, transparent)",
            }}
          >
            <AccountDot color={ftp.color} size={7} onDark />
            <span style={{ ...line, lineHeight: 1.3 }}>{ftp.name}</span>
          </span>
        )}
        <Platforms r={r} es={es} providers={providers} />
        <Upcoming r={r} es={es} />
      </div>

      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "0.15rem", padding: "0 0.1rem" }}>
        <div title={r.title} style={{ ...line, fontSize: "0.78rem", fontWeight: 600, color: "var(--color-text)", lineHeight: 1.3 }}>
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
        <div style={{ ...line, fontSize: "0.7rem", lineHeight: 1.4, color: "var(--color-text-muted)" }}>
          {r.year ? `${r.year} · ` : ""}
          {r.created_by} · {date}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5, height: 22, color: "var(--color-text-muted)" }}>
          {hasQuality ? (
            <QualityBadges r={r} es={es} />
          ) : (
            <span style={{ ...line, fontSize: 12 }}>{es ? "Sin calidad indicada" : "No quality given"}</span>
          )}
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12, flexShrink: 0 }}>
            {memberNotes > 0 && (
              <span
                title={es ? "Notas de quien la pide" : "Notes from who asked"}
                style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--color-primary)", fontWeight: 700 }}
              >
                <MessageSquare size={13} strokeWidth={2.4} aria-hidden="true" />
                {memberNotes}
              </span>
            )}
            {r.admin_note && (
              <StickyNote size={13} strokeWidth={2.4} aria-label={es ? "Tiene nota del equipo" : "Has a staff note"} style={{ color: "var(--color-warning)" }} />
            )}
          </span>
        </div>
      </div>

      <div className="peticion-actions">
        <button
          type="button"
          className="peticion-vote"
          onClick={clickVote}
          disabled={busy || !open}
          aria-pressed={open ? r.voted_by_me : undefined}
          aria-label={voteLabel}
          title={voteLabel}
        >
          <ThumbsUp size={15} strokeWidth={2.4} fill={r.voted_by_me ? "currentColor" : "none"} aria-hidden="true" />
          {r.waiting ? (es ? "Retirar" : "Withdraw") : r.votes}
        </button>
        {(canAutodl(r) || autodl) && (
          <button
            type="button"
            className="peticion-auto"
            onClick={onAutodl}
            disabled={autodlBusy}
            aria-pressed={autodl}
            aria-label={autodlLabel}
            title={autodlLabel}
          >
            <Zap size={15} strokeWidth={2.4} fill={autodl ? "currentColor" : "none"} aria-hidden="true" />
            Auto
          </button>
        )}
      </div>

      <ConfirmDialog
        open={confirmWithdraw}
        title={es ? "Retirar la petición" : "Withdraw the request"}
        description={
          r.waiting
            ? es
              ? `«${r.title}» todavía está sin aprobar. Si la retiras, no se pedirá.`
              : `"${r.title}" still needs approval. If you withdraw it, it won't be requested.`
            : es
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
    </article>
  );
}
