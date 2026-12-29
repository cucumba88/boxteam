import { call, isTauri } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { NoticeTopic } from "./types";

/** Push notifications of this browser (Web Push). The desktop app has none:
 *  its window is not a browser with a push service behind. */

export type PushTopicName = Extract<NoticeTopic, "requests" | "followed" | "downloads" | "download_errors">;

export interface PushTopic {
  topic: PushTopicName;
  on: boolean;
  /** It also reaches them by Telegram. */
  telegram: boolean;
}

interface PushInfo {
  key: string;
  topics: PushTopic[];
}

export type PushState =
  /** iPhone or iPad, in the browser: only from the home screen. */
  | "install"
  /** Opened without HTTPS. */
  | "insecure"
  | "unsupported"
  /** They said no in the browser: only its settings can undo it. */
  | "blocked"
  | "off"
  | "on";

/** `?aviso=<id>`: opened from a notification. Read before the app's own
 *  navigation rewrites the address. */
const OPENED = typeof window === "undefined" ? null : Number(new URLSearchParams(window.location.search).get("aviso")) || null;
let opened = OPENED;

/** The notice that opened the app, once. */
export function takeOpenedNotice(): number | null {
  const id = opened;
  opened = null;
  return id;
}

/** What the service worker sends when the app was already open. */
export interface OpenNoticeMessage {
  type: "notice:open";
  id: number;
}

export function isOpenNoticeMessage(data: unknown): data is OpenNoticeMessage {
  return typeof data === "object" && data !== null && (data as OpenNoticeMessage).type === "notice:open";
}

function isIos(): boolean {
  // An iPad says it is a Mac, but no Mac has a touch screen.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function current(): Promise<PushSubscription | null> {
  if (isTauri() || !supported()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushState(): Promise<PushState> {
  if (!window.isSecureContext) return "insecure";
  if (!supported()) return isIos() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return (await current()) && Notification.permission === "granted" ? "on" : "off";
}

export function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64url.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const used = subscription.options.applicationServerKey;
  // Some browsers don't tell: then it is taken as good.
  if (!used) return true;
  const a = new Uint8Array(used);
  return a.length === key.length && a.every((b, i) => b === key[i]);
}

async function subscribe(key: Uint8Array<ArrayBuffer>): Promise<PushSubscription> {
  await navigator.serviceWorker.register("/sw.js");
  const registration = await navigator.serviceWorker.ready;
  const old = await registration.pushManager.getSubscription();
  if (old && sameKey(old, key)) return old;
  // Made for another install's key (a restored server): of no use any more.
  await old?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

async function register(subscription: PushSubscription, language: AppLanguage, welcome: boolean): Promise<void> {
  const { endpoint, keys } = subscription.toJSON();
  await call("push_on", { endpoint, p256dh: keys?.p256dh, auth: keys?.auth, language, welcome });
}

export const pushInfo = () => call<PushInfo>("get_push");

/** From a tap: the browser asks for permission. Sends one to see it works.
 *  `key` comes loaded: Safari forgets the tap if something is awaited before. */
export async function turnPushOn(key: string, language: AppLanguage): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "blocked" : "off";
  const subscription = await subscribe(bytes(key));
  try {
    await register(subscription, language, true);
  } catch (e) {
    await subscription.unsubscribe();
    throw e;
  }
  return "on";
}

export async function turnPushOff(): Promise<void> {
  const subscription = await current();
  if (!subscription) return;
  await subscription.unsubscribe();
  // If this fails, the push service tells the server the next time.
  await call("push_off", { endpoint: subscription.endpoint }).catch(() => undefined);
}

/** On each start: a new session, language or key reaches the server. */
export async function renewPush(language: AppLanguage): Promise<void> {
  if (!(await current()) || Notification.permission !== "granted") return;
  const { key } = await pushInfo();
  await register(await subscribe(bytes(key)), language, false);
}

/** Signing out: this device goes quiet, and what it was showing goes away.
 *  The server forgets it with the session. */
export async function forgetPush(): Promise<void> {
  if (isTauri() || !supported()) return;
  await (await current())?.unsubscribe();
  await tidyNotifications([], 0);
}

/** Takes away the notifications already seen in the app, and puts the unread
 *  count on its icon. */
export async function tidyNotifications(unreadIds: number[], unread: number): Promise<void> {
  if (isTauri()) return;
  if ("setAppBadge" in navigator) await navigator.setAppBadge(unread).catch(() => undefined);
  if (!supported()) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const keep = new Set(unreadIds.map(noticeTag));
  for (const n of (await registration?.getNotifications()) ?? []) {
    if (unread === 0 || (n.tag.startsWith("notice-") && !keep.has(n.tag))) n.close();
  }
}

export const noticeTag = (id: number) => `notice-${id}`;
