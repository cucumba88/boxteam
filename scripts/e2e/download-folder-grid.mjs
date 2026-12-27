#!/usr/bin/env node
// End-to-end check, in web mode against a mocked API, of two reports:
//   · changing the download folder moves the per-type destinations with it;
//   · the poster grid stays still when its content is about as tall as the
//     window (the scrollbar used to come and go, resizing the cards forever).
//
// Usage:
//   npm run build
//   node scripts/e2e/download-folder-grid.mjs [--dist dist] [--port 4431] [--shots <dir>] [--real-posters 1] [--browser <path>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH.
// Exits non-zero if any check failed.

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
const port = Number(args.port ?? 4431);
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
const posters = ["/4aiY1vGGJXlB7j32KFiVwby6rSO.jpg", "/aBzKyfruwaUgU2qYYtMO7vC1Pv2.jpg", "/xT7yxocpGjqzalCUTr9IFDf8Oyb.jpg", "/w65gErUe3sDhB3VUX2bV99pYdAV.jpg"];
const media = Array.from({ length: 8 }, (_, i) => ({
  id: i + 1, title: `Documental ${i + 1}`, year: 2026, tmdb_id: 990001 + i, tmdb_type: "movie", media_type: "documentary",
  tmdb_title: `Documental ${i + 1}`, tmdb_poster: posters[i % posters.length], resolution: "1080P", release_type: "WEB-DL",
  indexed_at: `2026-12-0${i + 1}T10:00:00Z`, filename: `Documental ${i + 1} (2026).mkv`,
  ftp_path: `/media/Docs/Documental ${i + 1} (2026).mkv`, size_bytes: 9e9,
}));
let settings = {
  ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}",
  download_folder: "/media/antigua", movie_destination: "/media/antigua/Movies",
  tv_destination: "/media/antigua/TV Shows", documentary_destination: "/media/antigua/Documentaries",
};
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/indexing/status": { running: false },
  "/api/uploads": { items: [], paused: false, queue_mode: false },
};

// Headless hides scrollbars by default; the app's are 6 px wide.
const executablePath = args.browser ?? process.env.CHROME_PATH;
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: shots ? 2 : 1 });
await page.routeWebSocket(/\/api\/ws/, () => {});
if (!args["real-posters"]) {
  await page.route("**/image.tmdb.org/**", (route) => route.fulfill({ body: PNG, contentType: "image/png" }));
}
await page.route(/\/api\//, (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/settings") {
    if (request.method() !== "GET") settings = request.postDataJSON().config ?? request.postDataJSON();
    return json(request.method() === "GET" ? settings : { ok: true });
  }
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json({});
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(8000);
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

/** Times the first card changed width over 12 frames. */
const widthChanges = () =>
  page.evaluate(async () => {
    const card = document.querySelector(".media-card");
    let last = card.getBoundingClientRect().width;
    let changes = 0;
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const width = document.querySelector(".media-card").getBoundingClientRect().width;
      if (Math.abs(width - last) > 0.01) changes++;
      last = width;
    }
    return changes;
  });

const openDownloads = async () => {
  await page.goto(`http://localhost:${port}/ajustes`);
  const nav = page.getByRole("button", { name: /Conexión/ }).first();
  await nav.waitFor({ timeout: 15_000 });
  await nav.click();
  await page.getByRole("button", { name: /Descargas.*dónde se guardan/s }).first().click();
};
const folderInput = () => page.getByPlaceholder("/Users/tuusuario/Peliculas");
const save = async () => {
  await page.getByRole("button", { name: /^Guardar/ }).last().click();
  await page.waitForTimeout(500);
};
const cardShot = async (name) => {
  if (!shots) return;
  const card = folderInput().locator("xpath=ancestor::section[1]");
  await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  const b = await card.boundingBox().catch(() => null);
  await page.screenshot({ path: join(shots, `${name}.png`), ...(b ? { clip: b } : {}) });
};

try {
  await page.goto(`http://localhost:${port}/documentales`);
  await page.locator(".media-card").first().waitFor({ timeout: 30_000 });
  await check("the cards don't move at any window height", async () => {
    const content = await page.evaluate(() => {
      let el = document.querySelector(".media-card");
      while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
      return { missing: el.scrollHeight - el.clientHeight, fits: el.scrollHeight <= el.clientHeight };
    });
    // Window height at which the content just fits, then around it.
    const start = 800 + content.missing;
    const moving = [];
    for (let height = start - 30; height <= start + 30; height += 2) {
      await page.setViewportSize({ width: 1280, height });
      await page.waitForTimeout(60);
      const changes = await widthChanges();
      if (changes > 1) moving.push(`${height}px (${changes}/12)`);
    }
    assert.deepEqual(moving, []);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  if (shots) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(shots, "01-documentales.png") });
  }

  await openDownloads();
  await folderInput().fill("/media/nueva");
  await cardShot("02-carpeta-cambiada");
  await save();
  await check("a new download folder moves the destinations saved by Settings", () => {
    assert.equal(settings.download_folder, "/media/nueva");
    assert.equal(settings.movie_destination, "/media/nueva/Movies");
    assert.equal(settings.tv_destination, "/media/nueva/TV Shows");
    assert.equal(settings.documentary_destination, "/media/nueva/Documentaries");
  });

  // What older versions left behind.
  settings = { ...settings, movie_destination: "/media/antigua/Movies", tv_destination: "/media/antigua/TV Shows", documentary_destination: "/media/antigua/Documentaries" };
  await openDownloads();
  const notice = page.getByTestId("stray-destinations");
  await check("destinations left in the old folder are pointed out", async () => {
    assert.match(await notice.innerText(), /Películas: \/media\/antigua\/Movies/);
  });
  await cardShot("03-aviso-carpeta-antigua");
  await notice.getByRole("button").click();
  await save();
  await check("one click brings them back", async () => {
    assert.equal(await notice.count(), 0);
    assert.equal(settings.documentary_destination, "/media/nueva/Documentaries");
  });
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message}`);
  if (shots) await page.screenshot({ path: join(shots, "error.png") });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
