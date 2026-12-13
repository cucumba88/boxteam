/**
 * Keeps a web tab's Library in step with the server without reloading it
 * blindly.
 *
 * In web mode the page only hears about changes through the WebSocket, and
 * that misses a lot: a phone or a background tab drops the socket, the TMDB
 * matches made after an index pass are never pushed to web clients, and a
 * pass that started and ended while the tab slept is invisible to the
 * "was it running?" poll. The fix is to ask the server for a short
 * fingerprint of the library (`library_rev` from `get_indexing_status`)
 * whenever the tab comes back into view, on the idle heartbeat and when a
 * background job ends, and to download the full list (megabytes for a big
 * library) only when that fingerprint moved.
 *
 * Throttled: coming back into view checks at most once every
 * `minCheckGapMs`. A hidden tab never downloads the list; it remembers that
 * the list is stale and reloads as soon as it is visible again.
 */

export interface LibraryStatus {
  running?: boolean;
  library_rev?: string | null;
}

export interface FreshnessDeps {
  fetchStatus: () => Promise<LibraryStatus | null>;
  /** Download the whole list and put it on screen. */
  loadItems: () => Promise<void>;
  isVisible: () => boolean;
  now?: () => number;
}

export interface LibraryFreshness {
  /** Ask whether the library changed and reload it if so (or mark it stale
   *  while hidden). Skipped while a pass is running: its end reloads.
   *  `known` reuses a status the caller just fetched. */
  check: (known?: LibraryStatus) => Promise<void>;
  /** The tab became visible / got focus: reload if stale, else `check`,
   *  at most once every `minCheckGapMs`. */
  onVisible: () => Promise<void>;
  /** Reload the list now (an index pass or a job just ended) and remember
   *  the fingerprint it matches. */
  reloadNow: () => Promise<void>;
}

export const DEFAULT_MIN_CHECK_GAP_MS = 15_000;

export function createLibraryFreshness(
  deps: FreshnessDeps,
  minCheckGapMs = DEFAULT_MIN_CHECK_GAP_MS,
): LibraryFreshness {
  const now = deps.now ?? (() => Date.now());
  let knownRev: string | null = null;
  let stale = false;
  let lastCheckAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | null = null;

  const status = async (): Promise<LibraryStatus | null> => {
    try {
      return await deps.fetchStatus();
    } catch {
      return null;
    }
  };

  const doReload = async (rev: string | null) => {
    await deps.loadItems();
    stale = false;
    if (rev != null) knownRev = rev;
  };

  const serial = (task: () => Promise<void>): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = task()
      .catch(() => {
        // Network blip: try again on the next trigger.
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const check = (known?: LibraryStatus) =>
    serial(async () => {
      lastCheckAt = now();
      const s = known ?? (await status());
      if (!s || s.running) return;
      const rev = s.library_rev ?? null;
      if (rev == null) return;
      if (knownRev == null) {
        // First answer: it describes the list we loaded on mount.
        knownRev = rev;
        if (!stale) return;
      }
      if (rev === knownRev && !stale) return;
      if (deps.isVisible()) await doReload(rev);
      else stale = true;
    });

  const onVisible = () => {
    if (!deps.isVisible()) return Promise.resolve();
    if (!stale && now() - lastCheckAt < minCheckGapMs) {
      return inFlight ?? Promise.resolve();
    }
    return check();
  };

  // Waits for a check in flight instead of sharing it: that check may have
  // seen the pass still running and skipped the reload this call is for.
  const reloadNow = async () => {
    while (inFlight) await inFlight;
    return serial(async () => {
      const s = await status();
      await doReload(s?.library_rev ?? null);
    });
  };

  return { check, onVisible, reloadNow };
}
