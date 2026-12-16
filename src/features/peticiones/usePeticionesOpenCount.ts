import { useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import { announcePeticionesAccountChange } from "./usePeticionesAccount";
import { errorMessage, type Peticion } from "./types";

const OPEN_COUNT_EVENT = "boxteam:peticiones-open-count";
/** How often the menu's number reloads by itself. */
const POLL_MS = 5 * 60_000;
/** Coming back to the window reloads it only if it is older than this. */
const FRESH_MS = 60_000;

/** A loaded list knows the number: pass it on, so the menu follows votes,
 *  new requests and status changes without another call. */
export function announceOpenCount(count: number): void {
  window.dispatchEvent(new CustomEvent<number>(OPEN_COUNT_EVENT, { detail: count }));
}

/** Open requests, for the navigation menu. null = not known (yet). */
export function usePeticionesOpenCount(connected: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  const updatedAt = useRef(0);

  useEffect(() => {
    if (!connected) {
      setCount(null);
      return;
    }
    let alive = true;
    // Bumped on every load and every announced number: an answer that was
    // overtaken by a newer number is dropped.
    let seq = 0;
    const store = (n: number) => {
      updatedAt.current = Date.now();
      setCount(n);
    };
    const load = async () => {
      const id = ++seq;
      try {
        const open = await call<Peticion[]>("list_peticiones", { filter: "open" });
        if (alive && id === seq) store(open.length);
      } catch (e) {
        // Keep the last number; the tab itself shows what went wrong. An
        // ended session drops the link on the backend: re-read the account.
        if (alive && errorMessage(e).includes("Ajustes")) announcePeticionesAccountChange();
      }
    };
    const onCount = (e: Event) => {
      seq++;
      store((e as CustomEvent<number>).detail);
    };
    const reloadIfOlderThan = (ms: number) => {
      if (document.visibilityState === "visible" && Date.now() - updatedAt.current >= ms) void load();
    };
    const onVisible = () => reloadIfOlderThan(FRESH_MS);
    void load();
    const timer = window.setInterval(() => reloadIfOlderThan(FRESH_MS), POLL_MS);
    window.addEventListener(OPEN_COUNT_EVENT, onCount);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(OPEN_COUNT_EVENT, onCount);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [connected]);

  return count;
}
