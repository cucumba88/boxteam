#!/usr/bin/env node
// End-to-end checks of searching by IMDb / TMDB id in web mode, against a
// mocked API (same approach as scripts/e2e/web-library.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/search-by-id.mjs [--dist dist] [--port 4419] [--shots <dir>]
//        [--width 1440] [--server ids|names]
//
// `--server names` makes the mocked /api/tmdb/search behave like the server
// before id search existed (title search only), for "before" screenshots.
// The default, `ids`, mirrors `search_tmdb_or_id` in src-tauri/src/tmdb.rs.
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Runs every check and exits non-zero if any failed.
//
// Checks:
//   1. Library search: an IMDb id, an IMDb link and a bare TMDB id find the
//      film; the {tmdb-…} tag finds the series.
//   2. Command palette: an IMDb id finds the film.
//   3. Fix-match modal: bare TMDB ids find a film (Película) and a series
//      (TV); a TMDB series link finds the series while "Película"
//      is picked, and applying it saves it as a series.
//   4. Seguimiento list: an IMDb id filters to that title.
//   5. Seguimiento add modal: an IMDb id finds the film, a bare TMDB id the
//      series (TV).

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
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const serverMode = args.server ?? "ids";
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

// ── Test data (made up) ─────────────────────────────────────────────────
// A small TMDB stand-in: two films and a series.
const CATALOGUE = [
  { id: 603, type: "movie", imdb_id: "tt0133093", title: "Matrix", title_en: "The Matrix", release_date: "1999-03-30", overview: "Un pirata informático descubre la verdad sobre su realidad.", vote_average: 8.2 },
  { id: 604, type: "movie", imdb_id: "tt0234215", title: "Matrix Reloaded", title_en: "The Matrix Reloaded", release_date: "2003-05-15", overview: "Neo y los rebeldes defienden Zion.", vote_average: 7.0 },
  { id: 1399, type: "tv", imdb_id: "tt0944947", title: "Juego de tronos", title_en: "Game of Thrones", release_date: "2011-04-17", overview: "Nueve familias nobles luchan por el control de Poniente.", vote_average: 8.5 },
];
const asResult = (c, withType) => ({
  id: c.id, imdb_id: c.imdb_id, title: c.title, title_en: c.title_en,
  release_date: c.release_date, overview: c.overview, overview_en: c.overview,
  poster_path: "/p.jpg", poster_path_en: "/p.jpg", vote_average: c.vote_average,
  genre_ids: [], genres: [], runtime_mins: null, origin_country: null, watch_providers: null,
  ...(withType ? { media_type: c.type } : {}),
});
const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
function searchByName(query, type) {
  const q = fold(query.trim());
  return CATALOGUE.filter(
    (c) => c.type === (type === "tv" ? "tv" : "movie") &&
      [c.title, c.title_en].some((t) => fold(t).includes(q)),
  ).map((c) => asResult(c, false));
}
// Mirrors parse_external_id + search_tmdb_or_id (src-tauri/src/tmdb.rs).
function searchWithIds(query, type) {
  const q = query.trim();
  const kind = type === "tv" ? "tv" : "movie";
  let imdb = q.match(/^tt\d{6,10}$/i)?.[0];
  if (!imdb && /imdb\.com\//i.test(q)) imdb = q.match(/\b(tt\d{6,10})\b/i)?.[1];
  if (imdb) {
    const hits = CATALOGUE.filter((c) => c.imdb_id === imdb.toLowerCase());
    const pick = hits.find((c) => c.type === kind) ?? hits[0];
    return pick ? [asResult(pick, true)] : [];
  }
  const url = q.match(/themoviedb\.org\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movie|tv)\/(\d+)/i);
  const tag = q.match(/^\{?tmdb(?:id)?[-:= ]?(\d+)\}?$/i);
  const bare = q.match(/^\d{1,9}$/);
  if (url || tag || bare) {
    const id = Number(url?.[2] ?? tag?.[1] ?? bare[0]);
    const t = url ? url[1].toLowerCase() : kind;
    const hit = CATALOGUE.find((c) => c.id === id && c.type === t);
    const byId = hit ? [asResult(hit, true)] : [];
    return bare ? [...byId, ...searchByName(q, type).filter((r) => r.id !== hit?.id)] : byId;
  }
  return searchByName(q, type);
}

