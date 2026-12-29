import { useBackClose } from "../../lib/backClose";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, CheckCheck, Send, Settings as SettingsIcon, Trash2 } from "lucide-react";
import type { AppLanguage } from "../../utils/mediaLanguage";
import IconButton from "../../components/ui/IconButton";
import ConfirmDialog from "../../components/ConfirmDialog";
import NoticeRow from "./NoticeRow";
import type { Notice } from "./types";
import type { UseNoticesReturn } from "./useNotices";
import "./notices.css";

const PANEL_WIDTH = 380;
const GAP = 8;

interface NoticesBellProps {
  language: AppLanguage;
  notices: UseNoticesReturn;
  onOpen: (n: Notice) => void;
  onOpenSettings: () => void;
  /** Their Telegram isn't linked yet: a dot, and this on top of the list. */
  onLinkTelegram?: () => void;
}

/** The bell with the unread count, and its panel. */
export default function NoticesBell({ language, notices: list, onOpen, onOpenSettings, onLinkTelegram }: NoticesBellProps) {
  const es = language === "es";
  const [open, setOpen] = useState(false);
  useBackClose(() => setOpen(false), open);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const { unread, notices, markRead, remove } = list;
  const [confirming, setConfirming] = useState(false);

  // The sidebar clips what sticks out of it, so the panel hangs from <body>.
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(PANEL_WIDTH, window.innerWidth - 2 * GAP);
      setPlace({ top: r.bottom + GAP, left: Math.max(GAP, Math.min(r.left, window.innerWidth - width - GAP)) });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open]);

  useEffect(() => {
    // The confirmation is outside the panel, and has its own Escape.
    if (!open || confirming) return;
    panel.current?.focus();
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, confirming]);

  const closeConfirm = useCallback(() => setConfirming(false), []);

  const now = Date.now() / 1000;
  const label =
    unread === 0 && onLinkTelegram
      ? es ? "Avisos: conecta tu Telegram" : "Notices: connect your Telegram"
      : unread === 0
      ? es ? "Avisos" : "Notices"
      : es ? `Avisos: ${unread} sin leer` : `Notices: ${unread} unread`;

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`notices-bell${open ? " is-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={label}
      >
        <Bell size={17} strokeWidth={2.1} aria-hidden="true" />
        {unread > 0 && <span className="notices-bell-count">{unread > 99 ? "99+" : unread}</span>}
        {unread === 0 && onLinkTelegram && <span className="notices-bell-dot" aria-hidden="true" />}
      </button>
      {open &&
        place &&
        createPortal(
          <div
            ref={panel}
            id={panelId}
            role="dialog"
            aria-label={es ? "Avisos" : "Notices"}
            tabIndex={-1}
            className="notices-panel"
            style={{ top: place.top, left: place.left, maxHeight: `calc(100dvh - ${place.top + GAP}px)` }}
          >
            <div className="notices-head">
              <span className="notices-head-title">{es ? "Avisos" : "Notices"}</span>
              {unread > 0 && (
                <IconButton
                  icon={CheckCheck}
                  variant="ghost"
                  size="sm"
                  label={es ? "Marcar todos como leídos" : "Mark all as read"}
                  onClick={() => markRead()}
                />
              )}
              {notices.length > 0 && (
                <IconButton
                  icon={Trash2}
                  variant="ghost"
                  size="sm"
                  label={es ? "Borrar todos" : "Delete all"}
                  onClick={() => setConfirming(true)}
                />
              )}
              <IconButton
                icon={SettingsIcon}
                variant="ghost"
                size="sm"
                label={es ? "Elegir qué avisos quiero" : "Choose which notices I want"}
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              />
            </div>
            {onLinkTelegram && (
              <button
                type="button"
                className="notice is-unread notices-telegram"
                onClick={() => {
                  setOpen(false);
                  onLinkTelegram();
                }}
              >
                <span className="notice-thumb notice-thumb--icon">
                  <Send size={18} strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="notice-body">
                  <span className="notice-title">{es ? "Conecta tu Telegram" : "Connect your Telegram"}</span>
                  <span className="notice-detail">
                    {es ? "Para pedir títulos y que el bot te avise." : "To request titles and hear from the bot."}
                  </span>
                </span>
              </button>
            )}
            {notices.length === 0 ? (
              <div className="notices-empty">
                <strong>{es ? "Todo al día" : "All caught up"}</strong>
                <span>
                  {es
                    ? "Aquí verás qué pasa con tus peticiones, lo nuevo de Seguimiento y tus descargas."
                    : "Here you'll see what happens to your requests, what's new in your watchlist, and your downloads."}
                </span>
              </div>
            ) : (
              <ul className="notices-list">
                {notices.map((n) => (
                  <NoticeRow
                    key={n.id}
                    notice={n}
                    language={language}
                    now={now}
                    onOpen={() => {
                      if (!n.read) markRead(n.id);
                      setOpen(false);
                      onOpen(n);
                    }}
                    onRemove={() => {
                      remove(n.id);
                      panel.current?.focus();
                    }}
                  />
                ))}
              </ul>
            )}
          </div>,
          document.body,
        )}
      <ConfirmDialog
        open={confirming}
        title={es ? "¿Borrar todos los avisos?" : "Delete all notices?"}
        description={
          es
            ? "Se vacía la campana, también lo que no has leído. Tus peticiones, descargas y Seguimiento no cambian."
            : "The bell is emptied, unread ones too. Your requests, downloads and watchlist don't change."
        }
        confirmLabel={es ? "Borrar todos" : "Delete all"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={closeConfirm}
        onConfirm={() => {
          remove();
          setConfirming(false);
        }}
      />
    </>
  );
}
