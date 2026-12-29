import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./ui.css";

interface Tip {
  text: string;
  box: DOMRect;
}

/**
 * Tooltips for whatever carries `data-tip` while this is mounted: on hover
 * (never by touch) and on keyboard focus, after a short wait. Drawn on the
 * body, so no bar or dialog cuts them, and kept inside the screen. They repeat
 * the control's accessible name: screen readers don't get them twice.
 * A control with a visible `[data-tip-word]` already says it, and gets none.
 */
export default function Tooltips({ delay = 300 }: { delay?: number }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const bubble = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let target: Element | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      target = null;
      setTip(null);
    };
    const show = (el: Element) => {
      if (el === target) return;
      hide();
      const text = el.getAttribute("data-tip");
      if (!text || el.querySelector("[data-tip-word]")?.getClientRects().length) return;
      target = el;
      timer = window.setTimeout(() => el.isConnected && setTip({ text, box: el.getBoundingClientRect() }), delay);
    };
    const tipOf = (e: Event) => (e.target instanceof Element ? e.target.closest("[data-tip]") : null);
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = tipOf(e);
      if (el) show(el);
      else hide();
    };
    const focus = (e: FocusEvent) => {
      const el = tipOf(e);
      if (el && e.target instanceof Element && e.target.matches(":focus-visible")) show(el);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", hide, true);
    };
  }, [delay]);

  // Under its control, or above when there is no room; never off the screen.
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!tip || !el) return setAt(null);
    const { width, height } = el.getBoundingClientRect();
    const edge = 8;
    const left = Math.max(edge, Math.min(tip.box.left + tip.box.width / 2 - width / 2, window.innerWidth - width - edge));
    const below = tip.box.bottom + 6;
    setAt({ left, top: below + height + edge > window.innerHeight ? tip.box.top - 6 - height : below });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={bubble} className="ui-tip" aria-hidden="true" style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? "visible" : "hidden" }}>
      {tip.text}
    </div>,
    document.body,
  );
}
