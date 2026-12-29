#!/usr/bin/env node
// E2E of push notifications: Settings (off, on, types, Telegram), the service
// worker's notification and what a tap opens.
// Mocked API and push service, nothing real: the message is handed to the
// service worker through DevTools.
//
//   node scripts/e2e/push.mjs [--dist dist] [--port 4446] [--width 1440] [--shots <dir>]
//
// Playwright: from NODE_PATH or a local install (PW_CHROME = browser binary).

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const loadPw = () => {
  for (const name of ["playwright", "playwright-core"]) {
    try {
      return require(name);
    } catch {}
  }
  throw new Error("Playwright not found: install it or set NODE_PATH");
};
const { chromium } = loadPw();

const argv = process.argv.slice(2);
const args = Object.fromEntries(argv.flatMap((a, i) => (a.startsWith("--") ? [[a.slice(2), argv[i + 1] ?? true]] : [])));
const port = Number(args.port ?? 4446);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const dist = resolve(args.dist ?? "dist");
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });
const origin = `http://localhost:${port}`;

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let file = join(dist, url.pathname);
  if (!file.startsWith(dist) || !existsSync(file) || url.pathname.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

// ── Mocked API ──────────────────────────────────────────────────────────
const now = Math.floor(Date.now() / 1000);
const notices = [
  { id: 9, kind: "followed", title: "Título 2", data: { media_type: "movie", tmdb_id: 902 }, created_at: now - 60, read: false },
  { id: 8, kind: "download_done", title: "The Bear", data: { count: 8 }, created_at: now - 600, read: false },
];
let telegram = true;
let topics = { requests: true, followed: true, downloads: false, download_errors: true };
const list = () => Object.entries(topics).map(([topic, on]) => ({ topic, on, telegram: topic === "downloads" && telegram }));
const calls = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "user", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/media": [1, 2, 3].map((n) => ({
    id: n, ftp_path: `/Peliculas/T${n}.mkv`, filename: `T${n}.mkv`, size_bytes: 9e9, title: `Título ${n}`, year: 2024, media_type: "movie", tmdb_type: "movie",
    tmdb_id: 900 + n, tmdb_title: `Título ${n}`, tmdb_poster: null, account_id: 1, resolution: "1080p", added_at: "2026-12-01 10:00:00",
  })),
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
await context.grantPermissions(["notifications"], { origin });
const pageErrors = [];
await context.route(/image\.tmdb\.org/, (route) => route.abort());
await context.route(/\/api\//, (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (request.method() !== "GET") calls.push([path, request.postDataJSON()]);
  if (path === "/api/push" && request.method() === "GET") return json({ key: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", topics: list() });
  if (path === "/api/push/topics") {
    const { topic, enabled } = request.postDataJSON();
    topics = { ...topics, [topic]: enabled };
    if (topic === "downloads" && enabled) telegram = false;
    return json(list());
  }
  if (path === "/api/push" || path === "/api/push/off") return route.fulfill({ status: 204 });
  if (path === "/api/notifications/subscription") return json({ telegram_chat_id: "123", notify_new_content: true, notify_downloads: telegram });
  if (path === "/api/notices/read") {
    const { id } = request.postDataJSON();
    for (const n of notices) if (id == null || n.id === id) n.read = true;
    return route.fulfill({ status: 204 });
  }
  if (path === "/api/notices") return json({ unread: notices.filter((n) => !n.read).length, notices, off: [] });
  return json(STATIC[path] ?? []);
});
await context.addInitScript(() => {
  localStorage.setItem("boxteam_web_token", "e2e");
  localStorage.setItem("boxteam.welcome.v1", "1");
  localStorage.setItem("boxteam.cuenta.telegramLater", "1");
  // The push service of the browser: a subscription that lives in this tab.
  const make = (key) => ({
    endpoint: "https://web.push.apple.com/e2e",
    options: { applicationServerKey: key },
    toJSON: () => ({ endpoint: "https://web.push.apple.com/e2e", keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => (localStorage.removeItem("e2e.sub"), true),
  });
  PushManager.prototype.getSubscription = async () => (localStorage.getItem("e2e.sub") ? make(null) : null);
  PushManager.prototype.subscribe = async (o) => (localStorage.setItem("e2e.sub", "1"), make(o.applicationServerKey.buffer));
});
const page = await context.newPage();
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
page.setDefaultTimeout(6000);

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 14).join(" / ")}`);
  }
};
const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}${mobile ? "-mobile" : ""}.png`) });
};
const lastCall = (path) => calls.filter((c) => c[0] === path).at(-1)?.[1];
const waitCall = async (path) => {
  for (let i = 0; i < 40 && !lastCall(path); i++) await page.waitForTimeout(100);
  return lastCall(path);
};
const main = page.getByRole("switch", { name: "Notificaciones en este dispositivo" });
const topic = (name) => page.getByRole("switch", { name: `Notificación: ${name}` });
const openSettings = async () => {
  await page.goto(origin);
  await page.locator(".notices-bell").first().click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Elegir qué avisos quiero" }).click();
  await main.waitFor();
};
/** Hands a message to the service worker, as the push service would. */
const push = async (payload) => {
  const cdp = await context.newCDPSession(page);
  const seen = new Promise((r) => cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => e.registrations[0] && r(e.registrations[0].registrationId)));
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId: await seen, data: JSON.stringify(payload) });
  await cdp.detach();
};
const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag })));
const waitShown = async (n) => {
  for (let i = 0; i < 40; i++) {
    const all = await shown();
    if (all.length === n) return all;
    await page.waitForTimeout(100);
  }
  throw new Error(`expected ${n} notifications, got ${JSON.stringify(await shown())}`);
};

