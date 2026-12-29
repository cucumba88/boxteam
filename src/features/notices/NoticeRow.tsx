import { useRef, useState, type PointerEvent } from "react";
import { BarChart3, CircleAlert, Download, Inbox, Trash2, Tv, X, type LucideIcon } from "lucide-react";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { noticeAge, noticeText, noticeTitle, type Notice } from "./types";

const TMDB_THUMB = "https://image.tmdb.org/t/p/w92";
/** Before this it may still be a tap or a scroll. */
const SWIPE_START = 10;
/** Letting go beyond this deletes. */
const SWIPE_DELETE = 96;
const LEAVE_MS = 160;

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

interface NoticeRowProps {
  notice: Notice;
  language: AppLanguage;
  /** Unix seconds. */
  now: number;
  onOpen: () => void;
  onRemove: () => void;
}

/** One notice: a tap opens it, the cross or a swipe to the left deletes it. */
export default function NoticeRow({ notice: n, language, now, onOpen, onRemove }: NoticeRowProps) {
  const es = language === "es";
  const { what, detail } = noticeText(n, language);
  const title = noticeTitle(n, language);
  const start = useRef<{ x: number; y: number } | null>(null);
  /** The click that follows a swipe opens nothing. */
  const swiped = useRef(false);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: PointerEvent) => {
    swiped.current = false;
    start.current = e.pointerType === "touch" ? { x: e.clientX, y: e.clientY } : null;
  };
  const onPointerMove = (e: PointerEvent<HTMLLIElement>) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    if (!dragging) {
      if (dx > -SWIPE_START || Math.abs(e.clientY - start.current.y) > -dx) return;
      swiped.current = true;
      setDragging(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setOffset(Math.min(0, dx));
  };
  const release = (e: PointerEvent<HTMLLIElement>) => {
    if (!start.current) return;
    start.current = null;
    if (!dragging) return;
    setDragging(false);
    if (e.type === "pointerup" && offset < -SWIPE_DELETE) {
      setOffset(-e.currentTarget.offsetWidth);
      window.setTimeout(onRemove, LEAVE_MS);
    } else {
      setOffset(0);
    }
  };

  return (
    <li
      className="notice-row"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onClickCapture={(e) => {
        if (!swiped.current) return;
        swiped.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {offset < 0 && (
        <span className={`notice-behind${offset < -SWIPE_DELETE ? " is-ready" : ""}`} aria-hidden="true">
          <Trash2 size={18} strokeWidth={2} />
        </span>
      )}
      <div
        className="notice-slide"
        style={{
          transform: offset ? `translateX(${offset}px)` : undefined,
          transition: dragging ? "none" : `transform ${LEAVE_MS}ms ease`,
        }}
      >
        <button type="button" className={`notice${n.read ? "" : " is-unread"}`} onClick={onOpen}>
          <Thumb notice={n} />
          <span className="notice-body">
            <span className="notice-what">{what}</span>
            <span className="notice-title">{title}</span>
            {detail && <span className="notice-detail">{detail}</span>}
          </span>
          <span className="notice-side">
            <time dateTime={new Date(n.created_at * 1000).toISOString()}>{noticeAge(n.created_at, now, language)}</time>
            {!n.read && <span className="notice-dot" role="img" aria-label={es ? "Sin leer" : "Unread"} />}
          </span>
        </button>
        <button
          type="button"
          className="notice-remove"
          aria-label={es ? `Borrar aviso: ${title}` : `Delete notice: ${title}`}
          title={es ? "Borrar" : "Delete"}
          onClick={onRemove}
        >
          <X size={15} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}
