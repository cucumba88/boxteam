#!/usr/bin/env node
// End-to-end checks of what is on screen while data arrives and when there is
// none, in web mode against a mocked API.
//
// Usage: npm run build && node scripts/e2e/loading-empty.mjs [--dist dist] [--port 4432] [--shots <dir>]
// Playwright is resolved from NODE_PATH or a local install; set
// BOXTEAM_E2E_BROWSER to use an installed Chromium browser.
//
// Checks:
//   1. Every section draws a skeleton, never an empty message, on a slow server.
//   2. The menu keeps last time's sections while the server answers.
//   3. An empty section says so without blaming filters nobody set; search and
//      filters each offer their own way out.
//   4. What could not be read says so, in Spanish, with a way to try again.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const args = Object.fromEntries(
  process.argv.slice(2).flatMap((cur, i, arr) => (cur.startsWith("--") ? [[cur.slice(2), arr[i + 1]]] : [])),
);
const port = Number(args.port ?? 4432);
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
    // Not a new device: those wait for the account's settings.
    localStorage.setItem("boxteam.synced.v1", "{}");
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
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 3).join(" ")}`);
  }
};
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const both = { last: ["peticiones", "uploads"] };
const SECTIONS = ["", "watchlist", "peticiones", "listas", "estadisticas", "descargas", "subidas", "descubrir"];

const noClassics = { "/api/media": media.filter((m) => !m.media_type.startsWith("classic")) };
try {
  await Promise.all([
    ...SECTIONS.map((path) =>
      check(`a skeleton while loading: /${path}`, async () => {
        const page = await open(path, {}, { delay: 1500, ...both });
        await page.locator(".skeleton").first().waitFor();
        assert.doesNotMatch(await page.locator("body").innerText(), /Aún no|Todavía no|vacía|No hay|Conecta tu cuenta/);
        await shot(page, `loading-${path || "library"}`);
        await page.close();
      }),
    ),
    check("the menu does not change when the server answers", async () => {
      const page = await open("", {}, { delay: 1200, width: 1280, height: 800, ...both });
      const labels = () => page.locator(".shell-sidebar-section .shell-sidebar-item-label").allInnerTexts();
      await page.locator(".skeleton").first().waitFor();
      const before = await labels();
      assert.equal(before.length, 8);
      await page.waitForSelector("[data-alpha] img");
      assert.deepEqual(await labels(), before);
      await page.close();
    }),
    check("an empty section does not blame filters", async () => {
      const page = await open("series-clasicas", noClassics);
      await page.getByText("Aún no hay series clásicas").waitFor();
      assert.equal(await page.getByRole("button", { name: /Limpiar|Quitar filtros/ }).count(), 0);
      await shot(page, "empty-section");
      await page.getByRole("button", { name: "Ver toda la biblioteca" }).click();
      await page.waitForSelector("[data-alpha] img");
      await page.close();
    }),
    check("a search in one section can be widened to all", async () => {
      const page = await open("series", {}, { width: 1280, height: 800 });
      await page.waitForSelector("[data-alpha] img");
      await page.locator(".page-toolbar input").first().fill("Título 10");
      await page.getByText("Nada coincide con «Título 10»").waitFor();
      await page.getByRole("button", { name: "Buscar en todo" }).click();
      await page.waitForSelector("[data-alpha] img");
      assert.equal(await page.locator(".page-toolbar input").first().inputValue(), "Título 10");
      await page.close();
    }),
    check("a library without files offers to refresh it", async () => {
      const page = await open("", { "/api/media": [] });
      await page.getByText("Tu biblioteca está vacía").waitFor();
      await page.close();
    }),
  ]);
  // Apart, so that not every page opens at once.
  await Promise.all([
    ...[
      ["", "/api/media"],
      ["watchlist", "/api/watchlist"],
      ["descargas", "/api/downloads"],
      ["subidas", "/api/uploads"],
      ["listas", "/api/lists"],
      ["peticiones", "/api/peticiones/accounts"],
      ["listas", "/api/peticiones/accounts"],
      ["estadisticas", "/api/peticiones/accounts"],
    ].flatMap(([path, api]) =>
      [FAIL, GONE].map((how) =>
        check(`not read is not empty: /${path}, ${api} ${how.description}`, async () => {
          const over = { [api]: how };
          const page = await open(path, over, both);
          await page.getByText("No se ha podido cargar").waitFor();
          assert.ok(await page.getByRole("button", { name: "Reintentar" }).evaluate((el) => el.getBoundingClientRect().bottom < innerHeight - 60), "in sight");
          const text = await page.locator("body").innerText();
          assert.doesNotMatch(text, /Aún no|Todavía no|vacía|sin configurar|Conecta tu cuenta|Failed|Internal|Gateway/);
          if (path) assert.equal(new URL(page.url()).pathname, `/${path}`);
          await shot(page, `failed-${path || "library"}-${how.description}`);
          delete over[api];
          // The queues also come back by themselves, maybe before the click.
          await page.getByRole("button", { name: "Reintentar" }).click({ timeout: 1000 }).catch(() => {});
          await page.getByText("No se ha podido cargar").waitFor({ state: "detached" });
          await page.close();
        }),
      ),
    ),
    check("Descubrir without titles says so", async () => {
      const page = await open("descubrir", { "/api/discover": [] });
      await page.getByText("Nada que descubrir aquí").waitFor();
      await shot(page, "empty-discover");
      await page.close();
    }),
    check("the start screen gives up waiting", async () => {
      const page = await open("", { "/api/server-info": GONE });
      await page.getByRole("button", { name: "Reintentar" }).waitFor();
      await page.getByText("No se puede conectar con BoxTeam").waitFor();
      await shot(page, "start-offline");
      await page.close();
    }),
  ]);
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
