import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Info, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { useIsMobile } from "../../hooks/useIsMobile";
import { openExternal } from "../../lib/openExternal";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import type { Trailer } from "./types";
import { usePlayerUrl } from "./useTrailers";
import { isPlayerError, LISTEN_MESSAGE, watchUrl } from "./youtube";

interface TrailerDialogProps {
  /** At least one, best language first. */
  trailers: Trailer[];
  title: string;
  language: AppLanguage;
  onClose: () => void;
}

/** Plays a trailer over the current page. Bottom sheet on mobile. Nothing is
 *  ever drawn over the video: YouTube's terms forbid it. */
export default function TrailerDialog({ trailers, title, language, onClose }: TrailerDialogProps) {
  const isMobile = useIsMobile();
  const closeRef = useRef<HTMLButtonElement>(null);
  const lastRef = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(trailers[0].key);
  const trailer = trailers.find((v) => v.key === selected) ?? trailers[0];

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  useEffect(() => {
    // Capture phase: Escape closes the trailer, not the page or sheet below.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const pad = isMobile ? "12px 16px" : "14px 20px";

  return createPortal(
    <div
      onClick={(e) => {
        // Portal events bubble through the React tree: keep them here.
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.76)",
        // Above the Descubrir sheet (200), below ConfirmDialog (250).
        zIndex: 240,
        display: "flex",
        alignItems: isMobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: isMobile ? 0 : 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${t(language, "trailer.dialogLabel")} ${title}`}
        style={{
          // As wide as fits with the 16:9 video whole on screen.
          width: isMobile ? "100%" : "min(960px, calc((100vh - 200px) * 16 / 9))",
          minWidth: isMobile ? undefined : 480,
          maxHeight: "100%",
          overflowY: "auto",
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
          paddingBottom: isMobile ? "env(safe-area-inset-bottom, 0px)" : undefined,
        }}
      >
        <span tabIndex={0} onFocus={() => lastRef.current?.focus()} />
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: pad }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 16,
                fontWeight: 700,
                color: "var(--color-text)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {title}
            </div>
            <div style={{ fontSize: 13, color: "var(--color-text-muted)", marginTop: 2, overflowWrap: "anywhere" }}>
              {trailer.name || t(language, "trailer.button")} · {t(language, `trailer.lang.${trailer.language}`)}
            </div>
          </div>
          <IconButton ref={closeRef} icon={X} size="lg" label={t(language, "trailer.close")} onClick={onClose} />
        </div>

        {trailers[0].language !== language && (
          <div
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: isMobile ? "0 16px 12px" : "0 20px 14px",
              fontSize: 13,
              color: "var(--color-text)",
            }}
          >
            <Info size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
            {t(language, "trailer.fallback")}
          </div>
        )}

        <Player key={trailer.key} trailer={trailer} language={language} />

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
            padding: pad,
          }}
        >
          {trailers.length > 1 ? (
            <div role="group" aria-label={t(language, "trailer.languages")} style={{ display: "flex", gap: 6 }}>
              {trailers.map((v) => (
                <Button
                  key={v.key}
                  variant={v.key === trailer.key ? "primary" : "secondary"}
                  aria-pressed={v.key === trailer.key}
                  onClick={() => setSelected(v.key)}
                >
                  {t(language, `trailer.lang.${v.language}`)}
                </Button>
              ))}
            </div>
          ) : (
            <span />
          )}
          <Button
            ref={lastRef}
            icon={ExternalLink}
            onClick={() => {
              openExternal(watchUrl(trailer.key));
              onClose();
            }}
          >
            {t(language, "trailer.openYoutube")}
          </Button>
        </div>
        <span tabIndex={0} onFocus={() => closeRef.current?.focus()} />
      </div>
    </div>,
    document.body,
  );
}

interface PlayerProps {
  trailer: Trailer;
  language: AppLanguage;
}

function Player({ trailer, language }: PlayerProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { url, failed } = usePlayerUrl(trailer.key, language);
  const [playerError, setPlayerError] = useState(false);

  useEffect(() => {
    const onMessage = (e: MessageEvent<unknown>) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      if (isPlayerError(e.data)) setPlayerError(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const error = failed || playerError;
  return (
    <div
      style={{
        aspectRatio: "16 / 9",
        background: "#000",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {url && !error ? (
        <iframe
          ref={frameRef}
          src={url}
          title={trailer.name || t(language, "trailer.button")}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() =>
            frameRef.current?.contentWindow?.postMessage(LISTEN_MESSAGE, new URL(url).origin)
          }
          style={{ width: "100%", height: "100%", border: 0, display: "block" }}
        />
      ) : (
        <p
          role={error ? "alert" : "status"}
          style={{ margin: 0, padding: 24, maxWidth: 420, textAlign: "center", fontSize: 14, lineHeight: 1.5, color: "#fff" }}
        >
          {t(language, error ? "trailer.error" : "trailer.loading")}
        </p>
      )}
    </div>
  );
}
