import { useBackClose } from "../../lib/backClose";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Bookmark, BookmarkCheck, Check, Inbox, Library as LibraryIcon, Settings2, Star, X } from "lucide-react";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/ui/StatusBadge";
import ConfirmDialog from "../../components/ConfirmDialog";
import { useIsMobile } from "../../hooks/useIsMobile";
import TrailerButton from "../trailers/TrailerButton";
import { errorMessage, GUEST_WAITS, isGuest } from "../peticiones/types";
import { usePeticionesLinks } from "../peticiones/usePeticionesAccount";
import { shortDate, yearOf } from "./discoverState";
import { TMDB_BACKDROP, TMDB_POSTER, type DiscoverItem, type DiscoverStatus } from "./types";

interface DiscoverDetailSheetProps {
  item: DiscoverItem;
  status: DiscoverStatus;
  es: boolean;
  /** A request server is linked (Ajustes → Cuentas FTP). */
  canRequest: boolean;
  onClose: () => void;
  onOpenInLibrary: (item: DiscoverItem) => void;
  onRequest: (item: DiscoverItem) => void;
  onOpenPeticionesSettings: () => void;
  onFollow: (item: DiscoverItem) => Promise<void>;
  onUnfollow: (watchlistId: number) => Promise<void>;
}

/** A title's synopsis and what the user can do with it: open it in the
 *  library, ask for it, or follow it. Bottom sheet on mobile. */
