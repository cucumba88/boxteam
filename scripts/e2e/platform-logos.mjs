#!/usr/bin/env node
// End-to-end check of the platform logos in web mode, against a mocked API
// (same harness as detail-versions.mjs): the «Disponible en» chips on a
// film's detail page and the library's platform filter chips show TMDB's
// bundled logos (src/assets/providers/<id>.png), and providers TMDB has no
// logo for keep the app's own icon.
//
// Usage:
//   npm run build
//   node scripts/e2e/platform-logos.mjs [--dist dist] [--port 4433] [--shots <dir>]
//
// Playwright is resolved from NODE_PATH or a local install;
// BOXTEAM_E2E_BROWSER=<path> runs it with another Chromium. Exits non-zero
// if any check failed.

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
const port = Number(args.port ?? 4433);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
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

// ── Mocked API (made-up titles) ─────────────────────────────────────────
// 37 (Showtime) has no TMDB logo: it must keep the simple-icons glyph.
const WITH_LOGO = [119, 149, 1899];
const NO_LOGO = 37;
const film = (id, title, providers, countries = null) => ({
  id, title, year: 2025, tmdb_id: 900000 + id, tmdb_type: "movie", media_type: "movie",
  tmdb_title: title, indexed_at: "2026-01-01", resolution: "2160p", codec: "x265",
  ftp_path: `/media/Movies/${title}.2025.2160p.mkv`, filename: `${title}.2025.2160p.mkv`, size_bytes: 12e9,
  tmdb_genres: [28, 878, 12], tmdb_watch_providers: providers, tmdb_watch_countries: countries,
});
const media = [
  film(1, "El Faro del Sur", [...WITH_LOGO, NO_LOGO]),
  film(2, "La Marea Roja", [8, 337]),
  film(3, "Los Ecos", [350, 63]),
  film(4, "Cabo Frío", [15], { 15: { countries: ["US"], total: 1 } }),
];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { items: [], paused: false, queue_mode: false },
};

const launch = process.env.BOXTEAM_E2E_BROWSER ? { executablePath: process.env.BOXTEAM_E2E_BROWSER } : {};
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (route) => route.fulfill({ body: PNG, contentType: "image/png" }));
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
const chip = (name) => page.locator(`span[title^="${name} ("]`).first();

try {
  await page.goto(`http://localhost:${port}/peliculas/${media[0].tmdb_id}`);
  const row = page.locator("span", { hasText: /^Disponible en$/i }).first().locator("..");
  await row.waitFor({ timeout: 30_000 });
  if (shots) {
    await page.screenshot({ path: join(shots, "01-detail.png") });
    await row.screenshot({ path: join(shots, "02-detail-available-on.png") });
  }

  await check("detail: platforms with a TMDB logo show it as an image", async () => {
    for (const name of ["Amazon Prime", "Movistar Plus+", "Max"]) {
      const img = chip(name).locator("img");
      assert.equal(await img.count(), 1, `${name} has a logo image`);
      assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), `${name} logo loaded`);
    }
  });

  await check("detail: a platform without a TMDB logo keeps its icon", async () => {
    assert.equal(await chip("Showtime").locator("img").count(), 0);
    assert.equal(await chip("Showtime").locator("svg").count(), 1);
  });

  await check("detail: each platform says its country", async () => {
    // Looked up when only Spain counted.
    assert.equal((await chip("Max").innerText()).trim(), "Max · España");
    await page.goto(`http://localhost:${port}/peliculas/${media[3].tmdb_id}`);
    await chip("Hulu").waitFor();
    assert.match(await chip("Hulu").innerText(), /Hulu · Estados Unidos$/);
    if (shots) await page.screenshot({ path: join(shots, "04-detail-other-country.png") });
    await page.goto(`http://localhost:${port}/peliculas/${media[0].tmdb_id}`);
    await chip("Max").waitFor();
  });

  await check("logos come from the app bundle, not the network", async () => {
    const srcs = await page.locator("img[aria-hidden=true]").evaluateAll((els) => els.map((e) => e.getAttribute("src")));
    assert.ok(srcs.length >= 3);
    for (const s of srcs.filter((s) => s?.includes("/assets/"))) assert.ok(!s.includes("tmdb.org"), s);
  });

  await page.goto(`http://localhost:${port}/`);
  await page.getByText("El Faro del Sur").first().waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: /Filtros/ }).click();
  await page.waitForTimeout(500);
  if (shots) await page.screenshot({ path: join(shots, "03-library-filters.png") });

  await check("library filters: platform chips show the TMDB logos", async () => {
    const imgs = await page.locator("img[aria-hidden=true]").count();
    assert.ok(imgs >= 3, `found ${imgs} logo images`);
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
