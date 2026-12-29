/// <reference lib="webworker" />
import { pushMessage, type PushPayload } from "./features/notices/pushMessage";

/** Service worker of the web app: shows the push notifications and opens what
 *  they are about. It caches nothing, so it can never serve an old version. */
const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener("install", () => void sw.skipWaiting());
sw.addEventListener("activate", (e) => e.waitUntil(sw.clients.claim()));

sw.addEventListener("push", (e) => {
  let payload: PushPayload | null = null;
  try {
    payload = e.data?.json() as PushPayload;
  } catch {
    // Unreadable: it still has to show something.
  }
  const { title, body, tag, id } = pushMessage(payload);
  const options: NotificationOptions & { renotify: boolean } = {
    body,
    tag,
    // The same one with more in it sounds again.
    renotify: true,
    icon: "/icons/icon-192.png",
    data: { id },
  };
  const badge = payload?.unread != null && "setAppBadge" in navigator ? navigator.setAppBadge(payload.unread).catch(() => undefined) : undefined;
  e.waitUntil(Promise.all([sw.registration.showNotification(title, options), badge]));
});

sw.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const id = (e.notification.data as { id: number | null } | null)?.id ?? null;
  e.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => w.visibilityState === "visible") ?? windows[0];
      if (!open) {
        await sw.clients.openWindow(id == null ? "/" : `/?aviso=${id}`);
        return;
      }
      if (id != null) open.postMessage({ type: "notice:open", id });
      await open.focus();
    })(),
  );
});
