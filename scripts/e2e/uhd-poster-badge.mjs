#!/usr/bin/env node
// End-to-end check of the gold "4K" poster badge (MediaCard) and its switch
// in Ajustes › Apariencia, in web mode against a mocked API (same harness as
// poster-best-version.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/uhd-poster-badge.mjs [--dist dist] [--port 4422] [--shots <dir>] [--real-posters 1] [--browser <path>]
//
// --real-posters loads the TMDB posters from the network (for screenshots);
// without it they are a 1×1 placeholder. Playwright is not a project
// dependency: it is resolved from NODE_PATH. Exits non-zero if any check failed.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4422);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
const realPosters = !!args["real-posters"];
if (shots) mkdirSync(shots, { recursive: true });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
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
// Real titles and posters from a test library; resolution/HDR values are the
// spellings the library stores ("2160P" and "4K" both exist).
const film = (id, title, poster, resolution, hdr, release_type) => ({
  id, title, year: 2026, tmdb_id: 880000 + id, tmdb_type: "movie", media_type: "movie",
  tmdb_title: title, tmdb_poster: poster, resolution, hdr, release_type, codec: "HEVC",
  indexed_at: `2026-12-0${id}T10:00:00Z`, filename: `${title} (2026).mkv`,
  ftp_path: `/media/Movies/${title} (2026)/${title} (2026).mkv`, size_bytes: 9e9,
});
const media = [
  film(1, "Bronca Navidad", "/4aiY1vGGJXlB7j32KFiVwby6rSO.jpg", "2160P", "DV+HDR10", "WEB-DL"),
  film(2, "A la carrera", "/aBzKyfruwaUgU2qYYtMO7vC1Pv2.jpg", "4K", "DV", "WEB-DL"),
  film(3, "El precio de la red", "/xT7yxocpGjqzalCUTr9IFDf8Oyb.jpg", "2160P", "HDR10+", "BDREMUX"),
  film(4, "Andy", "/w65gErUe3sDhB3VUX2bV99pYdAV.jpg", "2160P", "HDR10", "WEB-DL"),
  film(5, "Allen", "/alhhrpj1PSAn5bfz4Os1k7Bweoj.jpg", "1080P", "DV+HDR10", "WEB-DL"),
  film(6, "En la zona gris", "/kQik7Yfcs3O8dCBpIUGSdXOMOnQ.jpg", "1080P", null, "BDRip"),
];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", telegram_mark_4k: true },
  "/api/indexing/status": { running: false },
  "/api/uploads": { items: [], paused: false, queue_mode: false },
};

// --browser <path> (or CHROME_PATH) uses an installed Chromium such as Brave.
const executablePath = args.browser ?? process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
if (!realPosters) {
  await page.route("**/image.tmdb.org/**", (route) => route.fulfill({ body: PNG, contentType: "image/png" }));
}
await page.route(/\/api\//, (route) => {
  const path = new URL(route.request().url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json({});
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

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
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), ...opts });
};
const card = (title) => page.locator(".media-card", { hasText: title });
// The violet bottom badge carries the long HDR label as its title.
const violetDv = (title) => card(title).locator('[title^="Dolby Vision"]');
const badge = (title) => card(title).getByRole("img", { name: /^(4K|8K)/ });
const openGrid = async () => {
  await page.goto(`http://localhost:${port}/peliculas`);
  await card("En la zona gris").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(realPosters ? 2500 : 400);
};

try {
  await openGrid();
  await shot("01-grid-4k-badge", { clip: { x: 0, y: 0, width: 1440, height: 620 } });

  await check("4K + Dolby Vision gets the gold «4K | DV» badge", async () => {
    assert.equal(await badge("Bronca Navidad").getAttribute("aria-label"), "4K · Dolby Vision · HDR10");
    assert.match(await badge("Bronca Navidad").innerText(), /4K\s*DV/);
  });
  await check("the «4K» spelling stored in the library counts too", async () => {
    assert.match(await badge("A la carrera").innerText(), /4K\s*DV/);
  });
  await check("HDR10+ joins the badge, plain HDR10 doesn't", async () => {
    assert.match(await badge("El precio de la red").innerText(), /4K\s*HDR10\+/);
    assert.equal((await badge("Andy").innerText()).trim(), "4K");
  });
  await check("with the badge, the bottom chip drops «· 4K» and the violet DV", async () => {
    const text = await card("Bronca Navidad").innerText();
    assert.match(text, /WEB-DL/);
    assert.doesNotMatch(text, /WEB-DL · 4K/);
    assert.equal(await violetDv("Bronca Navidad").count(), 0);
  });
  await check("1080p cards are unchanged (no badge, violet DV stays)", async () => {
    assert.equal(await badge("Allen").count(), 0);
    assert.equal(await badge("En la zona gris").count(), 0);
    assert.match(await card("Allen").innerText(), /WEB-DL · 1080p/);
    assert.equal(await violetDv("Allen").count(), 1);
  });

  // Ajustes › Apariencia switch.
  await page.goto(`http://localhost:${port}/ajustes`);
  const appearance = page.getByRole("button", { name: /Apariencia/ }).first();
  await appearance.waitFor({ timeout: 15_000 });
  await appearance.click();
  const toggle = page.getByRole("switch", { name: "Marcar pósters 4K" });
  await check("Ajustes › Apariencia has «Marcar pósters 4K», on by default", async () => {
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
  });
  await toggle.scrollIntoViewIfNeeded();
  await shot("02-ajustes-apariencia", {
    clip: await toggle.locator("xpath=ancestor::*[.//button[contains(., 'Sistema')]][1]").boundingBox()
      .then((b) => (b ? { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: b.width + 32, height: b.height + 32 } : undefined)),
  });
  await toggle.click();
  await check("turning it off is saved on this device", async () => {
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await page.evaluate(() => localStorage.getItem("boxteam_mark_4k_posters")), "0");
  });

  await openGrid();
  await check("off: no badge and the old «WEB-DL · 4K» + violet DV come back", async () => {
    assert.equal(await badge("Bronca Navidad").count(), 0);
    assert.match(await card("Bronca Navidad").innerText(), /WEB-DL · 4K/);
    assert.equal(await violetDv("Bronca Navidad").count(), 1);
  });
  await shot("03-grid-switch-off", { clip: { x: 0, y: 0, width: 1440, height: 620 } });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
