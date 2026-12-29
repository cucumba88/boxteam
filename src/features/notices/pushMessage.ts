import type { AppLanguage } from "../../utils/mediaLanguage";
import { noticeText, noticeTitle, type NoticeData } from "./types";

/** What push.rs sends, already decrypted by the browser. */
export interface PushPayload {
  language: AppLanguage;
  unread?: number;
  /** Just switched on. */
  welcome?: boolean;
  /** Several at once: only how many. */
  count?: number;
  notice?: { id: number; kind: string; title: string; data: NoticeData };
}

export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  /** The notice it opens. */
  id: number | null;
}

/** The words of a notification. Always something: a push that shows nothing
 *  makes Safari withdraw the permission. */
export function pushMessage(p: PushPayload | null): PushMessage {
  const es = p?.language !== "en";
  if (p?.notice) {
    const n = { ...p.notice, created_at: 0, read: false };
    const { what, detail } = noticeText(n, es ? "es" : "en");
    const title = noticeTitle(n, es ? "es" : "en");
    return { title, body: detail ? `${what}\n${detail}` : what, tag: `notice-${n.id}`, id: n.id };
  }
  if (p?.welcome) {
    return {
      title: es ? "Notificaciones activadas" : "Notifications are on",
      body: es ? "Así te llegarán las de BoxTeam en este dispositivo." : "This is how BoxTeam's will reach this device.",
      tag: "welcome",
      id: null,
    };
  }
  return {
    title: "BoxTeam",
    body: p?.count
      ? es ? `Tienes ${p.count} avisos nuevos` : `You have ${p.count} new notices`
      : es ? "Tienes avisos nuevos" : "You have new notices",
    tag: "summary",
    id: null,
  };
}
