import { useBackClose } from "../../lib/backClose";
import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { EmbyIcon, PlexIcon } from "../../components/ServerIcons";
import type { MediaItem } from "../../hooks/useIndexing";
import { getLocalizedTitle } from "../../utils/mediaLanguage";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { joinServers, type MediaServerName } from "./presence";

export type DuplicateChoice = "cancel" | "all" | "missing";

export interface DuplicateDownloadRequest {
  /** Everything the user asked to download. */
  items: MediaItem[];
  /** The subset already on Plex/Emby. */
  present: MediaItem[];
  servers: MediaServerName[];
}

interface Props {
  request: DuplicateDownloadRequest | null;
  language: AppLanguage;
  onChoose: (choice: DuplicateChoice) => void;
}

const MAX_LISTED = 5;

function itemLabel(item: MediaItem, language: AppLanguage): string {
  const title = getLocalizedTitle(item, language);
  if (item.season != null && item.episode != null) {
    const s = String(item.season).padStart(2, "0");
    const e = String(item.episode).padStart(2, "0");
    return `${title} · S${s}E${e}`;
  }
  return item.year ? `${title} (${item.year})` : title;
}

/**
 * Warning shown before downloading something that is already on the user's
 * Plex or Emby. Escape and backdrop clicks cancel; focus starts on Cancel so
 * Enter never downloads a duplicate by accident.
 */
export default function DuplicateDownloadDialog({ request, language, onChoose }: Props) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const open = request !== null;
  useBackClose(() => onChoose("cancel"), open);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onChoose("cancel");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onChoose]);

  if (!request) return null;

  const { items, present, servers } = request;
  const single = items.length === 1;
  const serverLabel = joinServers(servers, language);
  const missingCount = items.length - present.length;
  const listed = present.slice(0, MAX_LISTED);
  const hidden = present.length - listed.length;

  const title = single
    ? t(language, "duplicate.titleOne", {
        title: getLocalizedTitle(items[0], language),
        servers: serverLabel,
      })
    : t(language, "duplicate.titleMany", {
        count: present.length,
        total: items.length,
        servers: serverLabel,
      });
  const description = single
    ? t(language, "duplicate.descriptionOne")
    : t(language, "duplicate.descriptionMany");

  const buttonBase: React.CSSProperties = {
    padding: "9px 14px",
    borderRadius: "var(--radius-full)",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 600,
  };
  const secondaryButton: React.CSSProperties = {
    ...buttonBase,
    border: "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
    background: "color-mix(in srgb, var(--color-surface) 88%, transparent)",
    color: "var(--color-text)",
  };

  return createPortal(
    <div
      onClick={() => onChoose("cancel")}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.55)",
        backdropFilter: "blur(4px)",
        WebkitBackdropFilter: "blur(4px)",
        zIndex: 250,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 480,
          background: "var(--color-surface)",
          border: "1px solid color-mix(in srgb, var(--color-warning) 45%, var(--color-border))",
          borderRadius: "var(--radius-lg)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3)",
          padding: 24,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          <div
            aria-hidden="true"
            style={{
              minWidth: 38,
              height: 38,
              padding: "0 8px",
              borderRadius: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              background: "color-mix(in srgb, var(--color-warning) 16%, transparent)",
              flexShrink: 0,
            }}
          >
            {servers.includes("Plex") && <PlexIcon size={18} />}
            {servers.includes("Emby") && <EmbyIcon size={18} />}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2
              id={titleId}
              style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "var(--color-text)", overflowWrap: "anywhere" }}
            >
              {title}
            </h2>
            <p
              id={descId}
              style={{ margin: "6px 0 0", fontSize: 13, lineHeight: 1.5, color: "var(--color-text-muted)" }}
            >
              {description}
            </p>
          </div>
        </div>

        {!single && (
          <ul
            style={{
              margin: 0,
              padding: "12px 14px",
              listStyle: "none",
              display: "grid",
              gap: 6,
              borderRadius: "var(--radius)",
              background: "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
              border: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
              fontSize: 13,
            }}
          >
            {listed.map((item) => (
              <li key={item.id} style={{ display: "flex", gap: 8, color: "var(--color-text)" }}>
                <span aria-hidden="true" style={{ color: "var(--color-warning)", fontWeight: 700 }}>
                  ●
                </span>
                {itemLabel(item, language)}
              </li>
            ))}
            {hidden > 0 && (
              <li style={{ color: "var(--color-text-muted)", paddingLeft: 18 }}>
                {t(language, "duplicate.moreItems", { count: hidden })}
              </li>
            )}
          </ul>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <button ref={cancelRef} type="button" onClick={() => onChoose("cancel")} style={secondaryButton}>
            {t(language, "common.cancel")}
          </button>
          {!single && missingCount > 0 && (
            <button type="button" onClick={() => onChoose("missing")} style={secondaryButton}>
              {t(language, "duplicate.downloadMissing", { count: missingCount })}
            </button>
          )}
          <button
            type="button"
            onClick={() => onChoose("all")}
            style={{
              ...buttonBase,
              border: "none",
              background: "var(--color-warning)",
              color: "#1a1a1a",
              fontWeight: 700,
            }}
          >
            {single ? t(language, "duplicate.downloadAnyway") : t(language, "duplicate.downloadAll")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
