#!/usr/bin/env node
// End-to-end checks of what each person leaves out (genres, sections, what
// the library already has) and of settings following them to every device.
//
// Usage:
//   npm run build
//   node scripts/e2e/personal.mjs [--dist dist] [--port 4437] [--shots <dir>]
//
// Playwright is resolved from NODE_PATH or a local install; BOXTEAM_E2E_BROWSER
// can point to an installed Chromium-based browser. Exits non-zero on failure.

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
const port = Number(args.port ?? 4437);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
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
    resolution: i % 5 === 0 ? "2160p" : "1080p",
    release_type: "WEB-DL",
    tmdb_id: 1000 + i,
    tmdb_type: "movie",
    media_type: ["movie", "tv", "classic", "documentary"][k % 4],
    tmdb_genres: i <= 3 ? "[27]" : "[18]",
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
  "/api/peticiones/login": { telegram: false },
  "/api/peticiones/accounts": [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "e2e", role: "user" }],
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/discover": [35, 18, 27, 28, 12, 80, 53, 16].map((genre, i) => ({
    // The second one is in the library.
    id: i === 1 ? 1002 : i + 1,
    media_type: "movie",
    title: `Estreno ${i + 1}`,
    release_date: "2026-12-20",
    event_date: "2026-12-20",
    poster_path: `/poster${i + 1}.jpg`,
    genres: [genre],
    providers: i % 2 ? [337] : [],
    popularity: 1,
  })),
};

const executablePath = process.env.BOXTEAM_E2E_BROWSER;
const browser = await playwright.chromium.launch(executablePath ? { executablePath } : {});

