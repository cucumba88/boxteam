#!/usr/bin/env node
// End-to-end checks of «Inicio» in web mode,
// on a desktop and a phone-sized screen, against a mocked API.
//
// Usage:
//   npm run build
//   node scripts/e2e/home.mjs [--dist dist] [--port 4434] [--shots <dir>]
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
const port = Number(args.port ?? 4434);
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
const NOW = new Date();
const daysAgo = (n, hour = 9) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, hour);
const film = (i, days, extra = {}) => ({
  id: i, ftp_path: `/media/${i}.mkv`, filename: `Film.${i}.mkv`, title: `Film ${i}`, year: 2000 + i, resolution: "1080p", release_type: "WEB-DL",
  tmdb_id: 1000 + i, tmdb_type: "movie", media_type: "movie", tmdb_title: `Película ${i}`, tmdb_poster: `/poster${i}.jpg`, tmdb_rating: 7,
  indexed_at: daysAgo(days, 0).toISOString(), ...extra,
});
const show = (i, tmdb, days, season, episode) => film(i, days, { tmdb_id: tmdb, tmdb_type: "tv", media_type: "tv", tmdb_title: `Serie ${tmdb}`, tmdb_poster: `/poster${tmdb}.jpg`, season, episode });
// Three films and a series since yesterday; two of the four, followed.
const media = [film(1, 0), film(2, 1), film(3, 1), show(4, 70, 1, 2, 4), show(5, 70, 0, 2, 5), show(6, 71, 6, 1, 3), ...Array.from({ length: 20 }, (_, k) => film(10 + k, 40 + k))];
const follow = (id, tmdb_id, tmdb_type) => ({ id, user_id: 1, tmdb_id, tmdb_type, title: `T${tmdb_id}`, scope: "all", auto_download: 0, profile_id: 1, added_at: "2026-01-01", library_count: 1, library_status: "available" });
const seconds = (date) => Math.floor(date.getTime() / 1000);
const request = (id, extra) => ({ account_id: 1, id, media_type: "movie", tmdb_id: 2000 + id, season: null, title: `Pedida ${id}`, year: 2026, poster_path: `/poster${id}.jpg`, status: "pending", reject_reason: null, created_by: "e2e", created_at: id, updated_at: id, votes: id, voted_by_me: true, ...extra });
const download = (id, extra) => ({ id, account_id: 1, ftp_path: `/media/${id}.mkv`, filename: `Film.${id}.mkv`, local_path: "/x", media_title: `Película ${id}`, status: "downloading", bytes_total: 1000, bytes_done: 620, ...extra });
const discover = (from) => Array.from({ length: 6 }, (_, i) => ({ id: from + i, media_type: "movie", title: `Estreno ${from + i}`, release_date: "2026-12-20", poster_path: `/poster${from + i}.jpg`, genres: [18] }));
const card = { id: 5, name: "Noche de cine", until: null, closed: false, created_by: "ana", created_at: 1, titles: 2, votes: 3, posters: ["/poster1.jpg", "/poster2.jpg"], people: ["ana"] };
const posterSvg = (n) => {
  const hue = (n * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},60%,55%)"/><stop offset="1" stop-color="hsl(${hue},60%,25%)"/></linearGradient></defs><rect width="185" height="278" fill="url(#g)"/><text x="92" y="150" font-family="sans-serif" font-size="40" font-weight="700" fill="white" text-anchor="middle">${n}</text></svg>`;
};
let downloads = [download(1), download(2, { status: "queued", bytes_done: 0 }), download(3, { status: "done", bytes_done: 1000 })];
let accounts = [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "e2e", role: "user" }];
let library = media;
const ANSWERS = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/peticiones/login": { telegram: false },
  "/api/peticiones/accounts": () => accounts,
  "/api/peticiones": [request(1, { status: "uploaded", uploaded_at: seconds(daysAgo(0, 0)) }), request(2), request(3, { voted_by_me: false })],
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/media": () => library,
  "/api/media/badges": {},
  "/api/downloads": () => downloads,
  "/api/watchlist": [follow(1, 70, "tv"), follow(2, 71, "tv"), follow(3, 1002, "movie")],
  "/api/discover": discover(40),
  "/api/discover/recommendations": [{ seed: { key: "movie:1001", title: "Película 1", downloaded: true }, genres: [18], items: discover(60) }],
  "/api/lists": { lists: [card], telegram: false },
  "/api/lists/5": { ...card, can_manage: false, shared: false, items: [1, 2].map((i) => ({ id: i, media_type: "movie", tmdb_id: 3000 + i, title: `De la lista ${i}`, year: 2020, poster_path: `/poster${i}.jpg`, genres: [], added_by: "ana", votes: 1, voted_by_me: false, voters: [], can_remove: false })) },
};