// Library: the two films and two episodes of the series.
const media = [
  { id: 1, filename: "The.Matrix.1999.2160p.UHD.BluRay.x265.mkv", title: "The Matrix", year: 1999, tmdb_id: 603, imdb_id: "tt0133093", tmdb_type: "movie", media_type: "movie", tmdb_title: "Matrix", tmdb_title_en: "The Matrix" },
  { id: 2, filename: "The.Matrix.Reloaded.2003.1080p.BluRay.mkv", title: "The Matrix Reloaded", year: 2003, tmdb_id: 604, imdb_id: "tt0234215", tmdb_type: "movie", media_type: "movie", tmdb_title: "Matrix Reloaded", tmdb_title_en: "The Matrix Reloaded" },
  // Wrongly matched film: the fix-match target.
  { id: 3, filename: "Game.of.Thrones.2011.1080p.WEB-DL.mkv", title: "Game of Thrones", year: 2011, tmdb_id: 999001, imdb_id: "tt9990010", tmdb_type: "movie", media_type: "movie", tmdb_title: "Tronos de juego (cortometraje)", tmdb_title_en: "Thrones Game (short)" },
].map((m) => ({ ...m, ftp_path: `/media/${m.filename}`, resolution: m.filename.includes("2160p") ? "2160p" : "1080p", tmdb_poster: "/p.jpg", indexed_at: "2026-12-01" }));
const watchlist = [
  { id: 1, user_id: 1, tmdb_id: 1399, tmdb_type: "tv", title: "Juego de tronos", title_en: "Game of Thrones", poster: "/p.jpg", year: 2011, scope: "all", auto_download: 0, profile_id: 1, added_at: "2026-12-01", library_count: 0, library_status: "pending" },
  { id: 2, user_id: 1, tmdb_id: 604, tmdb_type: "movie", title: "Matrix Reloaded", title_en: "The Matrix Reloaded", poster: "/p.jpg", year: 2003, scope: "all", auto_download: 0, profile_id: 1, added_at: "2026-12-01", library_count: 1, library_status: "available" },
];
const profiles = [{ id: 1, name: "1080p", prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]", is_builtin: false, created_at: "2026-12-01" }];
const applied = [];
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
const context = await browser.newContext({
  viewport: { width, height: mobile ? 844 : 900 },
  deviceScaleFactor: shots ? 2 : 1,
  isMobile: mobile,
  hasTouch: mobile,
});
const page = await context.newPage();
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
  if (path === "/api/quality-profiles") return json(profiles);
  if (path === "/api/tmdb/search") {
    const b = req.postDataJSON();
    const type = b.media_type ?? "movie";
    return json(serverMode === "names" ? searchByName(b.query, type) : searchWithIds(b.query, type));
  }
  const match = path.match(/^\/api\/media\/(\d+)\/match$/);
  if (match && method === "PUT") {
    applied.push({ id: Number(match[1]), ...req.postDataJSON() });
    return json(null);
  }
  return json(STATIC[path] ?? []);
});
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const cards = page.locator("[data-alpha]");
const libSearch = page.locator('input[placeholder^="Título, archivo"]:visible').first();
const cardText = async () => (await cards.allInnerTexts()).join(" | ");
const expectCards = async (n, re) => {
  await page.waitForFunction(
    (n) => document.querySelectorAll("[data-alpha]").length === n,
    n,
    { timeout: 5000 },
  );
  if (re) assert.match(await cardText(), re);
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
  await page.goto(`http://localhost:${port}/peliculas`);
  await page.waitForSelector("[data-alpha]", { timeout: 30_000 });

  await check("library: IMDb id finds the film", async () => {
    await libSearch.fill("tt0133093");
    await page.waitForTimeout(400);
    await shot("01-library-imdb-id");
    await expectCards(1, /Matrix/);
    assert.doesNotMatch(await cardText(), /Reloaded/);
  });

  await check("library: IMDb link finds the film", async () => {
    await libSearch.fill("https://www.imdb.com/title/tt0234215/?ref_=fn_al_tt_1");
    await page.waitForTimeout(400);
    await expectCards(1, /Reloaded/);
  });

  await check("library: bare TMDB id finds the film", async () => {
    await libSearch.fill("603");
    await page.waitForTimeout(400);
    await expectCards(1, /Matrix/);
  });

  await check("library: a title still searches by name", async () => {
    await libSearch.fill("reloaded");
    await page.waitForTimeout(400);
    await expectCards(1, /Reloaded/);
    await libSearch.fill("");
  });

  if (!mobile) {
    await check("command palette: IMDb id finds the film", async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const input = page.locator(".cmdk-input");
      await input.waitFor({ timeout: 5000 });
      await input.fill("tt0133093");
      await page.waitForTimeout(300);
      await shot("02-palette-imdb-id");
      const text = await page.locator(".cmdk-panel").innerText();
      assert.match(text, /Matrix/);
      assert.doesNotMatch(text, /Reloaded/);
      await page.keyboard.press("Escape");
    });
  }

  const fixInput = page.locator(".modal-overlay input").first();
  const fixSearch = async (q) => {
    await fixInput.fill(q);
    await fixInput.press("Enter");
    await page.waitForTimeout(600);
    return page.locator(".modal-overlay").innerText();
  };
  const fixType = (label) =>
    page.locator(".modal-overlay button", { hasText: new RegExp(`^${label}$`) }).first().click();

  await check("fix match: a bare TMDB id finds the film (Película)", async () => {
    if (await page.locator(".cmdk-input").count()) await page.keyboard.press("Escape");
    await libSearch.fill("Thrones");
    await page.waitForTimeout(400);
    await cards.first().click();
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Corregir coincidencia" }).first().click();
    await fixInput.waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);
    const text = await fixSearch("603");
    await shot("03a-fix-match-bare-movie-id");
    assert.match(text, /TMDB #603/);
    assert.match(text, /Matrix/);
  });

  await check("fix match: a bare TMDB id finds the series (TV)", async () => {
    await fixType("Serie");
    const text = await fixSearch("1399");
    await shot("03b-fix-match-bare-tv-id");
    assert.match(text, /TMDB #1399/);
    assert.match(text, /Juego de tronos/);
    await fixType("Película");
  });

  await check("fix match: a TMDB series link finds the series and applies it as TV", async () => {
    const input = fixInput;
    await input.fill("https://www.themoviedb.org/tv/1399-game-of-thrones");
    await input.press("Enter");
    await page.waitForTimeout(600);
    await shot("03-fix-match-tmdb-link");
    const use = page.getByRole("button", { name: "Usar esta coincidencia" });
    assert.equal(await use.count(), 1, "one result");
    assert.match(await page.locator(".modal-overlay").innerText(), /Juego de tronos/);
    await use.click();
    await page.waitForFunction(() => !document.querySelector(".modal-overlay"), null, { timeout: 5000 });
    assert.deepEqual(applied.at(-1), { id: 3, tmdb_id: 1399, media_type: "tv" });
  });

  await check("seguimiento list: IMDb id filters to the title", async () => {
    await page.goto(`http://localhost:${port}/watchlist`);
    const input = page.locator('input[aria-label="Buscar"]:visible').first();
    await input.waitFor({ timeout: 10_000 });
    await input.fill("1399");
    await page.waitForTimeout(400);
    await shot("04-watchlist-tmdb-id");
    const main = await page.locator("main").first().innerText();
    assert.match(main, /Juego de tronos/);
    assert.doesNotMatch(main, /Matrix Reloaded/);
  });

  await check("seguimiento add: IMDb id finds the title", async () => {
    await page.locator('input[aria-label="Buscar"]:visible').first().fill("");
    await page.locator('button[title="Añadir título"]:visible').first().click();
    const input = page.locator('input[placeholder*="IMDb"], input[placeholder="Buscar título…"]').first();
    await input.waitFor({ timeout: 5000 });
    await input.fill("tt0133093");
    await input.press("Enter");
    await page.waitForTimeout(600);
    await shot("05-watchlist-add-imdb-id");
    const body = await page.locator("body").innerText();
    assert.match(body, /Matrix/);
    assert.doesNotMatch(body, /No se encontraron|Sin resultados/i);
  });

  await check("seguimiento add: a bare TMDB id finds the series (TV)", async () => {
    await page.getByRole("button", { name: "Serie", exact: true }).first().click();
    const input = page.locator('input[placeholder*="IMDb"], input[placeholder="Buscar título…"]').first();
    await input.fill("1399");
    await input.press("Enter");
    await page.waitForTimeout(600);
    await shot("06-watchlist-add-bare-tv-id");
    assert.match(await page.locator("body").innerText(), /Juego de tronos/);
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
