#!/usr/bin/env node
// End-to-end checks of using the app with a finger, in web mode against a
// mocked API.
//
// Usage: npm run build && node scripts/e2e/touch.mjs [--dist dist] [--port 4433] [--shots <dir>]
// Playwright is resolved from NODE_PATH or a local install; set
// BOXTEAM_E2E_BROWSER to use an installed Chromium browser.
//
// Checks:
//   1. Going back closes the open sheet, dialog or list and stays on the page;
//      closing by hand leaves no extra step in the history.
//   2. Buttons take a finger of 44px, and none covers its neighbour.
//   3. Pulling a list down refreshes it; scrolling it does not.
//   4. The download button is in sight on a series (phone) and a film (desktop).
//   5. Motion stays cheap and follows the system's «reduce motion».
//   6. iOS finds a solid colour for its status bar, so it does not blur the top.
//   7. A long quality label fits on a small poster.
//   8. A section that breaks does not take the menu with it.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const args = Object.fromEntries(
  process.argv.slice(2).flatMap((cur, i, arr) => (cur.startsWith("--") ? [[cur.slice(2), arr[i + 1]]] : [])),
);
const port = Number(args.port ?? 4433);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  let file = join(dist, path);
  if (!existsSync(file) || path.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

const GB = 1024 ** 3;
const KINDS = ["movie", "tv", "movie", "classic", "movie", "classic_tv", "documentary", "tv"];
const media = Array.from({ length: 40 }, (_, i) => {
  const kind = KINDS[i % 8];
  const tv = kind.includes("tv");
  return {
    id: i + 1, account_id: 1, ftp_path: `/media/${i}.mkv`, filename: `Titulo.${i}.mkv`, size_bytes: 5 * GB,
    title: `Título ${i}`, year: 1990 + (i % 30), resolution: "1080p", release_type: "WEB-DL", media_type: kind,
    tmdb_id: 100 + i, tmdb_type: tv ? "tv" : "movie", tmdb_title: `Título ${i}`, tmdb_poster: `/p${i}.jpg`,
    season: tv ? 1 : null, episode: tv ? 1 : null, indexed_at: "2026-01-01",
  };
});
for (const m of media.filter((x) => x.media_type === "movie")) m.release_type = "WEB-DL Micro";
// Two versions of one film.
media[2] = { ...media[0], id: 3, ftp_path: "/media/2.mkv", filename: "Titulo.0.4K.mkv", resolution: "2160p", size_bytes: 18 * GB };
const download = (id, status, done) => ({
  id, account_id: 1, ftp_path: `/media/${id}.mkv`, filename: `Titulo.${id}.mkv`, local_path: `/d/${id}.mkv`, media_title: `Título ${id}`,
  status, bytes_done: done * GB, bytes_total: 5 * GB, attempt: 0, added_at_ms: 1000 - id,
});
const peticiones = { account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "ana", role: "user" };
const API = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "ana@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/media": media,
  "/api/media/badges": {},
  "/api/downloads": [download(1, "downloading", 2), download(3, "queued", 0), download(4, "done", 5)],
  "/api/uploads": { paused: false, queue_mode: true, items: [{ id: 1, status: "queued", filename: "x.mkv", remote_path: "/media/x.mkv", local_path: "/x.mkv", bytes_done: 0, bytes_total: GB, title: "X" }] },
  "/api/peticiones/account": peticiones,
  "/api/peticiones/accounts": [peticiones],
  "/api/peticiones/login": { telegram: false },
  "/api/lists": { lists: [], telegram: false },
};
const BARE = { "/api/uploads": { paused: false, queue_mode: false, items: [] }, "/api/peticiones/account": null, "/api/peticiones/accounts": [] };

