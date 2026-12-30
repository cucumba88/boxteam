import { useCallback, useEffect, useState, type RefObject } from "react";
import { pageId } from "../lib/backClose";

/**
 * Coming back to a section leaves its list exactly where it was.
 *
 * Sections are unmounted while a title, Ajustes or another section is open, so
 * their position is kept here, in pixels, for as long as the app is open: one
 * per step of the history, as browsers do with whole pages. `view` says what
 * the list was showing (filters, order…): with another one the position means
 * nothing and the list starts at the top.
 */
const KEPT = "boxteam.scroll";
const KEPT_CHOICES = "boxteam.choices";

/** Reloading, or a phone that had put the app aside, leaves both the places
 *  and what each list was showing: one means nothing without the other. */
function kept<T>(name: string): [string, T][] {
  try {
    const list = JSON.parse(sessionStorage.getItem(name) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const places = new Map<string, { view: string; top: number }>(kept(KEPT));
const choices = new Map<string, unknown>(kept(KEPT_CHOICES));

function keep() {
  try {
    sessionStorage.setItem(KEPT, JSON.stringify([...places].slice(-100)));
    sessionStorage.setItem(KEPT_CHOICES, JSON.stringify([...choices].slice(-100)));
  } catch {
    // No storage: they last as long as the page.
  }
}
window.addEventListener("pagehide", keep);
document.addEventListener("visibilitychange", () => document.hidden && keep());

/** How long a list that is still loading may take to grow back, in ms. */
const PATIENCE = 4000;
/** How long the position has to hold before the list counts as settled, in
 *  ms. iOS moves the box from another process and may correct it later. */
const SETTLED = 500;

type Axis = "scrollTop" | "scrollLeft";

const keyOf = (section: string) => `${pageId()}|${section}`;

export function savedScroll(section: string, view: string): number {
  const place = places.get(keyOf(section));
  return place?.view === view ? place.top : 0;
}

/** Times each place was forgotten: what was on screen before that has nothing
 *  more to say about it. */
const forgotten = new Map<string, number>();

/** Starts at the top next time, rows inside it included. */
export function forgetScroll(section: string) {
  const key = keyOf(section);
  forgotten.set(key, (forgotten.get(key) ?? 0) + 1);
  for (const place of places.keys()) if (place === key || place.startsWith(`${key}/`)) places.delete(place);
  for (const choice of choices.keys()) if (choice.startsWith(`${key}#`)) choices.delete(choice);
}

/** `useState` for the filters of a section: coming back finds the same list,
 *  without which its position would mean nothing. Only what JSON can carry. */
export function useKeptState<T>(section: string, name: string, initial: () => T): [T, (value: T) => void] {
  const [key] = useState(() => `${keyOf(section)}#${name}`);
  const [value, setValue] = useState<T>(() => (choices.has(key) ? (choices.get(key) as T) : initial()));
  const set = useCallback(
    (next: T) => {
      choices.set(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, set];
}

/** Puts the list back and follows it. Returns the clean-up. */
export function rememberScroll(node: HTMLElement, section: string, view: string, axis: Axis = "scrollTop"): () => void {
  // A row stops at whole posters, so it may land a little to one side.
  const near = axis === "scrollTop" ? 1 : 60;
  const target = savedScroll(section, view);
  const key = keyOf(section);
  const owner = key.split("/")[0];
  const visit = forgotten.get(owner);
  let restoring = target > 0;
  let frame = 0;
  const save = () => {
    // Out of the page, a box says it is at 0.
    if (!restoring && node.isConnected && forgotten.get(owner) === visit) places.set(key, { view, top: Math.max(0, node[axis]) });
  };
  const finish = () => {
    if (!restoring) return;
    restoring = false;
    cancelAnimationFrame(frame);
    save();
  };

  if (restoring) {
    const started = performance.now();
    let heldSince = 0;
    const room = () => (axis === "scrollTop" ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth);
    const step = () => {
      const now = performance.now();
      const late = now - started > PATIENCE;
      // Not before it fits: a skeleton would show its end for a moment.
      if (Math.abs(node[axis] - target) <= near) heldSince ||= now;
      else {
        heldSince = 0;
        if (late || room() >= target) node[axis] = target;
      }
      if (late || (heldSince && now - heldSince >= SETTLED)) finish();
      else frame = requestAnimationFrame(step);
    };
    step();
  } else {
    // The same box now shows something else.
    if (node[axis] !== 0) node[axis] = 0;
    save();
  }

  // The user's own scrolling wins over a list that is still loading. Just
  // touching the screen doesn't: the list would stay at the top.
  const gestures = ["wheel", "touchmove", "mousedown", "keydown"] as const;
  for (const name of gestures) window.addEventListener(name, finish, { passive: true, capture: true });
  node.addEventListener("scroll", save, { passive: true });
  return () => {
    cancelAnimationFrame(frame);
    // iOS tells about the last pixels a little late.
    save();
    for (const name of gestures) window.removeEventListener(name, finish, { capture: true });
    node.removeEventListener("scroll", save);
  };
}

/** `ref` for the element that scrolls. */
export function useScrollMemory(section: string, view = "") {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) return undefined;
      node.dataset.scrollSection = section;
      return rememberScroll(node, section, view);
    },
    [section, view],
  );
}

/** The same for a row that scrolls sideways inside a section. Not while it is
 *  loading: there is nothing to go back to yet. */
export function useRowMemory(row: RefObject<HTMLElement | null>, view: string, loading: boolean) {
  useEffect(() => {
    const node = row.current;
    if (!node || loading) return;
    const section = node.closest<HTMLElement>("[data-scroll-section]")?.dataset.scrollSection ?? "";
    const name = node.closest("section")?.querySelector("h2")?.textContent ?? "";
    return rememberScroll(node, `${section}/${name}`, view, "scrollLeft");
  }, [row, view, loading]);
}
