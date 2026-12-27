import { useEffect, useRef } from "react";
import { isTauri } from "./transport";

/**
 * On the web, "back" (the phone's gesture, the browser's button) closes what
 * is open on top of the page instead of leaving the page.
 *
 * Each open sheet, dialog or list adds one history entry with the same URL.
 * `stack` is what is open; `history.state.overlay` is how many entries there
 * are. `reconcile` makes the second match the first, a moment later, so that
 * one closing as another opens needs no history change at all.
 */
interface Layer {
  close: () => void;
}

const stack: Layer[] = [];
/** URL of the page below, with the filters as they are now. */
let page = { path: "", search: "" };
/** The next popstate is ours: something was closed by its own button. */
let ownStep = false;
let timer: number | undefined;

const depth = () => Number((window.history.state as { overlay?: number } | null)?.overlay ?? 0);

function reconcile() {
  timer = undefined;
  const extra = depth() - stack.length;
  if (extra > 0) {
    ownStep = true;
    window.history.go(-extra);
  }
  if (extra < 0) page = { path: window.location.pathname, search: window.location.search };
  for (let n = depth() + 1; extra < 0 && n <= stack.length; n += 1) {
    window.history.pushState({ overlay: n, page: pageId() }, "");
  }
}

function schedule() {
  timer ??= window.setTimeout(reconcile, 0);
}

/** The step of the history on screen: the same section visited twice is two.
 *  The desktop app has no history, so there it is always the same. */
export function pageId(): string {
  return (window.history.state as { page?: string } | null)?.page ?? "";
}

/** Go to another page of the app. Takes the place of what was open on top. */
export function pushPath(url: string) {
  const state = { inApp: true, page: `${Date.now()}-${Math.random()}` };
  if (depth() > 0) window.history.replaceState(state, "", url);
  else window.history.pushState(state, "", url);
}

/** A "back" button of ours does the same as the phone's gesture: undoes the
 *  last step. False when this page was the first one, opened by its address. */
export function goBack(): boolean {
  if (isTauri() || depth() > 0 || !(window.history.state as { inApp?: boolean } | null)?.inApp) return false;
  window.history.back();
  return true;
}

/** Change the query of this page, with no new history entry. */
export function replaceQuery(search: string) {
  page.search = search;
  window.history.replaceState(window.history.state, "", window.location.pathname + search);
}

function onPop(event: PopStateEvent) {
  const now = depth();
  const samePage = window.location.pathname === page.path;
  if (samePage && (ownStep || now < stack.length)) {
    // Not a page change: the pages must not see it.
    event.stopImmediatePropagation();
    if (window.location.search !== page.search) {
      window.history.replaceState(window.history.state, "", page.path + page.search);
    }
    if (!ownStep) for (const layer of stack.slice(now).reverse()) layer.close();
    ownStep = false;
    // Adds the entry again if it could not be closed (busy).
    schedule();
    return;
  }
  ownStep = false;
  // An entry of something no longer open: skip it.
  if (now > stack.length) {
    event.stopImmediatePropagation();
    window.history.go(stack.length - now);
  }
}

if (typeof window !== "undefined" && !isTauri()) {
  window.addEventListener("popstate", onPop, { capture: true });
}

/** "Back" calls `onClose` while `open`. */
export function useBackClose(onClose: () => void, open = true) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open || isTauri()) return;
    const layer: Layer = { close: () => close.current() };
    stack.push(layer);
    schedule();
    return () => {
      stack.splice(stack.indexOf(layer), 1);
      schedule();
    };
  }, [open]);
}
