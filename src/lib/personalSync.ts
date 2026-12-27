import { useSyncExternalStore } from "react";
import { PERSONAL_CHANGED, PERSONAL_KEYS, personalChanged } from "./personalChanged";
import { call, getToken, isTauri, SYNCED_KEY } from "./transport";

// ── The same settings on every device ──────────────────────────────────────
// Everything personal lives in localStorage, so the app starts without
// waiting. On the web it also goes to the user's account: this compares what
// is here, what the account has, and what both had last time. The desktop app
// has no users, so there it all stays on the device.

type Values = Record<string, string>;

/** This device keeps its own settings. */
const OFF_KEY = "boxteam.sync.off";
/** Longest the start waits for the account's settings. */
const START_WAIT_MS = 2500;
const SOON_MS = 600;
/** Coming back to the app asks again, but not every few seconds. */
const AGAIN_MS = 30_000;

/** Changed here since the last time: goes to the account. Otherwise the
 *  account wins, also on a device that has never synced. */
export function mergePersonal(here: Values, account: Values, last: Values | null): { take: Values; send: Values } {
  const take: Values = {};
  const send: Values = {};
  for (const key of PERSONAL_KEYS) {
    const mine = here[key];
    const theirs = account[key];
    if (mine === theirs) continue;
    const changedHere = mine !== undefined && last?.[key] !== undefined && mine !== last[key];
    if (theirs === undefined || changedHere) send[key] = mine;
    else take[key] = theirs;
  }
  return { take, send };
}

function readHere(): Values {
  const here: Values = {};
  for (const key of PERSONAL_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) here[key] = value;
  }
  return here;
}

function readLast(): Values | null {
  try {
    return JSON.parse(localStorage.getItem(SYNCED_KEY) ?? "null") as Values | null;
  } catch {
    return null;
  }
}

export const canSync = () => !isTauri();

function isOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === "1";
  } catch {
    return true;
  }
}

let lastRun = 0;

async function run(taken: () => void): Promise<void> {
  const token = getToken();
  if (!canSync() || isOff() || !token) return;
  lastRun = Date.now();
  const account = await call<Values>("get_personal");
  // Signed out, or switched off, while it was on its way.
  if (getToken() !== token || isOff()) return;
  const { take, send } = mergePersonal(readHere(), account, readLast());
  for (const [key, value] of Object.entries(take)) {
    localStorage.setItem(key, value);
    // Browsers only tell the other tabs; every store listens to this.
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  }
  taken();
  if (Object.keys(send).length > 0) await call("set_personal", { values: send });
  if (getToken() === token) localStorage.setItem(SYNCED_KEY, JSON.stringify({ ...account, ...send }));
}

let queue: Promise<void> = Promise.resolve();

/** One at a time. Without a connection it is left for the next one. */
function sync(taken: () => void = () => {}): void {
  queue = queue
    .then(() => run(taken))
    .catch(() => {})
    .then(taken);
}

/** Before the app shows. A new device waits for the account's settings to
 *  start with them on; one that has them starts now, and takes what changed
 *  as it comes. */
export function syncAtStart(): Promise<void> {
  if (readLast()) {
    sync();
    return Promise.resolve();
  }
  return new Promise((done) => {
    sync(done);
    setTimeout(done, START_WAIT_MS);
  });
}

if (typeof window !== "undefined" && canSync()) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener(PERSONAL_CHANGED, () => {
    clearTimeout(timer);
    timer = setTimeout(() => sync(), SOON_MS);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastRun > AGAIN_MS) sync();
  });
}

const listeners = new Set<() => void>();

export function setSync(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OFF_KEY);
    else localStorage.setItem(OFF_KEY, "1");
    // Back on: this device takes the account's settings.
    localStorage.removeItem(SYNCED_KEY);
  } catch {
    // Storage off: there is nothing to keep in step.
  }
  for (const fn of listeners) fn();
  if (on) personalChanged();
}

export function useSync(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => !isOff(),
    () => true,
  );
}
