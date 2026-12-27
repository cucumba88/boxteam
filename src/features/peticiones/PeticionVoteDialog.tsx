import { useBackClose } from "../../lib/backClose";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ThumbsUp, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { Peticion, PeticionWish } from "./types";
import WishFields, { initialWish, wishChanged } from "./WishFields";

interface PeticionVoteDialogProps {
  language: AppLanguage;
  request: Peticion;
  busy: boolean;
  onSave: (wish: PeticionWish) => void;
  onClose: () => void;
}

/** Card → 👍: choose the quality and leave a note before voting. Opened on a
 *  request already voted, it changes them. */
export default function PeticionVoteDialog({ language, request, busy, onSave, onClose }: PeticionVoteDialogProps) {
  useBackClose(onClose);
  const es = language === "es";
  const isMobile = useIsMobile();
  const [wish, setWish] = useState<PeticionWish>(() => initialWish(request));
  const editing = request.voted_by_me;
  const heading = request.waiting ? (es ? "Cambiar la petición" : "Change the request") : editing ? (es ? "Cambiar mi voto" : "Change my vote") : es ? "Votar" : "Vote";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const season =
    request.media_type === "tv" && request.season != null
      ? request.season === 0
        ? es ? " · especiales" : " · specials"
        : ` · ${es ? "temporada" : "season"} ${request.season}`
      : "";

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
        aria-label={heading}
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 460,
          maxHeight: "88vh",
          overflowY: "auto",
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
          <ThumbsUp size={17} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "var(--color-text)", flex: 1 }}>{heading}</h2>
          <IconButton size="sm" variant="ghost" icon={X} label={es ? "Cerrar" : "Close"} onClick={onClose} />
        </div>
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ fontSize: 14, color: "var(--color-text)", overflowWrap: "anywhere" }}>
            <strong>{request.title}</strong>
            {season}
          </div>
          <WishFields language={language} value={wish} onChange={setWish} />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <Button variant="ghost" onClick={onClose}>
              {es ? "Cancelar" : "Cancel"}
            </Button>
            <Button variant="primary" disabled={busy || (editing && !wishChanged(request, wish))} onClick={() => onSave(wish)}>
              {editing ? (es ? "Guardar" : "Save") : es ? "Votar" : "Vote"}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
