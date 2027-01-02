import { useBackClose } from "../../lib/backClose";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Clapperboard, RotateCcw, StickyNote, ThumbsUp, Tv2, Undo2, Upload, X, Zap } from "lucide-react";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { useIsMobile } from "../../hooks/useIsMobile";
import { formInputStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { FuturePill, pill, QualityBadges, seasonCode, stateOf, TMDB_IMG } from "./PeticionCard";
import AccountTag from "../accounts/AccountTag";
import { shortName } from "./household";
import { canAutodl } from "./autodl";
import { useQualityProfiles } from "../watchlist/useQualityProfiles";
import { isFuture, isLastVote, isOpen, isVoteFixed, releaseText, type Peticion, type PeticionesThrough, type PeticionStatus } from "./types";

interface PeticionDetailDialogProps {
  language: AppLanguage;
  request: Peticion;
  staff: boolean;
  /** Set when the caller asks with an admin's account. */
  through?: PeticionesThrough;
  /** Says which FTP it was asked on. */
  showFtp: boolean;
  busy: boolean;
  error: string;
  /** Quality profile of its automatic download; null when it is off. */
  autodlProfile: number | null;
  autodlBusy: boolean;
  /** true: turn it on, or change its profile (asks which). false: turn it off. */
  onAutodl: (on: boolean) => void;
  /** Vote, or change the quality and note of the vote already there. */
  onEditVote: () => void;
  /** Take my vote back; the last one withdraws the request (asks first). */
  onUnvote: () => void;
  onStatus: (status: PeticionStatus, reason?: string) => void;
  /** Resolves to whether it was saved. */
  onSaveNote: (note: string) => Promise<boolean>;
  onClose: () => void;
}

/** Everything about a request that doesn't fit its card: who wants it, in
 *  which quality, the notes and, for staff, what to do with it. */
export default function PeticionDetailDialog({
  language,
  request: r,
  staff,
  through,
  showFtp,
  busy,
  error,
  autodlProfile,
  autodlBusy,
  onAutodl,
  onEditVote,
  onUnvote,
  onStatus,
  onSaveNote,
  onClose,
}: PeticionDetailDialogProps) {
  useBackClose(onClose);
  const es = language === "es";
  const isMobile = useIsMobile();
  const [editing, setEditing] = useState<"note" | "reject" | null>(null);
  const [text, setText] = useState("");
  const open = isOpen(r.status);
  const meta = stateOf(r);
  const StatusIcon = meta.icon;
  const release = releaseText(r, es);
  const date = new Date(r.created_at * 1000).toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "long" });
  const profiles = useQualityProfiles().profiles;
  const autoOn = autodlProfile != null;
  const profileName = profiles.find((p) => p.id === autodlProfile)?.name;
  const autoLabel = es ? "Descargar automáticamente cuando esté en el FTP" : "Download automatically once it's on the FTP";
  const kind = r.media_type === "tv" ? (es ? "Serie" : "Series") : es ? "Película" : "Movie";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) setEditing(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, editing]);

  const saveNote = async () => {
    if (await onSaveNote(text)) setEditing(null);
  };

  return createPortal(
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.7)",
        backdropFilter: "blur(4px)",
        zIndex: 1000,
        display: "flex",
        alignItems: isMobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: isMobile ? 0 : 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={r.title}
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 520,
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 18, overflowY: "auto" }}>
          <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
            {r.poster_path ? (
              <img
                src={`${TMDB_IMG}${r.poster_path}`}
                alt=""
                style={{ width: 84, aspectRatio: "2 / 3", objectFit: "cover", borderRadius: "var(--radius)", flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 84,
                  aspectRatio: "2 / 3",
                  borderRadius: "var(--radius)",
                  background: "var(--color-surface-2)",
                  color: "var(--color-text-muted)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {r.media_type === "tv" ? <Tv2 size={26} aria-hidden="true" /> : <Clapperboard size={26} aria-hidden="true" />}
              </div>
            )}
            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-start" }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, lineHeight: 1.3, color: "var(--color-text)", overflowWrap: "anywhere" }}>
                {r.title}
              </h2>
              <div style={muted}>{[r.year, kind, seasonCode(r, es)].filter(Boolean).join(" · ")}</div>
              <div style={muted}>{es ? `Pedida por ${r.created_by} el ${date}` : `Asked by ${r.created_by} on ${date}`}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 3 }}>
                <span style={{ ...pill, boxShadow: "none", background: meta.background }}>
                  <StatusIcon size={12} strokeWidth={2.6} aria-hidden="true" />
                  {es ? meta.es : meta.en}
                </span>
                {isFuture(r) && <FuturePill es={es} />}
              </div>
              {showFtp && <AccountTag accountId={r.account_id} />}
            </div>
            <IconButton size="sm" variant="ghost" icon={X} label={es ? "Cerrar" : "Close"} title={undefined} data-tip={es ? "Cerrar" : "Close"} onClick={onClose} />
          </div>

          {r.status === "rejected" && r.reject_reason && (
            <Section title={es ? "Motivo del rechazo" : "Reject reason"}>
              <div style={{ ...body, color: "var(--color-danger)" }}>{r.reject_reason}</div>
            </Section>
          )}

          {release && (
            <Section title={isFuture(r) ? (es ? "Estreno" : "Release") : es ? "Plataformas" : "Platforms"}>
              <div style={body}>{release}</div>
              <div style={muted}>
                {isFuture(r)
                  ? es ? "Estreno según TMDB; plataformas de todos los países, según JustWatch" : "Release according to TMDB; platforms in every country, to JustWatch"
                  : es ? "Plataformas de todos los países, según JustWatch" : "Platforms in every country, according to JustWatch"}
              </div>
            </Section>
          )}

          {(canAutodl(r) || autoOn) && (
            <section
              data-peticion-autodl
              aria-label={es ? "Descarga automática" : "Auto-download"}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "12px 14px",
                borderRadius: "var(--radius)",
                border: `1px solid ${autoOn ? "color-mix(in srgb, var(--color-success) 45%, transparent)" : "var(--color-border)"}`,
                background: autoOn ? "color-mix(in srgb, var(--color-success) 9%, transparent)" : "transparent",
              }}
            >
              <Zap size={18} strokeWidth={2.2} fill={autoOn ? "currentColor" : "none"} aria-hidden="true" style={{ flexShrink: 0, color: autoOn ? "var(--color-success)" : "var(--color-text-muted)" }} />
              <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 2 }}>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: "var(--color-text)" }}>{es ? "Descarga automática" : "Auto-download"}</h3>
                <div style={muted}>
                  {autoOn
                    ? es ? "Se descargará sola cuando esté en el FTP." : "It will download by itself once it's on the FTP."
                    : es ? "Descárgala sola cuando esté en el FTP." : "Download it by itself once it's on the FTP."}
                </div>
                {autoOn && (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 8px", ...muted }}>
                    {profileName && <span style={{ color: "var(--color-text)", overflowWrap: "anywhere" }}>{es ? `Perfil: ${profileName}` : `Profile: ${profileName}`}</span>}
                    <button type="button" style={linkButton} disabled={autodlBusy} onClick={() => onAutodl(true)}>
                      {es ? "Cambiar perfil" : "Change profile"}
                    </button>
                  </div>
                )}
              </div>
              <Toggle checked={autoOn} disabled={autodlBusy} label={autoLabel} onChange={onAutodl} />
            </section>
          )}
          {r.asked_for && r.asked_for.length > 0 && (
            <Section title={es ? "En tu nombre, para" : "In your name, for"}>
              <div style={body} title={r.asked_for.join(", ")}>{r.asked_for.map(shortName).join(", ")}</div>
            </Section>
          )}

          <Section
            title={r.waiting ? (es ? "Tu petición" : "Your request") : `${r.votes} ${r.votes === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"}`}
            extra={<QualityBadges r={r} es={es} />}
            action={
              open && (
                <span style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
                  {r.voted_by_me && (
                    <Button size="sm" variant="ghost" icon={Undo2} disabled={busy} onClick={onUnvote}>
                      {r.waiting || isLastVote(r) ? (es ? "Retirar la petición" : "Withdraw the request") : es ? "Quitar mi voto" : "Remove my vote"}
                    </Button>
                  )}
                  {!isVoteFixed(r, through) && (
                    <Button size="sm" variant={r.voted_by_me ? "ghost" : "primary"} icon={ThumbsUp} disabled={busy} onClick={onEditVote}>
                      {r.waiting ? (es ? "Cambiar" : "Change") : r.voted_by_me ? (es ? "Cambiar mi voto" : "Change my vote") : es ? "Votar" : "Vote"}
                    </Button>
                  )}
                </span>
              )
            }
          >
            {r.waiting && (
              <div style={muted}>
                {es
                  ? "Falta que un administrador la apruebe. Hasta entonces, el grupo no la ve."
                  : "An admin still has to approve it. Until then the group doesn't see it."}
              </div>
            )}
            {r.voters ? (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column" }}>
                {r.voters.map((v, i) => (
                  <li
                    key={v.username}
                    style={{ padding: "8px 0", borderTop: i ? "1px solid var(--color-border)" : "none", ...body }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <strong style={{ overflowWrap: "anywhere" }}>{v.username}</strong>
                      <span style={{ ...muted, flexShrink: 0 }}>
                        {v.quality ? (v.quality === "uhd" ? "UHD · 2160p" : "HD · 1080p") : es ? "Sin calidad" : "No quality"}
                      </span>
                    </div>
                    {v.note && <div style={{ marginTop: 2 }}>{v.note}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              r.voted_by_me &&
              r.my_note && (
                <div style={body}>
                  <span style={{ color: "var(--color-text-muted)" }}>{es ? "Tu nota: " : "Your note: "}</span>
                  {r.my_note}
                </div>
              )
            )}
          </Section>

          {(r.admin_note || staff) && editing !== "note" && (
            <Section
              title={es ? "Nota del equipo" : "Staff note"}
              action={
                staff && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={StickyNote}
                    disabled={busy}
                    onClick={() => {
                      setText(r.admin_note ?? "");
                      setEditing("note");
                    }}
                  >
                    {r.admin_note ? (es ? "Editar nota" : "Edit note") : es ? "Añadir nota" : "Add note"}
                  </Button>
                )
              }
            >
              <div style={r.admin_note ? body : muted}>{r.admin_note || (es ? "Sin nota. La ven todos." : "No note. Everyone sees it.")}</div>
            </Section>
          )}
          {editing === "note" && (
            <Section title={es ? "Nota del equipo" : "Staff note"}>
              <textarea
                autoFocus
                value={text}
                maxLength={300}
                rows={3}
                onChange={(e) => setText(e.target.value)}
                placeholder={es ? "Nota para todos (vacía = quitar)" : "Note for everyone (empty = remove)"}
                aria-label={es ? "Nota de la petición" : "Request note"}
                style={field}
              />
              <Row>
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                  {es ? "Cancelar" : "Cancel"}
                </Button>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void saveNote()}>
                  {es ? "Guardar nota" : "Save note"}
                </Button>
              </Row>
            </Section>
          )}

          {error && (
            <div role="alert" style={{ ...body, color: "var(--color-danger)" }}>
              {error}
            </div>
          )}
        </div>

        {staff && (
          <div
            role="group"
            aria-label={es ? "Gestionar petición" : "Manage request"}
            style={{ padding: "12px 18px", borderTop: "1px solid var(--color-border)", display: "flex", flexDirection: "column", gap: 8 }}
          >
            {editing === "reject" ? (
              <>
                <input
                  autoFocus
                  value={text}
                  maxLength={300}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onStatus("rejected", text);
                  }}
                  placeholder={es ? "Motivo (opcional)" : "Reason (optional)"}
                  aria-label={es ? "Motivo del rechazo" : "Reject reason"}
                  style={field}
                />
                <Row>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    {es ? "Cancelar" : "Cancel"}
                  </Button>
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => onStatus("rejected", text)}>
                    {es ? "Rechazar" : "Reject"}
                  </Button>
                </Row>
              </>
            ) : (
              <Row>
                {open ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={X}
                      disabled={busy}
                      onClick={() => {
                        setText("");
                        setEditing("reject");
                      }}
                    >
                      {es ? "Rechazar" : "Reject"}
                    </Button>
                    <Button size="sm" variant={r.status === "pending" ? "secondary" : "primary"} icon={Upload} disabled={busy} onClick={() => onStatus("uploaded")}>
                      {es ? "Marcar subida" : "Mark uploaded"}
                    </Button>
                    {r.status === "pending" && (
                      <Button size="sm" variant="primary" icon={Check} disabled={busy} onClick={() => onStatus("accepted")}>
                        {es ? "Aceptar" : "Accept"}
                      </Button>
                    )}
                  </>
                ) : (
                  <Button size="sm" variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => onStatus("pending")}>
                    {es ? "Reabrir" : "Reopen"}
                  </Button>
                )}
              </Row>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Section({ title, extra, action, children }: { title: string; extra?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, minHeight: 32 }}>
        <h3 style={{ margin: "0 4px 0 0", fontSize: 13, fontWeight: 700, color: "var(--color-text)" }}>{title}</h3>
        {extra}
        {action && <span style={{ marginLeft: "auto" }}>{action}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>{children}</div>;
}

const linkButton: CSSProperties = {
  minHeight: 32,
  padding: 0,
  border: "none",
  background: "none",
  color: "var(--color-primary)",
  font: "inherit",
  fontWeight: 600,
  textDecoration: "underline",
  cursor: "pointer",
};
const muted: CSSProperties = { fontSize: 13, color: "var(--color-text-muted)", lineHeight: 1.4 };
const body: CSSProperties = { fontSize: 13.5, color: "var(--color-text)", lineHeight: 1.45, overflowWrap: "anywhere" };
const field: CSSProperties = { ...formInputStandard, width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "inherit" };
