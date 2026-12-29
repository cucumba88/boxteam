import { useBackClose } from "../../lib/backClose";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Download, X } from "lucide-react";
import Button from "../../components/ui/Button";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { AppLanguage } from "../../utils/mediaLanguage";
import AutodlProfileField from "./AutodlProfileField";
import type { Peticion } from "./types";

interface PeticionAutodlDialogProps {
  language: AppLanguage;
  request: Peticion;
  /** Current profile while it's marked; null when it isn't. */
  currentProfile: number | null;
  busy: boolean;
  /** A profile turns it on (or changes it); null turns it off. */
  onSave: (profileId: number | null) => void;
  onClose: () => void;
}

/** Card → ⬇: turn auto-download on with a quality profile, change the
 *  profile, or turn it off. */
export default function PeticionAutodlDialog({
  language,
  request,
  currentProfile,
  busy,
  onSave,
  onClose,
}: PeticionAutodlDialogProps) {
  useBackClose(onClose);
  const es = language === "es";
  const isMobile = useIsMobile();
  const [profileId, setProfileId] = useState<number | null>(currentProfile);
  const on = currentProfile != null;
  const season =
    request.media_type === "tv" && request.season != null
      ? request.season === 0
        ? es ? "los especiales" : "the specials"
        : `${es ? "la temporada" : "season"} ${request.season}`
      : null;

  const body = (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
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
        aria-label={es ? "Descarga automática" : "Auto-download"}
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 560,
          maxHeight: isMobile ? "88vh" : "85vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "14px 16px",
            borderBottom: "1px solid var(--color-border)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Download size={17} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "var(--color-text)", flex: 1 }}>
            {es ? "Descarga automática" : "Auto-download"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={es ? "Cerrar" : "Close"}
            data-tip={es ? "Cerrar" : "Close"}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--color-text-muted)",
              cursor: "pointer",
              padding: 4,
              display: "inline-flex",
              borderRadius: "var(--radius)",
            }}
          >
            <X size={18} />
          </button>
        </div>
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16, overflowY: "auto" }}>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--color-text)" }}>
            {es ? (
              <>
                Cuando <strong>{request.title}</strong>
                {season ? ` (${season})` : ""} esté en el FTP, BoxTeam la descarga sola tras el siguiente indexado, con la mejor
                versión según este perfil. No se añade a Seguimiento.
              </>
            ) : (
              <>
                Once <strong>{request.title}</strong>
                {season ? ` (${season})` : ""} is on the FTP, BoxTeam downloads it after the next indexing, picking the best
                release for this profile. It isn't added to Seguimiento.
              </>
            )}
          </p>
          <AutodlProfileField language={language} value={profileId} onChange={setProfileId} initial={currentProfile} />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            {on && (
              <Button variant="ghost" disabled={busy} onClick={() => onSave(null)} style={{ marginRight: "auto" }}>
                {es ? "Desactivar" : "Turn off"}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              {es ? "Cancelar" : "Cancel"}
            </Button>
            <Button
              variant="primary"
              disabled={busy || profileId == null || (on && profileId === currentProfile)}
              onClick={() => onSave(profileId)}
            >
              {on ? (es ? "Guardar" : "Save") : es ? "Activar" : "Turn on"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(body, document.body);
}
