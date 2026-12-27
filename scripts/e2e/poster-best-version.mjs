#!/usr/bin/env node
// End-to-end check that a film with several versions shows its BEST version
// on the grouped poster and opens it as "Actual" in the detail page, in web
// mode against a mocked API (same harness as detail-versions.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/poster-best-version.mjs [--dist dist] [--port 4421] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed.
//
// One (made-up) film has three versions: 2160p Dolby Vision uploaded first,
// then a 1080p WEB-DL Micro and, last, a 1080p HEVC 10-bit. Before the fix
// the poster showed the last upload ("WEB-DL · 1080p").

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
const port = Number(args.port ?? 4421);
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

// ── Mocked API ──────────────────────────────────────────────────────────
const base = {
  title: "Luna de Prueba", year: 2026, tmdb_id: 990001, tmdb_type: "movie",
  media_type: "movie", tmdb_title: "Luna de Prueba", tmdb_poster: "/poster.jpg",
};
const dir = "/media/Movies/Luna de Prueba (2026)";
const media = [
  { ...base, id: 1, resolution: "2160P", codec: "HEVC", video_encoder: "x265", bit_depth: 10, hdr: "DV+HDR10+", release_type: "WEB-DL", indexed_at: "2026-11-01T10:00:00Z", filename: "Luna de Prueba (2026.WEB-DL.2160P.HEVC.X265.10BIT.HDR10+.SPA.ENG.EAC3 5.1)[Dolby Vision].mkv", size_bytes: 21e9 },
  { ...base, id: 2, resolution: "1080P", codec: "H264", video_encoder: "x264", release_type: "WEB-DL Micro", indexed_at: "2026-11-15T10:00:00Z", filename: "Luna de Prueba (2026.WEB-DL MICRO.1080P.H264.X264.SPA.ENG.AC3 5.1).mkv", size_bytes: 3e9 },
  { ...base, id: 3, resolution: "1080P", codec: "HEVC", video_encoder: "x265", bit_depth: 10, release_type: "WEB-DL", indexed_at: "2026-12-03T10:00:00Z", filename: "Luna de Prueba (2026.WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1).mkv", size_bytes: 7e9 },
].map((m) => ({ ...m, ftp_path: `${dir}/${m.filename}` }));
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

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), ...opts });
};

try {
  await page.goto(`http://localhost:${port}/peliculas`);
  const card = page.locator(".media-card", { hasText: "Luna de Prueba" });
  await card.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(400);
  await shot("01-grid-poster");

  await check("the grid shows one card for the three versions", async () => {
    assert.equal(await page.locator(".media-card", { hasText: "Luna de Prueba" }).count(), 1);
  });

  await check("the poster badge shows 4K, not the last 1080p upload", async () => {
    const text = await card.innerText();
    assert.match(text, /4K/);
    assert.doesNotMatch(text, /1080p/i);
  });

  await check("opening it shows the 2160p Dolby Vision version as Actual", async () => {
    await card.click();
    await page.getByText(media[0].ftp_path, { exact: true }).waitFor();
    const rows = page.locator("[data-version-row]");
    assert.match(await rows.first().innerText(), /actual/i);
    assert.match(await rows.first().innerText(), /4K|2160/i);
  });

  await check("other versions are listed best first", async () => {
    const titles = await page.locator("[data-version-row]").evaluateAll((els) =>
      els.map((e) => e.textContent ?? ""),
    );
    const hevcRow = titles.findIndex((t) => /10BIT|10 bits|x265/i.test(t) && !/2160|4K/.test(t));
    const microRow = titles.findIndex((t) => /Micro/i.test(t));
    assert.ok(hevcRow > 0 && microRow > hevcRow, `order: ${titles.map((t) => t.slice(0, 40)).join(" | ")}`);
  });
  await shot("02-detail-versions", { fullPage: true });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
