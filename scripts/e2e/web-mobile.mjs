#!/usr/bin/env node
// End-to-end checks of the library UI on a phone-sized screen in web mode,
// against a mocked API (same harness as web-library.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/web-mobile.mjs [--dist dist] [--port 4420] [--shots <dir>]
//        [--browser webkit|chromium]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed.
//
// Checks, at iPhone size (393×852):
//   1. The "Más secciones" menu offers the ES/EN switch, it changes the UI
//      language and the choice survives a reload.
//   2. The library grid runs down to the bottom of the screen (behind the
//      bottom tab bar) instead of stopping above it.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const playwright = createRequire(import.meta.url)("playwright");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4420);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
const browserType = playwright[args.browser ?? "chromium"];
if (shots) mkdirSync(shots, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let file = join(dist, url.pathname);
  if (!file.startsWith(dist) || !existsSync(file) || url.pathname.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

// ── Mocked API ──────────────────────────────────────────────────────────
// Enough titles to fill more than one screen, each with its own coloured
// placeholder poster so the grid reads like a real library.
const media = Array.from({ length: 24 }, (_, k) => {
  const i = k + 1;
  return {
    id: i,
    ftp_path: `/media/Film${i}.mkv`,
    filename: `Film.${i}.2020.1080p.WEB-DL.mkv`,
    title: `Film ${i}`,
    year: 2000 + i,
    resolution: "1080p",
    tmdb_id: 1000 + i,
    tmdb_type: "movie",
    media_type: "movie",
    tmdb_title: `Película ${i}`,
    tmdb_title_en: `Film ${i}`,
    tmdb_poster: `/poster${i}.jpg`,
    tmdb_rating: 7,
    indexed_at: "2026-01-01",
  };
});
const posterSvg = (n) => {
  const hue = (n * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},60%,55%)"/><stop offset="1" stop-color="hsl(${hue},60%,25%)"/></linearGradient></defs><rect width="185" height="278" fill="url(#g)"/><text x="92" y="150" font-family="sans-serif" font-size="40" font-weight="700" fill="white" text-anchor="middle">${n}</text></svg>`;
};
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
};

const browser = await browserType.launch();
const context = await browser.newContext({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: browserType !== playwright.firefox,
  hasTouch: true,
  colorScheme: "dark",
});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (route) => {
  const n = Number(route.request().url().match(/poster(\d+)/)?.[1] ?? 0);
  return route.fulfill({ body: posterSvg(n), contentType: "image/svg+xml" });
});
await page.route(/\/api\//, (route) => {
  const path = new URL(route.request().url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json({});
  return json(STATIC[path] ?? []);
});
await page.addInitScript(() => localStorage.setItem("boxteam_web_token", "e2e"));

const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const menuButton = page.locator('button[aria-label="Más secciones"], button[aria-label="More sections"]');

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
  }
};

try {
  await page.goto(`http://localhost:${port}/`);
  await page.waitForSelector("[data-alpha] img", { timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot("01-library");

  await check("grid reaches the bottom of the screen", async () => {
    const { gridBottom, viewport } = await page.evaluate(() => {
      const card = document.querySelector("[data-alpha]");
      let el = card?.parentElement ?? null;
      while (el && getComputedStyle(el).overflowY !== "auto") el = el.parentElement;
      return {
        gridBottom: el ? el.getBoundingClientRect().bottom : 0,
        viewport: window.innerHeight,
      };
    });
    assert.ok(
      viewport - gridBottom <= 1,
      `grid ends ${Math.round(viewport - gridBottom)}px above the bottom edge`,
    );
  });

  await check("menu offers the language switch", async () => {
    await menuButton.click();
    await page.waitForTimeout(300);
    await shot("02-menu");
    await page.getByRole("button", { name: "EN", exact: true }).waitFor({ timeout: 3000 });
  });

  await check("switching to EN translates the UI and survives a reload", async () => {
    await page.getByRole("button", { name: "EN", exact: true }).click();
    await page.getByRole("button", { name: /^Movies/ }).first().waitFor({ timeout: 5000 });
    await shot("03-english");
    await page.reload();
    await page.getByRole("button", { name: /^Movies/ }).first().waitFor({ timeout: 10_000 });
    await menuButton.click();
    const en = page.getByRole("button", { name: "EN", exact: true });
    assert.equal(await en.getAttribute("aria-pressed"), "true", "EN marked as current");
    await shot("04-english-after-reload");
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
