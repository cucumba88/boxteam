#!/usr/bin/env node
// End-to-end check of "download again" in web mode against a mocked API
// (same harness as poster-best-version.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/redownload.mjs [--dist dist] [--port 4423] [--width 1440] [--shots <dir>] [--before]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed. `--before` only takes
// screenshots (for a build without the feature).
//
// A (made-up) series has six episodes: E01–E04 are in the download folder
// with the FTP size, E05 is there with the wrong size (cut short), E06 is
// not downloaded. Before the fix every downloaded episode showed a disabled
// green check and could never be downloaded again.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");

const argv = process.argv.slice(2);
const args = Object.fromEntries(
  argv.reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4423);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const before = args.before === true;
const dist = resolve(args.dist ?? "dist");
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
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
const show = "Serie de Prueba";
const dir = `/media/Series/${show} (2024)/Temporada 1`;
const media = Array.from({ length: 6 }, (_, i) => {
  const filename = `${show} (2024) S01E0${i + 1} (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1).mkv`;
  return {
    id: 501 + i, ftp_path: `${dir}/${filename}`, filename,
    title: show, year: 2024, season: 1, episode: i + 1,
    resolution: "1080P", codec: "HEVC", video_encoder: "x265", bit_depth: 10, audio_codec: "EAC3 5.1",
    languages: "SPA,ENG", release_type: "WEB-DL", size_bytes: 2_100_000_000 + i * 10_000_000,
    tmdb_id: 970001, tmdb_type: "tv", media_type: "tv", tmdb_title: show, tmdb_poster: "/poster.jpg",
    tmdb_rating: 7.6, tmdb_release_date: "2024-03-01", indexed_at: "2026-12-01 10:00:00",
  };
});
const COMPLETE = new Set([501, 502, 503, 504]);
const BROKEN = new Set([505]);
const badgeFor = (id) => ({
  id,
  downloaded: COMPLETE.has(id),
  size_mismatch: BROKEN.has(id),
  in_emby: false,
  plex_in_library: false,
  emby_in_library: false,
});
const now = Date.now();
const movieFile = "Película de Prueba (2025) (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1).mkv";
const downloads = [
  { id: 7, ftp_path: `/media/Movies/${movieFile}`, filename: movieFile, local_path: `/descargas/Peliculas/${movieFile}`, media_title: "Película de Prueba", status: "done", bytes_total: 6.2e9, bytes_done: 6.2e9, added_at_ms: now - 7_200_000, started_at_ms: now - 7_000_000, completed_at_ms: now - 6_400_000 },
  { id: 8, ftp_path: media[2].ftp_path, filename: media[2].filename, local_path: `/descargas/Series/${show}/Temporada 1/${media[2].filename}`, media_title: `${show} S01E03`, status: "error", error: "El archivo ya no está en la carpeta de descargas.", bytes_total: 2.12e9, bytes_done: 2.12e9, added_at_ms: now - 9_000_000, started_at_ms: now - 8_900_000, completed_at_ms: now - 8_500_000 },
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
const page = await browser.newPage({
  viewport: { width, height: mobile ? 844 : 900 },
  deviceScaleFactor: 2,
  isMobile: mobile,
  hasTouch: mobile,
});
const pageErrors = [];
const posts = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (route) => route.fulfill({ body: PNG, contentType: "image/png" }));
await page.route(/\/api\//, (route) => {
  const req = route.request();
  const path = new URL(req.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") {
    const items = req.postDataJSON()?.items ?? [];
    return json(items.map((q) => badgeFor(q.id)));
  }
  if (path === "/api/downloads" && req.method() === "POST") {
    posts.push({ path, body: req.postDataJSON() });
    return json(99);
  }
  if (/^\/api\/downloads\/\d+\/retry$/.test(path)) {
    posts.push({ path, body: null });
    return json({ ok: true });
  }
  if (path === "/api/downloads") return json(downloads);
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

let failed = false;
const check = async (name, fn) => {
  if (before) return;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
  }
};
const suffix = mobile ? "-mobile" : "";
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`), ...opts });
};
/** The download button of one episode row. */
const episodeButton = (n) =>
  page
    .locator("div", { has: page.getByText(`S01E0${n} (WEB-DL`, { exact: false }) })
    .filter({ has: page.locator("button") })
    .last()
    .locator("button")
    .last();

try {
  await page.goto(`http://localhost:${port}/series/970001`);
  await page.getByText(`${show} (2024) S01E06`, { exact: false }).first().waitFor({ timeout: 30_000 });
  // Badges are checked one by one; wait for the broken one to paint.
  await page.waitForTimeout(1200);
  await page.getByText("Temporada 01").first().evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot("01-episodes");
  if (before) throw new Error("before-only run");

  await check("a downloaded episode can be downloaded again", async () => {
    const btn = episodeButton(1);
    assert.equal(await btn.isDisabled(), false);
    assert.match((await btn.getAttribute("aria-label")) ?? "", /volver a descargar/i);
  });

  await check("an episode with the wrong size on disk is flagged as incomplete", async () => {
    await page.getByText("Archivo local incompleto").first().waitFor();
    assert.match((await episodeButton(5).getAttribute("aria-label")) ?? "", /incompleto/i);
  });

  await check("download again asks first and sends replace_existing", async () => {
    await episodeButton(1).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText("¿Volver a descargar?").waitFor();
    assert.match(await dialog.innerText(), /S01E01/);
    await shot("02-confirm");
    assert.equal(posts.length, 0, "nothing sent before confirming");
    await dialog.getByRole("button", { name: "Volver a descargar" }).click();
    await page.waitForTimeout(300);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.ftp_path, media[0].ftp_path);
    assert.equal(posts[0].body.replace_existing, true);
  });

  await check("an incomplete episode downloads straight away, without replace", async () => {
    await episodeButton(5).click();
    await page.waitForTimeout(300);
    const last = posts.at(-1);
    assert.equal(last.body.ftp_path, media[4].ftp_path);
    assert.equal(last.body.replace_existing, false);
    assert.equal(await page.getByRole("alertdialog").count(), 0);
  });

  await check("finished downloads offer download again in Descargas", async () => {
    await page.goto(`http://localhost:${port}/descargas`);
    await page.getByText("Película de Prueba", { exact: true }).first().waitFor({ timeout: 15_000 });
    await page.getByText("El archivo ya no está en la carpeta de descargas.").waitFor();
    await shot("03-downloads", { fullPage: true });
    await page.getByRole("button", { name: "Volver a descargar" }).first().click();
    await page.waitForTimeout(300);
    assert.equal(posts.at(-1).path, "/api/downloads/7/retry");
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} catch (e) {
  if (!before) {
    failed = true;
    console.log(`FAIL ${e.message.split("\n")[0]}`);
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