// The account of the only user, shared by all their devices.
const account = {};
let online = true;
const pageErrors = [];
const open = async (options, stored = { "boxteam.welcome.v1": "1" }) => {
  const context = await browser.newContext({ colorScheme: "dark", ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route("**/image.tmdb.org/**", (route) => {
    const n = Number(route.request().url().match(/poster(\d+)/)?.[1] ?? 0);
    return route.fulfill({ body: posterSvg(n), contentType: "image/svg+xml" });
  });
  await page.route(/\/api\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/personal") {
      if (!online) return route.abort();
      if (route.request().method() === "PUT") {
        Object.assign(account, route.request().postDataJSON());
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ body: JSON.stringify(account), contentType: "application/json" });
    }
    const body = path === "/api/media" ? media : path === "/api/media/badges" ? {} : (STATIC[path] ?? []);
    return route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  });
  await page.addInitScript((values) => {
    localStorage.setItem("boxteam_web_token", "e2e");
    if (sessionStorage.getItem("started")) return;
    sessionStorage.setItem("started", "1");
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, stored);
  await page.goto(`http://localhost:${port}/`);
  await page.waitForSelector("[data-alpha] img", { timeout: 20_000 });
  return page;
};

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 12).join("\n     ")}`);
  }
};
const shot = async (page, name) => {
  await page.waitForTimeout(350);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const prefsOf = (raw) => JSON.parse(raw ?? "{}");
const until = async (what, test) => {
  for (let i = 0; i < 40; i += 1) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(what);
};

try {
  const desk = await open({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  const settings = (page) => page.locator(".shell-sidebar-footer").getByRole("button", { name: "Ajustes" }).click();
  const labels = (page) => page.locator(".shell-sidebar > .shell-sidebar-nav .shell-sidebar-item-label").allTextContents();
  const count = () => desk.locator(".shell-sidebar-nav .active .shell-sidebar-item-count").textContent();

  await check("excluded: gone from Biblioteca and its tabs, still found by searching", async () => {
    assert.equal(await count(), "24");
    await settings(desk);
    await desk.getByRole("button", { name: /^Preferencias/ }).last().click();
    const out = desk.locator(".pf-fields").filter({ hasText: "Lo que no te interesa" });
    await out.getByRole("group", { name: "Géneros" }).getByText("Terror").click();
    await out.getByRole("group", { name: "Secciones" }).getByText("Documentales").click();
    await out.scrollIntoViewIfNeeded();
    await shot(desk, "personal-settings");
    await desk.locator(".shell-sidebar-nav").getByRole("button", { name: "Biblioteca" }).click();
    // 24, minus 3 of horror, minus 6 documentaries.
    await until("count", async () => (await count()) === "15");
    assert.ok(!(await desk.locator(".section-tab").allTextContents()).some((tab) => tab.startsWith("Documentales")));
    assert.equal(await desk.locator("[data-alpha]").getByText("Película 1", { exact: true }).count(), 0);
    await shot(desk, "personal-library");
    await desk.getByPlaceholder(/Título, archivo/).fill("Película 1");
    await desk.locator("[data-alpha]").getByText("Película 1", { exact: true }).first().waitFor();
    await desk.getByPlaceholder(/Título, archivo/).fill("");
  });
  await check("a genre can't be liked and left out at once", async () => {
    await settings(desk);
    await desk.getByRole("button", { name: /^Preferencias/ }).last().click();
    const likes = desk.locator(".pf-fields").filter({ hasText: "Tus gustos" });
    await likes.getByRole("group", { name: "Géneros" }).getByText("Terror").click();
    const { tastes, excluded } = prefsOf(await desk.evaluate(() => localStorage.getItem("boxteam.prefs.v1")));
    assert.deepEqual([tastes.genres, excluded.genres], [[27], []]);
    await likes.getByRole("group", { name: "Géneros" }).getByText("Terror").click();
  });
  await check("Descubrir: hides what the library has, and says so when nothing is left", async () => {
    await desk.locator(".shell-sidebar-nav").getByRole("button", { name: "Descubrir" }).click();
    const row = desk.locator("section", { hasText: "Recién estrenado" });
    await row.getByText("Estreno 2", { exact: true }).waitFor();
    const before = await row.locator(".discover-row-scroller > *").count();
    await desk.getByRole("button", { name: "Ocultar lo que ya tengo" }).click();
    await until("row", async () => (await row.locator(".discover-row-scroller > *").count()) === before - 1);
    assert.equal(await row.getByText("Estreno 2", { exact: true }).count(), 0);
    await shot(desk, "personal-discover");
  });
  await check("the account has it all", () =>
    until("sent", () => {
      const sent = prefsOf(account["boxteam.prefs.v1"]);
      return sent.hideOwned === true && sent.excluded?.kinds[0] === "documentary" && account["boxteam.welcome.v1"] === "1";
    }));

  // A phone that never saw the app: no welcome, everything as they left it.
  const phone = await open({ ...playwright.devices["iPhone 13"] }, { "boxteam-theme": "light" });
  await check("a new device starts with their settings and without the welcome", async () => {
    await phone.waitForTimeout(600);
    assert.equal(await phone.locator(".welcome").count(), 0);
    assert.equal(await phone.evaluate(() => document.documentElement.dataset.theme), "dark");
    assert.equal(prefsOf(await phone.evaluate(() => localStorage.getItem("boxteam.prefs.v1"))).hideOwned, true);
    await phone.locator(".mobile-tabbar").getByRole("button", { name: "Descubrir" }).click();
    await phone.getByRole("button", { name: "Ocultar lo que ya tengo", pressed: true }).waitFor();
    await shot(phone, "personal-phone-discover");
  });
  await check("a change without connection goes up later, and wins", async () => {
    online = false;
    await phone.getByRole("button", { name: "Ocultar lo que ya tengo" }).click();
    await phone.waitForTimeout(900);
    assert.equal(prefsOf(account["boxteam.prefs.v1"]).hideOwned, true);
    online = true;
    await phone.reload();
    await until("sent later", () => prefsOf(account["boxteam.prefs.v1"]).hideOwned === false);
    await desk.reload();
    await until("taken", async () => prefsOf(await desk.evaluate(() => localStorage.getItem("boxteam.prefs.v1"))).hideOwned === false);
  });
  await check("only a new device waits for them, and not for long", async () => {
    const started = async (page) => {
      const from = Date.now();
      await page.reload();
      await page.waitForSelector("[data-alpha] img, .discover-row-scroller");
      return Date.now() - from;
    };
    // The account never answers.
    await phone.route(/\/api\/personal$/, () => {});
    assert.ok((await started(phone)) < 2300, "a known device waited");
    await phone.evaluate(() => localStorage.removeItem("boxteam.synced.v1"));
    assert.ok((await started(phone)) < 6000, "a new device never started");
  });
  await check("switched off, a device goes its own way", async () => {
    await settings(desk);
    await desk.getByRole("button", { name: /^Preferencias/ }).last().click();
    await desk.getByRole("switch", { name: "Mismos ajustes en todos mis dispositivos" }).click();
    await desk.getByRole("switch", { name: "Ocultar lo que ya tengo" }).click();
    await desk.waitForTimeout(900);
    assert.equal(prefsOf(account["boxteam.prefs.v1"]).hideOwned, false);
    await desk.getByRole("switch", { name: "Mismos ajustes en todos mis dispositivos" }).click();
    await until("back", async () => prefsOf(await desk.evaluate(() => localStorage.getItem("boxteam.prefs.v1"))).hideOwned === false);
    assert.ok((await labels(desk)).includes("Biblioteca"));
  });
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
