import { useBackClose } from "../../lib/backClose";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BarChart3, Bell, CheckCheck, CircleAlert, Download, Inbox, Send, Settings as SettingsIcon, Tv, type LucideIcon } from "lucide-react";
import type { AppLanguage } from "../../utils/mediaLanguage";
import IconButton from "../../components/ui/IconButton";
import { noticeAge, noticeText, noticeTitle, type Notice } from "./types";
import type { UseNoticesReturn } from "./useNotices";
import "./notices.css";

const TMDB_THUMB = "https://image.tmdb.org/t/p/w92";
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

function iconOf(kind: string): LucideIcon {
  if (kind === "download_failed") return CircleAlert;
  if (kind === "download_done") return Download;
  if (kind === "stats_share") return BarChart3;
  return kind === "followed" ? Tv : Inbox;
}

function Thumb({ notice }: { notice: Notice }) {
  const poster = notice.data.poster;
  const [broken, setBroken] = useState(false);
  const Icon = iconOf(notice.kind);
  if (!poster || broken) {
    return (
      <span className={`notice-thumb notice-thumb--icon${notice.kind === "download_failed" ? " is-error" : ""}`}>
        <Icon size={18} strokeWidth={2} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      className="notice-thumb"
      src={poster.startsWith("http") ? poster.replace(/\/t\/p\/w\d+/, "/t/p/w92") : `${TMDB_THUMB}${poster}`}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
    />
  );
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
  const { unread, notices, markRead } = list;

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
    if (!open) return;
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
  }, [open]);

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
                {notices.map((n) => {
                  const { what, detail } = noticeText(n, language);
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        className={`notice${n.read ? "" : " is-unread"}`}
                        onClick={() => {
                          if (!n.read) markRead(n.id);
                          setOpen(false);
                          onOpen(n);
                        }}
                      >
                        <Thumb notice={n} />
                        <span className="notice-body">
                          <span className="notice-what">{what}</span>
                          <span className="notice-title">{noticeTitle(n, language)}</span>
                          {detail && <span className="notice-detail">{detail}</span>}
                        </span>
                        <span className="notice-side">
                          <time dateTime={new Date(n.created_at * 1000).toISOString()}>
                            {noticeAge(n.created_at, now, language)}
                          </time>
                          {!n.read && <span className="notice-dot" role="img" aria-label={es ? "Sin leer" : "Unread"} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
