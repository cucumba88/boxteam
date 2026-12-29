import { useCallback, useEffect, useRef, useState } from "react";
import { pushToast } from "../../components/Toaster";
import { onBackendChange } from "../../lib/backendEvents";
import { call, isTauri } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { isOpenNoticeMessage, renewPush, takeOpenedNotice, tidyNotifications } from "./push";
import { arrivedSince, noticeText, noticeTitle, type Notice, type NoticeList, type NoticeTopic } from "./types";

const EMPTY: NoticeList = { unread: 0, notices: [], off: [] };
/** In case an event got lost. */
const POLL_MS = 60_000;
/** More than this at once arrive as a single message. */
const MAX_TOASTS = 2;

export interface UseNoticesReturn extends NoticeList {
  /** Without `id`, all of them. */
  markRead: (id?: number) => void;
  /** Without `id`, all of them. */
  remove: (id?: number) => void;
}

/** The caller's notices, kept up to date. What arrives while the app is open
 *  also shows as a message on screen; `onOpen` is its "Ver", and what a tap
 *  on a push notification does once the library is `ready`. */
export function useNotices(language: AppLanguage, onOpen: (n: Notice) => void, ready: boolean): UseNoticesReturn {
  const [list, setList] = useState<NoticeList>(EMPTY);
  /** Newest id seen; null until the first list, which never shows messages. */
  const lastId = useRef<number | null>(null);
  const latest = useRef({ language, onOpen });
  latest.current = { language, onOpen };
  const shown = useRef<Notice[]>([]);
  shown.current = list.notices;
  const reloadNow = useRef<() => Promise<void>>(async () => undefined);

  const markRead = useCallback((id?: number) => {
    setList((prev) => ({
      ...prev,
      unread: id == null ? 0 : Math.max(0, prev.unread - (prev.notices.some((n) => n.id === id && !n.read) ? 1 : 0)),
      notices: prev.notices.map((n) => (id == null || n.id === id ? { ...n, read: true } : n)),
    }));
    // If it fails, the next reload shows them unread again.
    void call("mark_notices_read", { id: id ?? null }).catch(() => undefined);
  }, []);

  const remove = useCallback((id?: number) => {
    // What arrives while they confirm is not on screen yet: it stays.
    const upTo = id == null ? Math.max(0, ...shown.current.map((n) => n.id)) : null;
    setList((prev) => {
      const gone = (n: Notice) => (id == null ? n.id <= (upTo ?? 0) : n.id === id);
      const lost = prev.notices.filter((n) => gone(n) && !n.read).length;
      return {
        ...prev,
        unread: id == null ? prev.notices.filter((n) => !gone(n) && !n.read).length : Math.max(0, prev.unread - lost),
        notices: prev.notices.filter((n) => !gone(n)),
      };
    });
    call("delete_notices", { id: id ?? null, upTo }).catch(() => {
      const es = latest.current.language === "es";
      pushToast({
        kind: "error",
        title: es ? "No se ha podido borrar" : "Couldn't delete",
        body: es ? "Prueba otra vez en un momento." : "Try again in a moment.",
      });
      void reloadNow.current();
    });
  }, []);

  useEffect(() => {
    let seq = 0;
    let alive = true;
    const announce = (arrived: Notice[]) => {
      const { language: lang, onOpen: open } = latest.current;
      const es = lang === "es";
      if (arrived.length > MAX_TOASTS) {
        pushToast({
          kind: "info",
          title: es ? `${arrived.length} avisos nuevos` : `${arrived.length} new notices`,
          body: es ? "Los tienes en la campana." : "They are in the bell.",
        });
        return;
      }
      for (const n of arrived) {
        pushToast({
          kind: n.kind === "download_failed" ? "error" : "info",
          title: noticeText(n, lang).what,
          subject: noticeTitle(n, lang),
          action: {
            label: es ? "Ver" : "View",
            onClick: () => {
              markRead(n.id);
              open(n);
            },
          },
        });
      }
    };
    const reload = async () => {
      const id = ++seq;
      const next = await call<NoticeList>("get_notices").catch(() => null);
      if (!alive || !next || id !== seq) return;
      setList(next);
      if (lastId.current != null) announce(arrivedSince(next.notices, lastId.current));
      lastId.current = Math.max(lastId.current ?? 0, ...next.notices.map((n) => n.id));
    };
    reloadNow.current = reload;
    void reload();
    const stop = onBackendChange("notices:changed", () => void reload());
    const onVisible = () => document.visibilityState === "visible" && void reload();
    const timer = window.setInterval(onVisible, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      stop();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [markRead]);

  useEffect(() => {
    if (!isTauri()) void renewPush(language).catch(() => undefined);
  }, [language]);

  // Until the first list nobody knows what is unread.
  const loaded = list !== EMPTY;
  useEffect(() => {
    if (!loaded) return;
    void tidyNotifications(list.notices.filter((n) => !n.read).map((n) => n.id), list.unread).catch(() => undefined);
  }, [loaded, list]);

  /** From a push notification, waiting for its notice and the library. */
  const [toOpen, setToOpen] = useState<number | null>(takeOpenedNotice);
  useEffect(() => {
    if (isTauri() || !("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent<unknown>) => {
      if (!isOpenNoticeMessage(e.data)) return;
      setToOpen(e.data.id);
      void reloadNow.current();
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
  useEffect(() => {
    const notice = toOpen != null && ready ? list.notices.find((n) => n.id === toOpen) : undefined;
    if (!notice) return;
    setToOpen(null);
    if (!notice.read) markRead(notice.id);
    latest.current.onOpen(notice);
  }, [toOpen, ready, list, markRead]);

  return { ...list, markRead, remove };
}

/** Which types are on, for Settings. `null` while loading. */
export function useNoticeTopics(): {
  off: NoticeTopic[] | null;
  error: string;
  /** Goes up with each change the server has kept. */
  saved: number;
  setTopic: (topic: NoticeTopic, enabled: boolean) => Promise<void>;
  reload: () => void;
} {
  const [off, setOff] = useState<NoticeTopic[] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(0);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  const reload = useCallback(() => {
    call<NoticeList>("get_notices").then((l) => setOff(l.off), fail);
  }, []);
  useEffect(reload, [reload]);

  const setTopic = useCallback(async (topic: NoticeTopic, enabled: boolean) => {
    const put = (on: boolean) =>
      setOff((prev) => [...(prev ?? []).filter((t) => t !== topic), ...(on ? [] : [topic])]);
    setError("");
    put(enabled);
    try {
      await call("set_notice_topic", { topic, enabled });
      setSaved((n) => n + 1);
    } catch (e) {
      put(!enabled);
      fail(e);
    }
  }, []);

  return { off, error, saved, setTopic, reload };
}
