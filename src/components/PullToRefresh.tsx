import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, RefreshCw } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import type { AppLanguage } from "../utils/mediaLanguage";
import "./pullToRefresh.css";

/** Finger travel, in px, that refreshes on release. */
const TRIGGER = 72;

/** The list under the finger is at its top (it may be inside `root`). */
function atTop(target: EventTarget | null, root: HTMLElement): boolean {
  for (let el = target as HTMLElement | null; el; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
    if (el === root) return true;
  }
  return false;
}

/** On a phone, pull the list down to refresh it. */
export default function PullToRefresh({
  language,
  onRefresh,
  children,
}: {
  language: AppLanguage;
  onRefresh: () => Promise<unknown>;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const root = useRef<HTMLDivElement>(null);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!isMobile || !el || busy) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let distance = 0;
    const stop = () => {
      start = null;
      pulling = false;
      distance = 0;
      setPull(0);
    };
    const onStart = (e: TouchEvent) => {
      const one = e.touches.length === 1 && atTop(e.target, el);
      start = one ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (!pulling) {
        if (dy <= 0 || Math.abs(dx) > dy) {
          start = null;
          return;
        }
        pulling = true;
      }
      // Ours from here on: no bounce of the list under the indicator.
      if (e.cancelable) e.preventDefault();
      distance = Math.max(0, dy);
      setPull(distance);
    };
    const onEnd = () => {
      const go = pulling && distance >= TRIGGER;
      stop();
      if (!go) return;
      setBusy(true);
      const shown = new Promise((done) => window.setTimeout(done, 700));
      void Promise.allSettled([refresh.current(), shown]).then(() => setBusy(false));
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", stop);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", stop);
    };
  }, [isMobile, busy]);

  const es = language === "es";
  const ready = pull >= TRIGGER;
  const text = busy
    ? es ? "Actualizando…" : "Refreshing…"
    : ready
      ? es ? "Suelta para actualizar" : "Release to refresh"
      : es ? "Tira para actualizar" : "Pull to refresh";
  return (
    <div ref={root} className="pull-to-refresh">
      {children}
      {(pull > 8 || busy) && (
        <div
          className="pull-indicator"
          role="status"
          style={{ transform: `translate(-50%, ${busy ? 12 : Math.min(pull, 110) * 0.5 - 28}px)` }}
        >
          {busy ? (
            <RefreshCw size={15} strokeWidth={2.4} className="ui-spin" aria-hidden="true" />
          ) : (
            <ArrowDown size={15} strokeWidth={2.4} aria-hidden="true" style={{ transform: ready ? "rotate(180deg)" : undefined }} />
          )}
          {text}
        </div>
      )}
    </div>
  );
}