const executablePath = process.env.BOXTEAM_E2E_BROWSER;
const browser = await playwright.chromium.launch(executablePath ? { executablePath } : {});

const pageErrors = [];
const open = async (options, path = "/", prefs = {}) => {
  const context = await browser.newContext({ colorScheme: "dark", deviceScaleFactor: 2, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route("**/image.tmdb.org/**", (route) => route.fulfill({ body: posterSvg(Number(route.request().url().match(/poster(\d+)/)?.[1] ?? 0)), contentType: "image/svg+xml" }));
  await page.route(/\/api\//, (route) => {
    const answer = ANSWERS[new URL(route.request().url()).pathname] ?? [];
    return route.fulfill({ body: JSON.stringify(typeof answer === "function" ? answer() : answer), contentType: "application/json" });
  });
  await page.addInitScript((start) => {
    localStorage.setItem("boxteam_web_token", "e2e");
    if (localStorage.getItem("boxteam.welcome.v1")) return;
    localStorage.setItem("boxteam.welcome.v1", "1");
    localStorage.setItem("boxteam.prefs.v1", JSON.stringify(start));
  }, prefs);
  await page.goto(`http://localhost:${port}${path}`);
  return page;
};
const WIDE = { viewport: { width: 1360, height: 900 } };
const PHONE = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };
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
const box = (page, id) => page.locator(`[data-home="${id}"]`);
const order = (page) => page.locator("[data-home]").evaluateAll((all) => all.filter((el) => el.offsetHeight > 0).map((el) => el.dataset.home));

