import { accountOf, fileKey } from "../features/accounts/accountItems";
import { useEffect, useRef, useState } from "react";
import type { MediaItem } from "./useIndexing";
import { call } from "../lib/transport";
import type { DownloadOptions } from "../features/downloads/localCopy";

type DownloadFeedbackDetail = {
  kind: "success" | "error";
  title: string;
};

export function useDownload() {
  const pendingPathsRef = useRef<Set<string>>(new Set());
  const pendingClearTimersRef = useRef<Record<string, number>>({});
  const [pendingPaths, setPendingPaths] = useState<Set<string>>(new Set());

  const syncPendingPaths = (next: Set<string>) => {
    pendingPathsRef.current = next;
    setPendingPaths(next);
  };

  const markPending = (file: string): boolean => {
    if (pendingPathsRef.current.has(file)) {
      return false;
    }

    const next = new Set(pendingPathsRef.current);
    next.add(file);
    syncPendingPaths(next);
    return true;
  };

  const clearPending = (file: string) => {
    const timerId = pendingClearTimersRef.current[file];
    if (timerId != null) {
      window.clearTimeout(timerId);
      delete pendingClearTimersRef.current[file];
    }

    if (!pendingPathsRef.current.has(file)) {
      return;
    }

    const next = new Set(pendingPathsRef.current);
    next.delete(file);
    syncPendingPaths(next);
  };

  const schedulePendingClear = (file: string) => {
    const existingTimerId = pendingClearTimersRef.current[file];
    if (existingTimerId != null) {
      window.clearTimeout(existingTimerId);
    }

    pendingClearTimersRef.current[file] = window.setTimeout(() => {
      delete pendingClearTimersRef.current[file];
      clearPending(file);
    }, 750);
  };

  useEffect(() => {
    return () => {
      Object.values(pendingClearTimersRef.current).forEach((timerId) => {
        window.clearTimeout(timerId);
      });
    };
  }, []);

  const startDownload = async (
    item: MediaItem,
    options?: DownloadOptions,
  ): Promise<number> => {
    const key = fileKey(item);
    if (!markPending(key)) {
      return -1;
    }

    const title = item.tmdb_title ?? item.tmdb_title_en ?? item.title ?? item.filename;

    try {
      const id = await call<number>("queue_download", {
        accountId: accountOf(item),
        ftpPath: item.ftp_path,
        filename: item.filename,
        mediaTitle: item.tmdb_title ?? item.title ?? undefined,
        replaceExisting: options?.replace === true,
      });
      schedulePendingClear(key);
      window.dispatchEvent(new CustomEvent<DownloadFeedbackDetail>("download:feedback", {
        detail: { kind: "success", title },
      }));
      return id;
    } catch (error) {
      clearPending(key);
      window.dispatchEvent(new CustomEvent<DownloadFeedbackDetail>("download:feedback", {
        detail: { kind: "error", title },
      }));
      throw error;
    }
  };

  return {
    startDownload,
    isDownloadPending: (file: string) => pendingPaths.has(file),
  };
}