export default function DiscoverDetailSheet({
  item,
  status,
  es,
  canRequest,
  onClose,
  onOpenInLibrary,
  onRequest,
  onOpenPeticionesSettings,
  onFollow,
  onUnfollow,
}: DiscoverDetailSheetProps) {
  useBackClose(onClose);
  const isMobile = useIsMobile();
  const [busy, setBusy] = useState(false);
  const guest = isGuest(usePeticionesLinks().links);
  const [error, setError] = useState("");
  const [confirmUnfollow, setConfirmUnfollow] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmUnfollow) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, confirmUnfollow]);

  const year = yearOf(item.release_date);
  const upcoming = item.release_date ? item.release_date > new Date().toISOString().slice(0, 10) : false;
  const meta = [
    item.media_type === "tv" ? (es ? "Serie" : "Series") : es ? "Película" : "Movie",
    upcoming ? `${es ? "Estreno" : "Release"}: ${shortDate(item.release_date)}` : year,
  ].filter(Boolean);

  const follow = async () => {
    setBusy(true);
    setError("");
    try {
      await onFollow(item);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const unfollow = async () => {
    if (status.watchlistId == null) return;
    setBusy(true);
    setError("");
    try {
      await onUnfollow(status.watchlistId);
      setConfirmUnfollow(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const primary = status.inLibrary ? (
    <Button variant="primary" icon={LibraryIcon} onClick={() => onOpenInLibrary(item)} block={isMobile}>
      {es ? "Ver en la biblioteca" : "Open in library"}
    </Button>
  ) : canRequest ? (
    <Button variant="primary" icon={Inbox} onClick={() => onRequest(item)} block={isMobile}>
      {status.requested ? (es ? "Ver petición / votar" : "View request / vote") : es ? "Pedir" : "Request"}
    </Button>
  ) : null;

  const followButton = status.following ? (
    <Button icon={BookmarkCheck} disabled={busy} onClick={() => setConfirmUnfollow(true)} block={isMobile}>
      {es ? "Siguiendo" : "Following"}
    </Button>
  ) : (
    <Button icon={Bookmark} disabled={busy} onClick={() => void follow()} block={isMobile}>
      {busy ? (es ? "Añadiendo…" : "Adding…") : es ? "Seguir" : "Follow"}
    </Button>
  );

  const body = (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.7)",
        backdropFilter: "blur(4px)",
        // Above the app's modals, below ConfirmDialog (250) so "dejar de
        // seguir" can ask on top of the sheet.
        zIndex: 200,
        display: "flex",
        alignItems: isMobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: isMobile ? 0 : 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.title}
        style={{
          position: "relative",
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 680,
          maxHeight: isMobile ? "90dvh" : "88vh",
          boxSizing: "border-box",
          paddingBottom: isMobile ? "env(safe-area-inset-bottom, 0px)" : undefined,
          overflowY: "auto",
          boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
        }}
      >
        <div
          style={{
            position: "relative",
            height: isMobile ? 150 : 220,
            background: item.backdrop_path
              ? `center / cover no-repeat url(${TMDB_BACKDROP}${item.backdrop_path})`
              : "linear-gradient(135deg, color-mix(in srgb, var(--color-primary) 35%, var(--color-surface)), var(--color-surface-2))",
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "linear-gradient(to bottom, transparent 30%, var(--color-surface) 100%)",
            }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={es ? "Cerrar" : "Close"}
            style={{
              position: "absolute",
              top: 10,
              right: 10,
              width: 34,
              height: 34,
              borderRadius: "var(--radius-full)",
              border: "none",
              background: "rgba(0,0,0,0.55)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              transition: "background 0.15s ease",
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            display: "flex",
            gap: isMobile ? 14 : 20,
            padding: isMobile ? "0 16px 20px" : "0 24px 24px",
            marginTop: isMobile ? -64 : -96,
            position: "relative",
          }}
        >
          <div
            style={{
              width: isMobile ? 92 : 140,
              flexShrink: 0,
              aspectRatio: "2 / 3",
              borderRadius: "var(--radius-lg)",
              overflow: "hidden",
              background: "var(--color-surface-2)",
              border: "1px solid var(--color-border)",
              boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
            }}
          >
            {item.poster_path && (
              <img
                src={`${TMDB_POSTER}${item.poster_path}`}
                alt=""
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            )}
          </div>
          <div style={{ minWidth: 0, flex: 1, paddingTop: isMobile ? 56 : 88 }}>
            <h2
              style={{
                margin: 0,
                fontSize: isMobile ? 18 : 22,
                fontWeight: 750,
                lineHeight: 1.2,
                color: "var(--color-text)",
                overflowWrap: "anywhere",
              }}
            >
              {item.title}
            </h2>
            {item.original_title && (
              <div style={{ fontSize: 13, color: "var(--color-text-muted)", marginTop: 3, overflowWrap: "anywhere" }}>
                {item.original_title}
              </div>
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                marginTop: 8,
                fontSize: 13,
                color: "var(--color-text-muted)",
              }}
            >
              <span>{meta.join(" · ")}</span>
              {item.vote_average != null && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--color-text)" }}>
                  <Star size={13} fill="var(--color-warning)" color="var(--color-warning)" />
                  {item.vote_average.toFixed(1)}
                </span>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
              {status.inLibrary && (
                <StatusBadge tone="success" icon={Check}>
                  {es ? "En tu biblioteca" : "In your library"}
                </StatusBadge>
              )}
              {status.requested && (
                <StatusBadge tone="primary" icon={Inbox}>
                  {es ? "Pedida" : "Requested"}
                </StatusBadge>
              )}
              {status.uploaded && !status.inLibrary && (
                <StatusBadge tone="info" icon={Check}>
                  {es ? "Marcada como subida" : "Marked uploaded"}
                </StatusBadge>
              )}
              {status.following && (
                <StatusBadge tone="warning" icon={BookmarkCheck}>
                  {es ? "En seguimiento" : "Following"}
                </StatusBadge>
              )}
            </div>
          </div>
        </div>

        <div style={{ padding: isMobile ? "0 16px 20px" : "0 24px 24px", display: "flex", flexDirection: "column", gap: 16 }}>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--color-text)" }}>
            {item.overview ?? (es ? "TMDB no tiene sinopsis en español para este título." : "TMDB has no synopsis for this title.")}
          </p>

          {!status.inLibrary && !canRequest && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                padding: "10px 12px",
                borderRadius: "var(--radius)",
                background: "var(--color-surface-2)",
                fontSize: 13,
                color: "var(--color-text-muted)",
              }}
            >
              <span style={{ flex: 1, minWidth: 200 }}>
                {guest
                  ? `${es ? "No está en el FTP." : "It isn't on the FTP."} ${es ? GUEST_WAITS.es : GUEST_WAITS.en}`
                  : es
                    ? "No está en el FTP. Conecta tu Telegram en Ajustes para pedirla."
                    : "It isn't on the FTP. Connect your Telegram in Settings to ask for it."}
              </span>
              {!guest && (
                <Button size="sm" variant="ghost" icon={Settings2} onClick={onOpenPeticionesSettings}>
                  {es ? "Ir a Ajustes" : "Open Settings"}
                </Button>
              )}
            </div>
          )}

          {error && (
            <div role="alert" style={{ color: "var(--color-danger)", fontSize: 13 }}>
              {error}
            </div>
          )}

          <div
            style={{
              display: "flex",
              gap: 8,
              flexDirection: isMobile ? "column" : "row",
              justifyContent: "flex-end",
            }}
          >
            <TrailerButton
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
              tmdbId={item.id}
              title={item.title}
              language={es ? "es" : "en"}
              size="md"
              block={isMobile}
            />
            {followButton}
            {primary}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmUnfollow}
        title={es ? "¿Dejar de seguir?" : "Stop following?"}
        description={
          es
            ? `«${item.title}» saldrá de Seguimiento.`
            : `"${item.title}" will leave your watchlist.`
        }
        removes={[es ? "Sus ajustes de descarga automática y perfil de calidad" : "Its auto-download and quality settings"]}
        keeps={[es ? "Lo que ya tengas descargado o en el FTP" : "Anything already downloaded or on the FTP"]}
        confirmLabel={es ? "Dejar de seguir" : "Stop following"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        busyLabel={es ? "Quitando…" : "Removing…"}
        busy={busy}
        error={error || null}
        onConfirm={() => void unfollow()}
        onCancel={() => setConfirmUnfollow(false)}
      />
    </div>
  );

  return createPortal(body, document.body);
}