try {
  const desk = await open(WIDE);
  await check("nobody loses their first page: Biblioteca still opens, and Inicio is in the menu", async () => {
    await desk.waitForSelector("[data-alpha] img");
    await desk.locator(".shell-sidebar-nav").getByRole("button", { name: "Inicio" }).click();
    await desk.locator(".home").waitFor();
    assert.equal(new URL(desk.url()).pathname, "/inicio");
  });
  await check("summary: since yesterday, downloads and requests", async () => {
    await box(desk, "requests").getByText("Ya está en el FTP").waitFor();
    await box(desk, "since").getByText("petición lista").waitFor();
    const facts = await box(desk, "since").locator(".home-fact").allInnerTexts();
    assert.deepEqual(facts.map((x) => x.replace(/\s+/g, " ").trim()), ["4 títulos nuevos", "2 de lo que sigues", "1 petición lista"]);
    const down = await box(desk, "downloads").innerText();
    assert.ok(down.includes("62 %") && down.includes("En cola") && !down.includes("0 %") && !down.includes("Película 3"), down);
    const asked = await box(desk, "requests").innerText();
    assert.ok(asked.includes("Esperando · 2 votos") && !asked.includes("Pedida 3"), asked);
  });
  await check("rows: the newest episode of what they follow, what just arrived, for you", async () => {
    await box(desk, "foryou").locator("[data-discover-card]").first().waitFor();
    assert.deepEqual(await order(desk), ["since", "downloads", "requests", "followed", "recent", "foryou"]);
    const followed = await box(desk, "followed").locator(".home-poster").allInnerTexts();
    assert.equal(followed.length, 3);
    assert.ok(followed[0].includes("T02E05") && followed[0].includes("Hoy"), followed[0]);
    assert.ok(followed[1].includes("Ayer") && followed[2].includes("Hace 6 días"), followed.join("|"));
    assert.equal(await box(desk, "recent").locator(".home-poster").count(), 20);
    await desk.waitForTimeout(600);
    await shot(desk, "desktop");
  });
  await check("a poster opens its page, and back returns to Inicio", async () => {
    await box(desk, "recent").locator(".home-poster").first().focus();
    await desk.keyboard.press("Enter");
    await desk.waitForURL(/\/(peliculas|series)\/\d+/);
    await desk.goBack();
    await box(desk, "recent").waitFor();
  });
  await check("a request opens that request; the links, their sections", async () => {
    await box(desk, "requests").getByText("Pedida 2").click();
    await desk.waitForURL(/\/peticiones/);
    await desk.goBack();
    await box(desk, "followed").getByRole("button", { name: "Seguimiento" }).click();
    await desk.waitForURL(/\/watchlist/);
    await desk.goBack();
    await box(desk, "foryou").locator("[data-discover-card]").first().click();
    await desk.getByRole("dialog").waitFor();
    await desk.keyboard.press("Escape");
    await desk.getByRole("dialog").waitFor({ state: "detached" });
  });
  await check("Personalizar: take out, sort, add a list, and it is remembered", async () => {
    await desk.getByRole("button", { name: "Personalizar" }).click();
    await desk.getByRole("switch", { name: "Mostrar Tus peticiones en Inicio" }).click();
    for (const name of ["Listas del grupo", "Una lista a tu elección", "Recién estrenado"]) await desk.getByRole("switch", { name: `Mostrar ${name} en Inicio` }).click();
    await desk.getByRole("button", { name: "Subir Recién añadido" }).click();
    await desk.getByLabel("Qué lista").selectOption({ label: "Noche de cine" });
    await shot(desk, "desktop-edit");
    await desk.getByRole("button", { name: "Listo" }).click();
    const wanted = ["since", "downloads", "recent", "followed", "foryou", "released", "lists", "list"];
    await box(desk, "list").getByText("De la lista 1").waitFor();
    // It loads when it is about to be seen.
    await box(desk, "released").scrollIntoViewIfNeeded();
    await box(desk, "released").getByText("Estreno 40").waitFor();
    assert.deepEqual(await order(desk), wanted);
    await desk.locator(".home").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot(desk, "desktop-lists");
    await desk.reload();
    await box(desk, "list").getByText("De la lista 1").waitFor();
    assert.deepEqual(await order(desk), wanted);
    await box(desk, "lists").getByText("Noche de cine").click();
    await desk.waitForURL(/\/listas/);
    await desk.getByText("De la lista 2").first().waitFor();
  });
  await check("back leaves Personalizar, not the page", async () => {
    await desk.goto(`http://localhost:${port}/inicio`);
    await desk.getByRole("button", { name: "Personalizar" }).click();
    await desk.locator(".home-editor").waitFor();
    // The step to undo is added a moment later.
    await desk.waitForFunction(() => history.state?.overlay === 1);
    await desk.goBack();
    await desk.locator(".home-editor").waitFor({ state: "detached" });
    await box(desk, "recent").waitFor();
  });
  await check("with everything off it says so", async () => {
    const page = await open(WIDE, "/", { defaultTab: "home", home: { blocks: ["since", "downloads", "requests", "followed", "recent", "foryou", "released", "lists", "list"].map((id) => ({ id, on: false })) } });
    await page.getByText("Inicio está vacío").waitFor();
    await page.close();
  });

  const phone = await open(PHONE, "/", { defaultTab: "home" });
  await check("phone: opens in Inicio, one card per line, nothing sticks out", async () => {
    await box(phone, "requests").getByText("Ya está en el FTP").waitFor();
    await box(phone, "foryou").locator("[data-discover-card]").first().waitFor();
    assert.ok(await phone.evaluate(() => document.querySelector(".home").scrollWidth <= innerWidth));
    const lefts = await phone.locator(".home-cards > section").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().left));
    assert.equal(new Set(lefts).size, 1);
    const small = await phone.locator(".home button").evaluateAll((all) => all.filter((el) => el.offsetHeight < 44 && el.offsetHeight > 0 && !el.closest("[data-discover-card]") && !el.closest('[data-home="foryou"]')).map((el) => el.innerText));
    assert.deepEqual(small, []);
    assert.deepEqual(await phone.locator(".mobile-tabbar-item > span").allInnerTexts().then((all) => all.filter((x) => /[a-z]/i.test(x))), ["Inicio", "Biblioteca", "Descubrir", "Descargas", "Más"]);
    assert.deepEqual(await phone.locator('.mobile-tabbar-item[aria-current="page"]').allInnerTexts(), ["Inicio"]);
    await phone.waitForTimeout(500);
    await shot(phone, "phone");
    await phone.locator(".home").evaluate((el) => el.scrollTo(0, 560));
    await shot(phone, "phone-rows");
  });
  await check("phone: Personalizar", async () => {
    await phone.locator(".home").evaluate((el) => el.scrollTo(0, 0));
    await phone.getByRole("button", { name: "Personalizar" }).click();
    await phone.locator(".home-editor").waitFor();
    await shot(phone, "phone-edit");
  });

  await check("phone: without choosing it, the bar stays as it was and Inicio is in «Más»", async () => {
    const page = await open(PHONE);
    await page.waitForSelector("[data-alpha] img");
    const bar = page.locator(".mobile-tabbar-item");
    await bar.filter({ hasText: "Peticiones" }).waitFor();
    assert.equal(await bar.filter({ hasText: "Inicio" }).count(), 0);
    await bar.filter({ hasText: "Más" }).click();
    await page.locator(".more-sheet").getByRole("button", { name: "Inicio" }).click();
    await page.locator(".home").waitFor();
    await page.close();
  });

  // Alone: no request server, no downloads, nothing new.
  accounts = [];
  downloads = [];
  library = media.slice(6);
  const alone = await open(WIDE, "/inicio");
  await check("alone: only what there is", async () => {
    await box(alone, "since").getByText("Nada nuevo desde ayer").waitFor();
    await box(alone, "foryou").locator("[data-discover-card]").first().waitFor();
    assert.deepEqual(await order(alone), ["since", "recent", "foryou"]);
    await alone.getByRole("button", { name: "Personalizar" }).click();
    assert.equal(await alone.getByText("Listas del grupo").count(), 0);
  });
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