/** Answers for `over`: a proxy error, and no connection. */
const FAIL = Symbol("502");
const GONE = Symbol("offline");

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const pageErrors = [];
async function open(path, over = {}, { delay = 0, width = 393, height = 852, last = [] } = {}) {
  const mobile = width < 768;
  const page = await browser.newPage({ locale: "es-ES", viewport: { width, height }, isMobile: mobile, hasTouch: mobile, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route(/image\.tmdb\.org/, (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.route(/\/api\//, async (r) => {
    const at = new URL(r.request().url()).pathname;
    if (delay && !/auth|server-info|settings/.test(at)) await new Promise((k) => setTimeout(k, delay));
    if (over[at] === FAIL) return r.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad Gateway</h1>" }).catch(() => {});
    if (over[at] === GONE) return r.abort().catch(() => {});
    await r.fulfill({ contentType: "application/json", body: JSON.stringify(at in over ? over[at] : (API[at] ?? [])) }).catch(() => {});
  });
  await page.addInitScript((sections) => {
    (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
    localStorage.setItem("boxteam.cuenta.telegramLater", "1");
    for (const s of sections) localStorage.setItem(`boxteam:nav-${s}`, "1");
  }, last);
  await page.goto(`http://localhost:${port}/${path}`);
  return page;
}

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 6).join(" ")}`);
  }
};
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const both = { last: ["peticiones", "uploads"] };

const path = (page) => new URL(page.url()).pathname;
const tab = (page, name) => page.locator(".mobile-tabbar button", { hasText: name }).click();
const more = async (page, name) => {
  await tab(page, "Más");
  await page.locator(".more-sheet-row", { hasText: name }).click();
};
const ready = (page) => page.waitForSelector("[data-alpha] img");
const settle = (page) => page.waitForTimeout(250);
const request = { id: 1, account_id: 1, media_type: "movie", tmdb_id: 900, season: null, title: "Título pedido", year: 2025, poster_path: null, status: "pending", reject_reason: null, created_by: "ana", created_at: 1, updated_at: 1, votes: 2, voted_by_me: false, admin_note: null, admin_note_at: null, uploaded_at: null, votes_hd: 1, votes_uhd: 1, my_quality: null, my_note: null, voters: [] };
const list = { id: 7, name: "Para ver en Navidad", until: null, closed: false, created_by: "ana", created_at: 1, shared: false, can_manage: false, titles: 0, votes: 0, posters: [], people: ["ana"] };
const extra = { "/api/peticiones": [request], "/api/lists": { lists: [list], telegram: false }, "/api/lists/7": { ...list, items: [] } };

/** Drag with one finger, straight down or up. */
async function drag(page, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const at = (y) => [{ x: 200, y }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
  for (let i = 1; i <= 8; i += 1) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(from + ((to - from) * i) / 8) });
  return () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

try {
  await Promise.all([
    ...[
      ["the filters", "", (p) => p.getByRole("button", { name: "Filtros" }).click(), (p) => p.getByText("Resolución", { exact: true })],
      ["«Más»", "", (p) => tab(p, "Más"), (p) => p.locator(".more-sheet")],
      ["the request form", "peticiones", (p) => p.getByRole("button", { name: "Pedir", exact: true }).click(), (p) => p.getByRole("dialog")],
      ["a request", "peticiones", (p) => p.getByRole("button", { name: "Ver la petición de Título pedido" }).click(), (p) => p.getByRole("dialog")],
      ["the form of a new list", "listas", (p) => p.getByRole("button", { name: "Nueva lista" }).click(), (p) => p.getByRole("dialog")],
      ["a list", "listas", (p) => p.getByText("Para ver en Navidad").click(), (p) => p.getByRole("button", { name: /^(Listas|Volver|Atrás|Todas las listas)/ })],
      ["the notices", "", (p) => p.getByRole("button", { name: /^Avisos/ }).click(), (p) => p.getByRole("dialog")],
    ].map(([name, at, show, what]) =>
      check(`back closes ${name}`, async () => {
        const page = await open(at, extra, both);
        await (at ? page.locator(".mobile-tabbar") : page.locator("[data-alpha] img").first()).waitFor();
        await settle(page);
        const before = await page.evaluate(() => history.length);
        await show(page);
        await what(page).first().waitFor();
        await settle(page);
        assert.equal(await page.evaluate(() => history.length), before + 1);
        await page.evaluate(() => history.back());
        await what(page).first().waitFor({ state: "detached" });
        await settle(page);
        assert.equal(path(page), `/${at}`);
        // Again, now closing it by hand: the next "back" has to leave.
        await page.evaluate(() => history.pushState({}, "", location.pathname));
        await show(page);
        await what(page).first().waitFor();
        await settle(page);
        await page.goBack();
        await what(page).first().waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => history.state?.overlay ?? 0), 0);
        await page.close();
      }),
    ),
    check("closing by hand and going to another section leave a clean history", async () => {
      const page = await open("", extra, both);
      await ready(page);
      await tab(page, "Descargas");
      await tab(page, "Más");
      await settle(page);
      await page.locator(".more-sheet").press("Escape");
      await page.locator(".more-sheet").waitFor({ state: "detached" });
      await settle(page);
      assert.equal(await page.evaluate(() => history.state?.overlay ?? 0), 0);
      assert.equal(path(page), "/descargas");
      await more(page, "Listas");
      await settle(page);
      assert.equal(path(page), "/listas");
      await page.goBack();
      await settle(page);
      assert.equal(path(page), "/descargas");
      await page.goBack();
      await settle(page);
      assert.equal(path(page), "/");
      await page.close();
    }),
    check("filters chosen in the sheet stay after going back", async () => {
      const page = await open("", extra, both);
      await ready(page);
      await page.getByRole("button", { name: "Filtros" }).click();
      await page.locator(".filter-pills button", { hasText: "4K" }).click();
      await settle(page);
      const search = new URL(page.url()).search;
      assert.notEqual(search, "");
      await page.goBack();
      await page.locator(".filter-pills").first().waitFor({ state: "detached" });
      await settle(page);
      assert.equal(new URL(page.url()).search, search);
      await page.close();
    }),
  ]);
  await Promise.all([
    ...[
      ["the library", "", async () => {}],
      ["the filters", "", (p) => p.getByRole("button", { name: "Filtros" }).click()],
      ["Peticiones", "peticiones", (p) => p.locator(".peticion-vote").waitFor()],
      ["Descargas", "descargas", (p) => p.locator(".transfer-chips").waitFor()],
    ].map(([name, at, go]) =>
      check(`a finger fits: ${name}`, async () => {
        const page = await open(at, extra, both);
        if (!at) await ready(page);
        await go(page);
        await page.waitForTimeout(500);
        const bad = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll("button")) {
            // The one over a whole request card, under its own buttons.
            if (el.parentElement?.matches("article")) continue;
            const r = el.getBoundingClientRect();
            if (!r.width || el.disabled || r.left < 0 || r.right > innerWidth || r.top < 8 || r.bottom > innerHeight - 8) continue;
            const x = r.left + r.width / 2;
            const y = r.top + r.height / 2;
            const mine = (py) => el.contains(document.elementFromPoint(x, py));
            if (!mine(y)) continue;
            const name = (el.getAttribute("aria-label") || el.innerText).trim().slice(0, 30);
            if (!mine(r.top + 1.5) || !mine(r.bottom - 1.5)) out.push(`${name}: covered`);
            let tall = 1;
            for (let d = 1; d < 30 && mine(y - d); d += 1) tall += 1;
            for (let d = 1; d < 30 && mine(y + d); d += 1) tall += 1;
            if (tall < 40) out.push(`${name}: ${tall}px`);
          }
          return out;
        });
        assert.equal(bad.join(", "), "");
        await page.close();
      }),
    ),
    ...[
      ["Descargas", "descargas", "GET", "/api/downloads"],
      ["Peticiones", "peticiones", "GET", "/api/peticiones"],
      ["the library", "", "POST", "/api/indexing/start"],
    ].map(([name, at, method, api]) =>
      check(`pulling down refreshes ${name}`, async () => {
        const page = await open(at, extra, both);
        await page.locator({ peticiones: ".peticion-vote", descargas: ".transfer-compact-main" }[at] ?? "[data-alpha] img").first().waitFor();
        await page.waitForTimeout(600);
        const asked = page.waitForRequest((r) => r.method() === method && new URL(r.url()).pathname === api);
        const release = await drag(page, 420, 620);
        await page.getByText("Suelta para actualizar").waitFor();
        await shot(page, `pull-${at || "library"}`);
        await release();
        await asked;
        await page.locator(".pull-indicator").waitFor({ state: "detached" });
        await (await drag(page, 620, 420))();
        assert.equal(await page.locator(".pull-indicator").count(), 0);
        await page.close();
      }),
    ),
    check("the series page downloads the season from a fixed button", async () => {
      const page = await open("series/107", extra, both);
      const button = page.locator(".detail-download-bar button");
      await button.waitFor();
      assert.match(await button.innerText(), /^Descargar T01 · .*1080p · 1 episodio$/);
      assert.ok(await button.evaluate((el) => el.getBoundingClientRect().bottom < innerHeight - 50 && el.getBoundingClientRect().right < innerWidth));
      await shot(page, "series");
      await page.close();
    }),
    check("iOS gets a solid colour for the status bar, in both themes and over a sheet", async () => {
      const page = await open("", extra);
      await ready(page);
      // WebKit hit-tests 4px below the top, ignoring pointer-events, and wants
      // a fixed full-width box over 10px tall with a solid background-color.
      const probe = () => page.evaluate(() => {
        const box = document.querySelector(".status-bar-tint");
        box.style.pointerEvents = "auto";
        const hit = document.elementFromPoint(innerWidth / 2, 4) === box;
        box.style.pointerEvents = "";
        const style = getComputedStyle(box);
        const r = box.getBoundingClientRect();
        return {
          hit, position: style.position, full: r.width === innerWidth && r.height > 10, clip: style.backgroundClip,
          colour: style.backgroundColor, page: getComputedStyle(document.body).backgroundColor,
          passes: document.elementFromPoint(innerWidth / 2, 4) !== box,
          bar: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content,
        };
      });
      const expected = (colour) => ({ hit: true, position: "fixed", full: true, clip: "text", colour, page: colour, passes: true, bar: "default" });
      assert.deepEqual(await probe(), expected("rgb(13, 13, 15)"));
      await page.locator(".mobile-tabbar button", { hasText: "Más" }).click();
      await page.locator(".more-sheet").waitFor();
      assert.deepEqual(await probe(), expected("rgb(13, 13, 15)"));
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
      assert.deepEqual(await probe(), expected("rgb(244, 244, 246)"));
      await page.close();
    }),
    check("a long quality label fits on a small poster", async () => {
      const page = await open("", extra);
      await ready(page);
      const label = page.getByTitle("WEB-DL Micro · 1080p").first();
      await label.waitFor();
      assert.equal(await label.innerText(), "Micro · 1080p");
      assert.ok(await label.evaluate((el) => [el, ...el.children].every((n) => n.scrollWidth <= n.clientWidth + 1)));
      await page.close();
    }),
    check("motion only uses what the compositor runs, and stops with reduced motion", async () => {
      const running = (page) => page.evaluate(() => document.getAnimations()
        .filter((a) => !(a instanceof CSSTransition))
        .map((a) => ({ name: a.animationName ?? "section", props: Object.keys(a.effect.getKeyframes()[0]).filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k)), ms: a.effect.getComputedTiming().duration })));
      for (const reduce of [false, true]) {
        const page = await open("", extra);
        await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
        await ready(page);
        // Slowed down so that they can be caught in the act.
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Animation.enable");
        await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
        await page.locator(".mobile-tabbar button", { hasText: "Más" }).click();
        await page.locator(".more-sheet").waitFor();
        const sheet = await running(page);
        assert.ok(sheet.length > 0);
        await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
        await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
        await page.locator(".mobile-tabbar button", { hasText: "Descargas" }).click();
        await page.waitForTimeout(100);
        const section = (await running(page)).filter((a) => a.name === "section");
        assert.equal(section.length, reduce ? 0 : 1);
        for (const a of [...sheet, ...section]) {
          assert.ok(a.props.every((p) => ["opacity", "translate", "scale", "transform"].includes(p)), JSON.stringify(a));
          assert.ok(a.ms <= (reduce ? 1 : 250), JSON.stringify(a));
        }
        await page.close();
      }
    }),
    check("a title opened from the palette stays open, and back returns", async () => {
      const page = await open("", extra, { ...both, width: 1280, height: 800 });
      await ready(page);
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".cmdk-input").fill("Título 12");
      await settle(page);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(500);
      assert.equal(path(page), "/peliculas/112");
      await page.goBack();
      await settle(page);
      assert.equal(path(page), "/");
      await page.close();
    }),
    check("the film page on desktop has the button up front, with its version", async () => {
      const page = await open("peliculas/100", extra, { ...both, width: 1280, height: 800 });
      const button = page.getByRole("button", { name: /^Descargar/ }).first();
      await button.waitFor();
      assert.match(await button.innerText(), /1080p|4K|2160p/);
      await shot(page, "film");
      await page.close();
    }),
  ]);
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
  await check("a section that breaks leaves the menu working", async () => {
    // Not what the server sends: drawing it throws.
    const page = await open("peticiones", { ...extra, "/api/peticiones": [{ ...request, release_state: "stream", platforms: 3 }] }, both);
    await page.getByText("Esta sección ha fallado").waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(), /undefined|Cannot read/);
    await shot(page, "broken");
    await tab(page, "Biblioteca");
    await ready(page);
    await page.close();
  });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
