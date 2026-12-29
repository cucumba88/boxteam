#!/usr/bin/env node
// E2E of the bell: delete one (cross, or a swipe on a phone), all of them after
// confirming, and what happens when the server says no.
// Mocked API, nothing real.
//
//   node scripts/e2e/notices.mjs [--dist dist] [--port 4436] [--width 1440] [--shots <dir>]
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
const port = Number(args.port ?? 4436);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const dist = resolve(args.dist ?? "dist");
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });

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
const seed = () => [
  { id: 9, kind: "request_uploaded", title: "Dune: Parte Dos", data: { account_id: 1, request_id: 4, poster: "/p1.jpg" }, created_at: now - 240, read: false },
  { id: 8, kind: "followed", title: "Slow Horses", data: { media_type: "tv", tmdb_id: 5, season: 5, episodes: [3], poster: "/p2.jpg" }, created_at: now - 7200, read: false },
  { id: 7, kind: "download_done", title: "The Bear", data: { count: 8 }, created_at: now - 9000, read: true },
  { id: 6, kind: "download_failed", title: "Fallout", data: { error: "No queda espacio en el disco", count: 1 }, created_at: now - 90000, read: false },
  { id: 5, kind: "followed", title: "Shōgun", data: { media_type: "tv", tmdb_id: 6, season: 1, episodes: [9, 10], poster: "/p3.jpg" }, created_at: now - 200000, read: true },
];
let notices = seed();
let broken = false;
const deleted = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "user", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/media": [1, 2, 3, 4, 5, 6].map((n) => ({
    id: n, ftp_path: `/Peliculas/T${n}.mkv`, filename: `T${n}.mkv`, size_bytes: 9e9, title: `Título ${n}`, year: 2024, media_type: "movie", tmdb_type: "movie",
    tmdb_id: 900 + n, tmdb_title: `Título ${n}`, tmdb_poster: `/p${n + 3}.jpg`, account_id: 1, resolution: "1080p", added_at: "2026-12-01 10:00:00",
  })),
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route(/image\.tmdb\.org/, (route) => {
  const hue = (Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 0) * 67 + 200) % 360;
  return route.fulfill({
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" y2="1"><stop stop-color="hsl(${hue} 60% 52%)"/><stop offset="1" stop-color="hsl(${hue + 40} 55% 16%)"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/></svg>`,
  });
});
await page.route(/\/api\//, (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/notices/delete") {
    if (broken) return json({ error: "no" }, 500);
    const { id, up_to: upTo } = request.postDataJSON();
    deleted.push({ id, upTo });
    notices = notices.filter((n) => (id != null ? n.id !== id : n.id > upTo));
    return route.fulfill({ status: 204 });
  }
  if (path === "/api/notices") return json({ unread: notices.filter((n) => !n.read).length, notices, off: [] });
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => {
  localStorage.setItem("boxteam_web_token", "e2e");
  localStorage.setItem("boxteam.welcome.v1", "1");
  localStorage.setItem("boxteam.cuenta.telegramLater", "1");
});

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
const bell = page.locator(".notices-bell").first();
const rows = page.locator(".notice-row");
const count = (n) => page.waitForFunction((k) => document.querySelectorAll(".notice-row").length === k, n);
const open = async () => {
  await page.goto(`http://localhost:${port}/`);
  await page.locator(".notices-bell-count").first().waitFor({ timeout: 30_000 });
  await bell.click();
  await rows.first().waitFor();
};
/** A finger that goes `dx` to the side; `hold` runs before it lifts. */
const swipe = async (row, dx, hold) => {
  const box = await row.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const at = (x) => ({ touchPoints: [{ x, y: box.y + box.height / 2 }] });
  const from = box.x + box.width * 0.7;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", ...at(from) });
  for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", ...at(from + (dx * i) / 8) });
  await hold?.();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

try {
  await check("the cross deletes one and opens nothing", async () => {
    await open();
    await count(5);
    await shot("campana");
    await page.getByRole("button", { name: "Borrar aviso: Slow Horses" }).click();
    await count(4);
    assert.deepEqual(deleted, [{ id: 8, upTo: null }]);
    assert.equal(await bell.innerText(), "2");
    assert.equal(await page.locator(".notices-panel").count(), 1);
  });
  if (mobile) {
    await check("a short swipe springs back, a long one deletes", async () => {
      await swipe(rows.first(), -50);
      await page.waitForTimeout(300);
      await count(4);
      assert.equal(await page.locator(".notices-panel").count(), 1, "it opened the notice");
      await swipe(rows.first(), -170, () => shot("deslizar"));
      await count(3);
      assert.equal(deleted.at(-1).id, 9);
    });
  }
  await check("all of them only after confirming", async () => {
    const before = await rows.count();
    await page.getByRole("button", { name: "Borrar todos" }).click();
    await page.getByRole("heading", { name: "¿Borrar todos los avisos?" }).or(page.getByText("¿Borrar todos los avisos?")).first().waitFor();
    await shot("confirmar");
    await page.keyboard.press("Escape");
    await page.getByText("¿Borrar todos los avisos?").waitFor({ state: "detached" });
    assert.equal(await rows.count(), before);
    await page.getByRole("button", { name: "Borrar todos" }).click();
    // One arrives meanwhile: the person never saw it.
    notices = [{ id: 20, kind: "download_done", title: "Andor", data: { count: 1 }, created_at: now, read: false }, ...notices];
    await page.getByRole("button", { name: "Borrar todos" }).last().click();
    await page.getByText("Todo al día").waitFor();
    assert.equal(deleted.at(-1).id, null);
    assert.ok(deleted.at(-1).upTo < 20);
    assert.deepEqual(notices.map((n) => n.id), [20]);
    await shot("vacia");
  });
  await check("if it fails, it says so and the notice is back", async () => {
    notices = seed();
    await open();
    broken = true;
    await page.getByRole("button", { name: "Borrar aviso: Fallout" }).click();
    await page.getByText("No se ha podido borrar").waitFor();
    await count(5);
  });
  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
