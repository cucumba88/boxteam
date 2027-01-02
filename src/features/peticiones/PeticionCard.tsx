import "./peticionCard.css";
import { useState, type CSSProperties } from "react";
import {
  CalendarClock,
  Check,
  CircleCheck,
  Clapperboard,
  Clock,
  Hourglass,
  ThumbsUp,
  Tv2,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { AccountDot } from "../accounts/AccountTag";
import type { FtpAccountSummary } from "../accounts/types";
import { canAutodl } from "./autodl";
import PlatformBadge from "../discover/PlatformBadge";
import type { DiscoverProvider } from "../discover/types";
import { PROVIDER_LIST } from "../../utils/providers";
import { countryCodes, type Place } from "../../utils/countries";
import { cardSummary, isFuture, isLastVote, isOpen, placesOf, platformIds, qualityBadges, releaseLine, releaseText, statusWord, type Peticion, type PeticionStatus } from "./types";

export const TMDB_IMG = "https://image.tmdb.org/t/p/w342";

const STATUS_ICON: Record<PeticionStatus, LucideIcon> = { pending: Clock, accepted: Check, uploaded: CircleCheck, rejected: X };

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
  const words = { es: statusWord(r, true), en: statusWord(r, false) };
  if (r.waiting) return { icon: Hourglass, ...words, background: "color-mix(in srgb, var(--color-warning) 70%, black 30%)" };
  return { icon: STATUS_ICON[r.status], ...words, background: STATUS_BG[r.status] };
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

/** The colour of what is not out yet. On a poster, never on the page. */
const FUTURE_COLOR = "#f6bd4b";

/** Not out yet, whatever its state: accepting it doesn't change that. */
export function FuturePill({ es }: { es: boolean }) {
  return (
    <span style={{ ...pill, boxShadow: "none", color: "#1a1a1a", borderColor: "transparent", background: FUTURE_COLOR }}>
      <CalendarClock size={12} strokeWidth={2.6} aria-hidden="true" />
      {es ? "Futura" : "Upcoming"}
    </span>
  );
}

/** The platforms with a logo, each once; the ones nobody knows are left out. */
function withLogo(places: Place[], providers: Map<number, DiscoverProvider>): (Place & { id: number })[] {
  const known = [...[...providers.values()].map((p) => ({ id: p.provider_id, name: p.provider_name })), ...PROVIDER_LIST];
  const found = places.flatMap((p) => platformIds([p.name], known).map((id) => ({ ...p, id })));
  return found.filter((p, i) => found.findIndex((other) => other.id === p.id) === i);
}

/** Platforms by name as their logos, each with its country's code unless the
 *  next one shares it. `codes` off: where the words next to them say it. */
export function PlatformLogos({ places, providers, size, max, codes = true }: { places: Place[]; providers: Map<number, DiscoverProvider>; size: number; max: number; codes?: boolean }) {
  const shown = withLogo(places, providers).slice(0, max);
  const code = countryCodes(shown);
  return (
    <>
      {shown.map(({ id }, i) => {
        const logo = <PlatformBadge key={id} providerId={id} providers={providers} size={size} />;
        if (!codes || !code[i]) return logo;
        return (
          <span key={id} data-peticion-country={code[i]} style={{ display: "inline-flex", alignItems: "center", gap: 3, flex: "none" }}>
            {logo}
            {code[i]}
          </span>
        );
      })}
    </>
  );
}

/** Most logos on a poster; the rest are in the details. */
const MAX_LOGOS = 3;

/** Where an open request can be watched now. Each logo is its own piece of the
 *  line and «Alquiler» goes before them: when not all fit, the word stays. */
function Platforms({ r, es, providers }: { r: Peticion; es: boolean; providers: Map<number, DiscoverProvider> }) {
  const places = placesOf(r.platforms, r.platforms_at);
  if (!isOpen(r.status) || isFuture(r) || places.length === 0) return null;
  const known = withLogo(places, providers).length > 0;
  const unknown = !known && [places[0].name, places[0].countries[0]].filter(Boolean).join(" ");
  const text = [r.release_state === "rent" && (es ? "Alquiler" : "Rent"), unknown].filter(Boolean).join(" · ");
  return (
    <span data-peticion-platforms title={releaseText(r, es) ?? undefined} className="peticion-platforms">
      {text && <span>{text}</span>}
      <PlatformLogos places={places} providers={providers} size={18} max={MAX_LOGOS} />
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
  /** Votes, or takes the vote back. */
  onVote: () => void;
  onOpen: () => void;
}

/** The poster and, on it, the votes, the title and the state: one line, and
 *  before it when and where it comes out for a future one. It adapts to its own
 *  width: a line shows only the pieces that fit whole, the least important
 *  last, and a small poster says it shorter. All of it is in the card's name
 *  and in the details, one click away. */
export default function PeticionCard({ r, providers, rank, es, ftp, busy, autodl, autodlBusy, onAutodl, onVote, onOpen }: PeticionCardProps) {
  const meta = stateOf(r);
  const open = isOpen(r.status);
  const season = seasonCode(r, es);
  const release = isFuture(r) ? releaseLine(r, es) : null;
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgBroken, setImgBroken] = useState(false);
  const poster = r.poster_path && !imgBroken ? `${TMDB_IMG}${r.poster_path}` : null;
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
      ? isLastVote(r)
        ? es ? "Quitar mi voto (retira la petición)" : "Remove my vote (withdraws the request)"
        : es ? "Quitar mi voto" : "Remove my vote"
      : es ? "Votar" : "Vote";
  const name = season ? `${r.title} · ${season}` : r.title;

  return (
    <article className="media-card peticion-card" data-status={r.waiting ? "waiting" : r.status} data-future={release ? "" : undefined} data-busy={busy ? "" : undefined}>
      <div className="media-card-poster peticion-poster">
        {poster ? (
          <img
            className={`media-card-img ${imgLoaded ? "loaded" : ""}`}
            loading="lazy"
            decoding="async"
            src={poster}
            alt=""
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgBroken(true)}
            style={{ opacity: imgLoaded ? 1 : 0 }}
          />
        ) : (
          <span className="peticion-noposter">
            {r.media_type === "tv" ? <Tv2 size={38} strokeWidth={1.6} aria-hidden="true" /> : <Clapperboard size={38} strokeWidth={1.6} aria-hidden="true" />}
          </span>
        )}
        {/* A screen reader gets the button's name: this is the same, drawn. */}
        <div className="peticion-foot" aria-hidden="true">
          <div className="peticion-name">
            <span className="peticion-title" title={r.title}>
              {rank != null && rank > 0 && <span title={es ? `Puesto ${rank}` : `Rank ${rank}`}>#{rank}</span>}
              {r.title}
            </span>
            {/* Its own piece: a long title is cut, the season never. */}
            {season && <span className="peticion-season">{season}</span>}
          </div>
          <div className="peticion-lines">
            {release && (
              <span className="peticion-release" data-peticion-future title={releaseText(r, es) ?? undefined}>
                {/* Where it comes out, when it is a platform; else the calendar. */}
                {release.logos.length > 0 ? <PlatformLogos places={release.logos} providers={providers} size={16} max={2} /> : <CalendarClock size={13} strokeWidth={2.4} />}
                <span className="peticion-fit peticion-wide">
                  <span>{release.words[0]}</span>
                  {release.words[1] && <span>{release.words[1]}</span>}
                </span>
                <span className="peticion-narrow">{release.short}</span>
              </span>
            )}
            <span className="peticion-line">
              <span className="peticion-fit">
                <span className="peticion-state" title={es ? meta.es : meta.en}>
                  <meta.icon size={12} strokeWidth={2.8} />
                  <span>{es ? meta.es : meta.en}</span>
                </span>
                <Platforms r={r} es={es} providers={providers} />
                {qualityBadges(r).map((b) => (
                  <span key={b.quality} className="peticion-q" data-q={b.quality}>
                    {b.label}
                  </span>
                ))}
              </span>
              {autodl && <Zap className="peticion-bolt" size={14} strokeWidth={2.4} fill="currentColor" />}
            </span>
          </div>
        </div>
      </div>
      {/* Covers the card; voting and auto-download sit above it. */}
      <button
        type="button"
        className="peticion-open"
        onClick={onOpen}
        aria-label={`${es ? `Ver la petición de ${name}` : `See the request for ${name}`}. ${cardSummary(r, es, autodl)}`}
      />
      {ftp && (
        <span title={`FTP · ${ftp.name}`} data-peticion-ftp={ftp.id} className="peticion-ftp" style={pill}>
          <AccountDot color={ftp.color} size={7} onDark />
          <span>{ftp.name}</span>
        </span>
      )}
      <button
        type="button"
        className="peticion-vote"
        onClick={onVote}
        disabled={busy || !open}
        aria-pressed={open ? r.voted_by_me : undefined}
        aria-label={voteLabel}
        data-tip={voteLabel}
      >
        <ThumbsUp size={14} strokeWidth={2.4} fill={r.voted_by_me ? "currentColor" : "none"} aria-hidden="true" />
        {r.waiting ? (es ? "Retirar" : "Withdraw") : r.votes}
      </button>
      {/* Only where there is a pointer to hover with: by touch it is in the details. */}
      {(canAutodl(r) || autodl) && (
        <button type="button" className="peticion-auto" onClick={onAutodl} disabled={autodlBusy} aria-pressed={autodl} aria-label={autodlLabel} data-tip={autodlLabel}>
          <Zap size={15} strokeWidth={2.4} fill={autodl ? "currentColor" : "none"} aria-hidden="true" />
        </button>
      )}
    </article>
  );
}
