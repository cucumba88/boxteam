import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  addUnique,
  createSpeedTracker,
} from "../transfers/speedTracker";
import { call, isTauri } from "../../lib/transport";
import { pushToast } from "../../components/Toaster";
import { applyOrder } from "./queueOrder";
import type { UploadItem, UploadsSnapshot } from "./types";

/** How often the list is refreshed: fast while something is moving or the
 *  tab is open, slow otherwise (in web mode the server is often a headless
 *  install with no upload queue at all). */
const FAST_MS = 1200;
const SLOW_MS = 10_000;

/**
 * The upload queue. Desktop gets push events plus a periodic resync; web
 * (the GUI the desktop app serves, admins only) polls. `enabled = false`
 * keeps it idle, e.g. for web users who may not see uploads.
 */
export function useUploads({ enabled = true, watching = false }: { enabled?: boolean; watching?: boolean } = {}) {
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [paused, setPaused] = useState(false);
  const [queueMode, setQueueModeState] = useState(false);
  /** The first snapshot arrived (queue mode is known). */
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const tracker = useRef(createSpeedTracker()).current;
  const isActive = (item: UploadItem) => item.status === "uploading";
  const mergeSnapshot = useCallback(
    (fresh: UploadsSnapshot) => {
      setPaused(fresh.paused);
      setQueueModeState(!!fresh.queue_mode);
      setReady(true);
      setUploads((current) => tracker.onSnapshot(fresh.items, current, isActive, isTauri()));
    },
    [tracker],
  );
  const refresh = useCallback(
    () => call<UploadsSnapshot>("get_uploads").then(mergeSnapshot),
    [mergeSnapshot],
  );

  const busy = uploads.some((u) => u.status === "uploading" || u.status === "queued");
  const fast = isTauri() || watching || busy;

  useEffect(() => {
    if (!enabled) return;
    refresh().catch(() => setFailed(true));
    // Rust doesn't track bytes_done between events; the tracker keeps the
    // event-driven value so the bar never resets mid-upload.
    const syncTimer = window.setInterval(() => {
      refresh().catch(() => {});
    }, fast ? FAST_MS : SLOW_MS);
    return () => window.clearInterval(syncTimer);
  }, [enabled, fast, refresh]);

  useEffect(() => {
    if (!enabled || !isTauri()) return;

    const unAdded = listen<UploadItem>("upload:added", ({ payload }) => {
      setUploads((prev) => addUnique(prev, payload));
      // In queue mode the new upload may join its show's block and hold the
      // queue: take the server's order rather than appending.
      refresh().catch(() => {});
    });

    const unUpdate = listen<Partial<UploadItem> & { id: number }>(
      "upload:update",
      ({ payload }) => {
        setUploads((prev) =>
          prev.map((u) => (u.id === payload.id ? { ...u, ...payload } : u)),
        );
        if (payload.status && payload.status !== "uploading") {
          tracker.reset(payload.id);
        }
      },
    );

    const unProgress = listen<{
      id: number;
      bytes_done: number;
      bytes_total: number;
      timestamp_ms: number;
    }>("upload:progress", ({ payload }) => {
      const speed_bps = tracker.onEvent(
        payload.id,
        payload.bytes_done,
        payload.timestamp_ms,
      );
      setUploads((prev) =>
        prev.map((u) =>
          u.id === payload.id
            ? {
                ...u,
                bytes_done: payload.bytes_done,
                bytes_total: payload.bytes_total,
                ...(speed_bps != null ? { speed_bps } : {}),
              }
            : u,
        ),
      );
    });

    return () => {
      unAdded.then((f) => f());
      unUpdate.then((f) => f());
      unProgress.then((f) => f());
    };
  }, [enabled, tracker, refresh]);

  /** Run a queue action, then pull the server's view (the action may have
   *  started or stopped uploads, or been refused because another client
   *  changed the queue). A refusal is shown, never thrown at the caller. */
  const act = <T,>(p: Promise<T>): Promise<T | undefined> =>
    p
      .catch((e: unknown) => {
        pushToast({
          kind: "error",
          title: "No se pudo cambiar la cola de subidas",
          body: e instanceof Error ? e.message : String(e),
        });
        return undefined;
      })
      .finally(() => {
        refresh().catch(() => {});
      });

  const cancelUpload = (id: number) => act(call("cancel_upload", { id }));
  const retryUpload = (id: number) => act(call("retry_upload", { id }));
  const retryGroup = (groupId: string) =>
    act(call<number>("retry_group_uploads", { groupId }));
  const retryAllFailed = () => act(call<number>("retry_all_failed_uploads"));
  const pauseUpload = (id: number) => {
    // A waiting upload pauses at once; a running one when its job stops.
    setUploads((prev) =>
      prev.map((u) => (u.id === id && u.status === "queued" ? { ...u, status: "paused" } : u)),
    );
    return act(call("pause_upload", { id }));
  };
  const resumeUpload = (id: number) => {
    setUploads((prev) =>
      prev.map((u) => (u.id === id && u.status === "paused" ? { ...u, status: "queued" } : u)),
    );
    return act(call("resume_upload", { id }));
  };
  const pauseAll = () => {
    setPaused(true);
    return act(call("pause_all_uploads"));
  };
  const resumeAll = () => {
    setPaused(false);
    return act(call("resume_all_uploads"));
  };
  /** Turn queue mode on or off (Settings). On holds the queue until it is
   *  started; off lets everything go as before. */
  const setQueueMode = (on: boolean) => {
    setQueueModeState(on);
    if (on) setPaused(true);
    return act(call("set_upload_queue_mode", { enabled: on }));
  };
  /** New order of the unfinished uploads (see `queueOrder.moveTo`). */
  const reorderUploads = (ids: number[]) => {
    setUploads((prev) => applyOrder(prev, ids));
    return act(call("reorder_uploads", { ids }));
  };
  /** `deleteRemote` (default true) also removes a finished upload from the
   *  FTP server; false only drops it from the list. */
  const deleteUpload = (id: number, deleteRemote = true) =>
    act(
      call("delete_upload", { id, deleteRemote }).then(() =>
        setUploads((prev) => prev.filter((u) => u.id !== id)),
      ),
    );
  const clearCompleted = () =>
    act(
      call("clear_completed_uploads").then(() =>
        setUploads((prev) =>
          prev.filter((u) => !["done", "error", "cancelled"].includes(u.status)),
        ),
      ),
    );

  return {
    uploads,
    paused,
    queueMode,
    setQueueMode,
    ready,
    /** Not read yet, and the first try failed. */
    failed: failed && !ready,
    refresh,
    cancelUpload,
    retryUpload,
    retryGroup,
    retryAllFailed,
    pauseUpload,
    resumeUpload,
    pauseAll,
    resumeAll,
    reorderUploads,
    deleteUpload,
    clearCompleted,
  };
}
