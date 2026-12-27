import { useCallback } from "react";

/**
 * Coming back to a section leaves its list exactly where it was.
 *
 * Sections are unmounted while a title, Ajustes or another section is open, so
 * their position is kept here: one per section, in pixels, for as long as the
 * app is open. `view` says what the list was showing (filters, order…): with
 * another one the position means nothing and the list starts at the top.
 */
const places = new Map<string, { view: string; top: number }>();

/** How long a list that is still loading may take to grow back, in ms. */
const PATIENCE = 4000;
/** Frames the position has to hold before the list counts as settled. */
const SETTLED = 5;

export function savedScroll(section: string, view: string): number {
  const place = places.get(section);
  return place?.view === view ? place.top : 0;
}

/** Going to a section by its button starts at the top. */
export function forgetScroll(section: string) {
  places.delete(section);
}

/** Puts the list back and follows it. Returns the clean-up. */
export function rememberScroll(node: HTMLElement, section: string, view: string): () => void {
  const target = savedScroll(section, view);
  let restoring = target > 0;
  let frame = 0;
  const save = () => {
    if (!restoring) places.set(section, { view, top: Math.max(0, node.scrollTop) });
  };
  const finish = () => {
    if (!restoring) return;
    restoring = false;
    cancelAnimationFrame(frame);
    save();
  };

  if (restoring) {
    const started = performance.now();
    let held = 0;
    const room = () => node.scrollHeight - node.clientHeight;
    const step = () => {
      const late = performance.now() - started > PATIENCE;
      // Not before it fits: a skeleton would show its end for a moment.
      if (Math.abs(node.scrollTop - target) <= 1) held += 1;
      else {
        held = 0;
        if (late || room() >= target) node.scrollTop = target;
      }
      if (late || held >= SETTLED) finish();
      else frame = requestAnimationFrame(step);
    };
    step();
  } else {
    // The same box now shows something else.
    if (node.scrollTop !== 0) node.scrollTop = 0;
    save();
  }

  // The user's own scrolling wins over a list that is still loading.
  const gestures = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  for (const name of gestures) node.addEventListener(name, finish, { passive: true });
  node.addEventListener("scroll", save, { passive: true });
  return () => {
    cancelAnimationFrame(frame);
    // Also when nobody scrolled since it was forgotten.
    save();
    for (const name of gestures) node.removeEventListener(name, finish);
    node.removeEventListener("scroll", save);
  };
}

/** `ref` for the element that scrolls. */
export function useScrollMemory(section: string, view = "") {
  return useCallback(
    (node: HTMLElement | null) => (node ? rememberScroll(node, section, view) : undefined),
    [section, view],
  );
}
