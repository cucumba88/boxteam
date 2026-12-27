#!/usr/bin/env node
// End-to-end check of the "Versiones disponibles" list on a film's detail
// page in web mode, against a mocked API (same harness as web-library.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/detail-versions.mjs [--dist dist] [--port 4419] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed.
//
// One film exists in 1080p and 2160p. Opened from a deep link (the grid's
// non-grouped view, where both copies are separate cards) and from the
// grouped grid, pressing the other version's row must switch the page's
// quality and file details to that version, and back. A deep link opens the
// best version (2160p) first.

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
const port = Number(args.port ?? 4419);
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
  title: "Send Help", year: 2026, tmdb_id: 1198994, tmdb_type: "movie",
  media_type: "movie", tmdb_title: "Send Help", indexed_at: "2026-01-01",
};
const media = [
  { ...base, id: 1, resolution: "1080p", codec: "x264", ftp_path: "/media/Movies/Send.Help.2026.1080p.WEB-DL.mkv", filename: "Send.Help.2026.1080p.WEB-DL.mkv", size_bytes: 6e9 },
  { ...base, id: 2, resolution: "2160p", codec: "x265", hdr: "HDR10", ftp_path: "/media/Movies/UHD/Send.Help.2026.2160p.WEB-DL.mkv", filename: "Send.Help.2026.2160p.WEB-DL.mkv", size_bytes: 18e9 },
];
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

const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
// The file details' "Ruta" row is the only place the full path appears.
const openFile = async () => {
  for (const m of media) {
    if ((await page.getByText(m.ftp_path, { exact: true }).count()) > 0) return m;
  }
  return null;
};
const versionRow = (m) => page.locator("[data-version-row]", { hasText: m.filename });
const waitOpen = async (m) => {
  await page.getByText(m.ftp_path, { exact: true }).waitFor({ timeout: 5000 });
  assert.equal((await openFile())?.id, m.id, `detail shows ${m.resolution}`);
};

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
  await page.goto(`http://localhost:${port}/peliculas/${base.tmdb_id}`);
  await page.getByText(media[1].ftp_path, { exact: true }).waitFor({ timeout: 30_000 });
  await shot("01-deeplink-2160p");

  await check("deep link: pressing the 1080p row opens it", async () => {
    await page.getByTitle(media[0].filename).click();
    await page.waitForTimeout(500);
    await shot("02-after-pressing-1080p");
    await waitOpen(media[0]);
    assert.equal(await page.evaluate(() => location.pathname), `/peliculas/${base.tmdb_id}`);
  });

  await check("deep link: pressing the 2160p row goes back", async () => {
    await page.getByTitle(media[1].filename).click();
    await waitOpen(media[1]);
  });

  await check("going back to 1080p before the keyboard check", async () => {
    await page.getByTitle(media[0].filename).click();
    await waitOpen(media[0]);
  });

  await check("keyboard: Enter on a version row opens it", async () => {
    await versionRow(media[1]).focus();
    await page.keyboard.press("Enter");
    await waitOpen(media[1]);
  });

  await check("the download button does not switch version", async () => {
    await versionRow(media[0]).getByRole("button", { name: /Descargar/ }).click();
    await page.waitForTimeout(300);
    assert.equal((await openFile())?.id, media[1].id);
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
