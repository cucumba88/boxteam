#!/usr/bin/env node
// End-to-end checks of the library UI in web mode, against a mocked API
// (same approach as scripts/perf/library-bench.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/web-library.mjs [--dist dist] [--port 4418] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Runs every check and exits non-zero if any failed.
//
// Checks, on a film's detail page:
//   1. With no quality profile, "Añadir a seguimiento" opens the add modal
//      on its "Nuevo perfil" step for that title; creating the profile adds it.
//   2. Pressing "En seguimiento" again removes the title and leaves the page
//      (and the sidebar) where they were.
//   3. With a profile, the button adds in one press; the sidebar's
//      Seguimiento entry then opens the Seguimiento list.
//   4. The ES/EN switch survives a reload.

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
const port = Number(args.port ?? 4418);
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

// ── Mocked, stateful API ────────────────────────────────────────────────
const media = [1, 2].map((i) => ({
  id: i,
  ftp_path: `/media/Film${i}.mkv`,
  filename: `Film.${i}.2020.1080p.mkv`,
  title: `Film ${i}`,
  year: 2020,
  resolution: "1080p",
  tmdb_id: 1000 + i,
  tmdb_type: "movie",
  media_type: "movie",
  tmdb_title: `Film ${i}`,
  indexed_at: "2026-01-01",
}));
let watchlist = [];
let profiles = [];
let nextWatchId = 1;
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
  const req = route.request();
  const path = new URL(req.url()).pathname;
  const method = req.method();
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json({});
  if (path === "/api/watchlist" && method === "GET") return json(watchlist);
  if (path === "/api/watchlist" && method === "POST") {
    const b = req.postDataJSON();
    const id = nextWatchId++;
    watchlist.push({
      id, user_id: 1, tmdb_id: b.tmdb_id, tmdb_type: b.tmdb_type, title: b.title,
      year: b.year, scope: b.scope ?? "all", auto_download: b.auto_download ? 1 : 0,
      profile_id: b.profile_id ?? 0, added_at: "2026-12-01", library_count: 1,
      library_status: "available",
    });
    return json(id);
  }
  const del = path.match(/^\/api\/watchlist\/(\d+)$/);
  if (del && method === "DELETE") {
    watchlist = watchlist.filter((w) => w.id !== Number(del[1]));
    return json(null);
  }
  if (path === "/api/quality-profiles" && method === "GET") return json(profiles);
  if (path === "/api/quality-profiles" && method === "POST") {
    const b = req.postDataJSON();
    const profile = { id: profiles.length + 1, name: b.name, prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]", is_builtin: false, created_at: "2026-12-01" };
    profiles.push(profile);
    return json(profile);
  }
  return json(STATIC[path] ?? []);
});
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const pathname = () => page.evaluate(() => location.pathname);
const sidebarWatchlist = page.locator("aside, nav").getByRole("button", { name: /^Seguimiento/ }).first();
const sidebarIsActive = () =>
  sidebarWatchlist.evaluate((el) => el.classList.contains("active"));
// The detail page's labelled toggle (aria-pressed = following).
const followButton = page.locator("button.ui-btn[aria-pressed]").first();
const waitFollowing = (on) =>
  page.locator(`button.ui-btn[aria-pressed="${on}"]`).first().waitFor({ timeout: 5000 });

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
  await page.goto(`http://localhost:${port}/peliculas`);
  await page.waitForSelector("[data-alpha]", { timeout: 30_000 });
  await page.locator("[data-alpha]").first().click();
  await page.waitForURL(/\/peliculas\/1001$/);
  await shot("01-detail");

  await check("no profile → add invites to create one", async () => {
    await followButton.click();
    const name = page.getByPlaceholder("Mi perfil personalizado");
    await name.waitFor({ timeout: 5000 });
    await shot("02-create-profile");
    await name.fill("1080p");
    await page.getByRole("button", { name: /crear perfil y añadir/i }).click();
    await waitFollowing(true);
    assert.equal(await followButton.getAttribute("title"), "Quitar del seguimiento");
    assert.equal(profiles.length, 1, "profile created");
    assert.equal(watchlist.length, 1, "title added");
    assert.equal(watchlist[0].profile_id, profiles[0].id, "title uses the new profile");
    await shot("03-following");
  });

  await check("pressing again removes it and stays on the page", async () => {
    await followButton.click();
    await page.getByRole("alertdialog").getByRole("button").last().click();
    await waitFollowing(false);
    assert.equal(watchlist.length, 0, "title removed");
    assert.equal(await pathname(), "/peliculas/1001", "still on the detail page");
    assert.equal(await sidebarIsActive(), false, "Seguimiento not marked in the sidebar");
    await shot("04-removed");
  });

  await check("with a profile, one press adds it", async () => {
    await followButton.click();
    await waitFollowing(true);
    assert.equal(watchlist.length, 1);
  });

  await check("sidebar Seguimiento opens the list", async () => {
    await sidebarWatchlist.click();
    await page.waitForURL(/\/watchlist$/);
    await page.getByRole("heading", { name: /Seguimiento/ }).first().waitFor({ timeout: 5000 });
    assert.equal(await followButton.count(), 0, "detail page closed");
    await shot("05-watchlist");
  });

  await check("ES/EN choice survives a reload", async () => {
    await page.getByRole("button", { name: "Ajustes", exact: true }).click();
    await page.getByRole("button", { name: /^Apariencia/ }).last().click();
    await page.getByRole("button", { name: "English", exact: true }).click();
    await page.getByRole("button", { name: /^Library/ }).first().click();
    await page.getByRole("button", { name: /^Movies/ }).first().waitFor({ timeout: 5000 });
    await page.reload();
    await page.getByRole("button", { name: /^Movies/ }).first().waitFor({ timeout: 10_000 });
    await shot("06-english-after-reload");
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