try {
  await check("off until switched on, and then it sends one to try", async () => {
    await openSettings();
    await main.and(page.locator('[aria-checked="false"]:enabled')).waitFor();
    assert.equal(await topic("Petición cumplida").count(), 0);
    await shot("push-apagadas");
    await main.click();
    await main.and(page.locator('[aria-checked="true"]')).waitFor();
    assert.deepEqual(lastCall("/api/push"), { endpoint: "https://web.push.apple.com/e2e", p256dh: "p", auth: "a", language: "es", welcome: true });
  });
  await check("downloads go by Telegram or here, not both", async () => {
    await page.getByText("Te llega por Telegram. Si la activas aquí, dejará de llegarte allí.").waitFor();
    await topic("Descarga terminada").scrollIntoViewIfNeeded();
    await shot("push-tipos");
    await topic("Descarga terminada").click();
    await topic("Descarga terminada").and(page.locator('[aria-checked="true"]')).waitFor();
    await page.getByText("Una sola por título").waitFor();
    assert.deepEqual(lastCall("/api/push/topics"), { topic: "downloads", enabled: true });
    await topic("Descarga fallida").click();
    await topic("Descarga fallida").and(page.locator('[aria-checked="false"]')).waitFor();
  });
  await check("it is renewed on each start, without another try", async () => {
    calls.length = 0;
    await page.goto(origin);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    assert.equal((await waitCall("/api/push")).welcome, false);
  });
  await check("a message becomes a notification with the bell's words", async () => {
    await push({ language: "es", unread: 2, notice: notices[1] });
    assert.deepEqual(await waitShown(1), [{ title: "The Bear", body: "8 descargas terminadas", tag: "notice-8" }]);
    // The same one again takes its place; a broken one still shows something.
    await push({ language: "es", unread: 2, notice: { ...notices[1], data: { count: 9 } } });
    await page.waitForTimeout(300);
    assert.equal((await waitShown(1))[0].body, "9 descargas terminadas");
    await push({ language: "es", unread: 5, count: 5 });
    assert.ok((await waitShown(2)).some((n) => n.body === "Tienes 5 avisos nuevos"));
  });
  await check("a tap with the app open goes to the title and marks it read", async () => {
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "notice:open", id: 9 } })));
    await page.waitForURL(/902/);
    assert.deepEqual(await waitCall("/api/notices/read"), { id: 9 });
  });
  await check("a tap with the app closed does too", async () => {
    notices[0].read = false;
    calls.length = 0;
    await page.goto(`${origin}/?aviso=9`);
    await page.waitForURL(/902/, { timeout: 15_000 });
    assert.deepEqual(await waitCall("/api/notices/read"), { id: 9 });
    assert.ok(!page.url().includes("aviso"));
  });
  await check("reading everything clears what the phone shows", async () => {
    await page.goto(origin);
    await page.locator(".notices-bell").first().click({ timeout: 30_000 });
    await page.getByRole("button", { name: "Marcar todos como leídos" }).click();
    await waitShown(0);
  });
  await check("switching it off tells the server", async () => {
    await openSettings();
    await main.and(page.locator('[aria-checked="true"]:enabled')).click();
    await main.and(page.locator('[aria-checked="false"]')).waitFor();
    assert.deepEqual(lastCall("/api/push/off"), { endpoint: "https://web.push.apple.com/e2e" });
    assert.equal(await topic("Petición cumplida").count(), 0);
  });
  await check("an iPhone in Safari is told to add it to the home screen", async () => {
    const iphone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1" });
    const p = await iphone.newPage();
    await p.routeWebSocket(/\/api\/ws/, () => {});
    await p.route(/\/api\//, (route) => {
      const path = new URL(route.request().url()).pathname;
      const body = path === "/api/push" ? { key: "AA", topics: list() } : path === "/api/notices" ? { unread: 0, notices: [], off: [] } : STATIC[path] ?? [];
      return route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
    });
    await p.addInitScript(() => {
      delete window.PushManager;
      localStorage.setItem("boxteam_web_token", "e2e");
      localStorage.setItem("boxteam.welcome.v1", "1");
      localStorage.setItem("boxteam.cuenta.telegramLater", "1");
    });
    await p.goto(origin);
    await p.locator(".notices-bell").first().click({ timeout: 30_000 });
    await p.getByRole("button", { name: "Elegir qué avisos quiero" }).click();
    await p.getByText("Añadir a pantalla de inicio").waitFor();
    assert.ok(await p.getByRole("switch", { name: "Notificaciones en este dispositivo" }).isDisabled());
    if (shots && mobile) await p.screenshot({ path: join(shots, "push-iphone-mobile.png") });
    await iphone.close();
  });
  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
