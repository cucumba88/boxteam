import { useState } from "react";
import { Bookmark, BookmarkCheck, Plus } from "lucide-react";
import Button from "../../components/ui/Button";
import ConfirmDialog from "../../components/ConfirmDialog";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import type { AddWatchlistParams } from "./types";

interface WatchlistButtonProps {
  tmdbId: number;
  tmdbType: "movie" | "tv";
  title: string;
  titleEn?: string;
  poster?: string;
  year?: number;
  language: AppLanguage;
  watchlistedTmdbIds: Set<number>;
  onAdd: (params: AddWatchlistParams) => Promise<void>;
  /** Called when the title is already followed and the button is pressed
   *  again: the button toggles, so a second press stops following it. */
  onRemove?: (tmdbId: number) => Promise<void>;
  /** Render as a full-width pill button (for side panels) */
  fullWidth?: boolean;
  /** Render as a labelled secondary button next to a primary action
   *  (detail pages). The default is the round overlay used on posters. */
  labeled?: boolean;
}

export default function WatchlistButton({
  tmdbId,
  tmdbType,
  title,
  titleEn,
  poster,
  year,
  language,
  watchlistedTmdbIds,
  onAdd,
  onRemove,
  fullWidth = false,
  labeled = false,
}: WatchlistButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [adding, setAdding] = useState(false);
  // Unfollowing drops the title's settings (auto-download, quality
  // profile), so it asks first.
  const [confirmRemove, setConfirmRemove] = useState(false);

  const isAdded = watchlistedTmdbIds.has(tmdbId);

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAdded) {
      setConfirmRemove(true);
      return;
    }
    setAdding(true);
    try {
      await onAdd({
        tmdb_id: tmdbId,
        tmdb_type: tmdbType,
        title,
        title_en: titleEn,
        poster,
        year,
        scope: "all",
        auto_download: false,
      });
    } catch (err) {
      console.error("[WatchlistButton] toggle failed:", err);
    } finally {
      setAdding(false);
    }
  };

  const remove = async () => {
    setConfirmRemove(false);
    setAdding(true);
    try {
      await onRemove?.(tmdbId);
    } catch (err) {
      console.error("[WatchlistButton] remove failed:", err);
    } finally {
      setAdding(false);
    }
  };

  const es = language === "es";
  const dialog = (
    // Portal events still bubble through the React tree: keep clicks in the
    // dialog from reaching a card's onClick (which opens the detail page).
    // No box of its own: an empty one would add a gap in flex rows.
    <span style={{ display: "contents" }} onClick={(e) => e.stopPropagation()}>
      <ConfirmDialog
        open={confirmRemove}
        title={es ? "Quitar del seguimiento" : "Stop following"}
        description={
          es
            ? `Dejarás de seguir «${title}». Se pierden su descarga automática y su perfil de calidad.`
            : `You'll stop following "${title}". Its auto-download and quality profile are lost.`
        }
        confirmLabel={es ? "Quitar" : "Remove"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => void remove()}
      />
    </span>
  );

  const label = isAdded
    ? t(language, "watchlist.inWatchlist")
    : t(language, "watchlist.addToWatchlist");
  // What a press does: the visible label says the state, the tooltip and
  // accessible name say the action.
  const actionLabel =
    isAdded && onRemove ? t(language, "watchlist.removeFromWatchlist") : label;

  if (labeled) {
    return (
      <>
        {dialog}
        <Button
          variant="secondary"
          size="lg"
          icon={isAdded ? BookmarkCheck : Plus}
          onClick={(e) => void handleClick(e)}
          disabled={adding || (isAdded && !onRemove)}
          aria-pressed={isAdded}
          title={actionLabel}
          style={
            isAdded
              ? {
                  color: "var(--color-primary)",
                  borderColor:
                    "color-mix(in srgb, var(--color-primary) 45%, transparent)",
                }
              : undefined
          }
        >
          {adding ? "…" : label}
        </Button>
      </>
    );
  }

  return (
    <>
      {dialog}
      <button
        aria-label={actionLabel}
        onClick={(e) => void handleClick(e)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        disabled={adding || (isAdded && !onRemove)}
        aria-pressed={isAdded}
        title={actionLabel}
        style={
          fullWidth
            ? {
                width: "100%",
                padding: "10px 0",
                borderRadius: "var(--radius)",
                background: isAdded
                  ? hovered
                    ? "var(--color-primary-hover)"
                    : "color-mix(in srgb, var(--color-primary) 25%, transparent)"
                  : "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
                color: isAdded
                  ? "var(--color-primary)"
                  : "var(--color-text-muted)",
                border: `1px solid ${
                  isAdded
                    ? "color-mix(in srgb, var(--color-primary) 60%, transparent)"
                    : "color-mix(in srgb, var(--color-border) 80%, transparent)"
                }`,
                fontSize: 14,
                fontWeight: 500,
                cursor: adding ? "wait" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                transition: "background 0.15s ease, border-color 0.15s ease",
              }
            : {
                background: isAdded
                  ? hovered
                    ? "color-mix(in srgb, var(--color-primary) 90%, transparent)"
                    : "color-mix(in srgb, var(--color-primary) 75%, transparent)"
                  : hovered
                    ? "rgba(0,0,0,0.85)"
                    : "rgba(0,0,0,0.6)",
                border: `1px solid ${isAdded ? "var(--color-primary)" : "rgba(255,255,255,0.2)"}`,
                borderRadius: "50%",
                width: 36,
                height: 36,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: adding ? "wait" : "pointer",
                color: isAdded ? "#fff" : "rgba(255,255,255,0.8)",
                padding: 0,
                transition: "background 0.15s ease, border-color 0.15s ease",
                flexShrink: 0,
              }
        }
      >
        {fullWidth ? (
          <>
            <Bookmark size={16} strokeWidth={2.2} aria-hidden="true" />
            {adding
              ? "…"
              : isAdded
                ? t(language, "watchlist.inWatchlist")
                : t(language, "watchlist.addToWatchlist")}
          </>
        ) : adding ? (
          "…"
        ) : isAdded ? (
          <Bookmark
            size={16}
            strokeWidth={2.2}
            aria-hidden="true"
            fill="currentColor"
          />
        ) : (
          <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
        )}
      </button>
    </>
  );
}
