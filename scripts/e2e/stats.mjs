#!/usr/bin/env node
// E2E of Estadísticas: what is missing, how long requests take, what to vote,
// mine with what is ready, the year in stories, the switch of the totals, its
// notice and a request server without totals.
// Mocked API, nothing real.
//
//   node scripts/e2e/stats.mjs [--dist dist] [--port 4433] [--width 1440] [--shots <dir>]
//
// Playwright: from NODE_PATH or a local install (PW_CHROME = browser binary).

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const loadPw = () => {
  for (const name of ["playwright", "playwright-core"]) {
    try {
      return require(name);
    } catch {}
  }
  throw new Error("Playwright not found: install it or set NODE_PATH");
};
const { chromium } = loadPw();

const argv = process.argv.slice(2);
const args = Object.fromEntries(
  argv.reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4433);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const dist = resolve(args.dist ?? "dist");
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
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
const now = new Date();
const year = now.getFullYear();
const month = `${year}-${String(now.getMonth() + 1).padStart(2, "0")}`;
const TITLES = ["Dune: Parte Dos", "El problema de los 3 cuerpos", "Shōgun", "Fallout", "The Bear", "Robot salvaje", "Los Bridgerton", "Oppenheimer", "Anatomía de una caída", "Slow Horses"];
const slots = Array.from({ length: 56 }, (_, i) => (i % 8 < 2 ? 0 : (i % 8) + (i >= 32 ? 6 : 0) + (i === 39 ? 9 : 0)));
const period = (k) => ({
  people: 14, enough: true, files: 310 * k, bytes: 2.4e12 * k, titles: 96 * k, movies: 61 * k, tv: 35 * k, hd: 190 * k, uhd: 120 * k,
  top: TITLES.map((title, i) => ({ media_type: i % 2 ? "tv" : "movie", tmdb_id: i + 1, title, poster_path: `/p${i}.jpg`, people: i === 9 ? 1 : 14 - i })),
  genres: [{ id: 878, people: 30 }, { id: 18, people: 24 }, { id: 28, people: 18 }, { id: 35, people: 9 }, { id: 53, people: 8 }, { id: 10759, people: 4 }],
  slots,
});
const group = {
  months: [{ month, requested: 22, uploaded: 17 }],
  avg_wait: 3.2 * 86400, hd: 12, uhd: 10,
  most_voted: [{ id: 1, title: "Andor", media_type: "tv", tmdb_id: 70, season: null, year: 2022, poster_path: "/p3.jpg", votes: 9, created_at: Date.now() / 1000 - 9e5 }],
  longest_waiting: [{ id: 2, title: "Twin Peaks", media_type: "tv", tmdb_id: 71, season: 3, year: null, poster_path: null, votes: 2, created_at: Date.now() / 1000 - 9e6 }],
  members: [{ username: "lucia", requested: 12, uploaded: 9, votes: 20 }],
  uploaded: Array.from({ length: 11 }, (_, i) => ({
    media_type: i % 3 ? "movie" : "tv", tmdb_id: 100 + i, season: i % 3 ? null : 1, title: `Subida ${i + 1}`,
    poster_path: i === 4 ? null : `/p${i}.jpg`, created_at: Date.now() / 1000 - (i + 2) * 86400, uploaded_at: Date.now() / 1000 - i * 3600,
    people: i === 10 ? null : (i * 3) % 7,
  })),
};
let downloads = { [month]: period(1), [year]: period(6) };
let role = "user";
let named = true;
let share = true;
let notices = [];
const calls = [];
/** The settings of each person sync on their own time, in between. */
const lastCall = (path) => calls.filter((c) => c[0] === path).at(-1)?.[1];
const mine = TITLES.slice(0, 7).map((title, i) => ({
  month, key: i === 6 ? "archivo" : `${i % 2 ? "tv" : "movie"}:${i + 1}`, title, media_type: i % 2 ? "tv" : "movie", genres: [[878, 18], [18], [10759], [35]][i % 4],
  files: i + 1, bytes: 21e9 * (i + 1), poster: i === 6 ? null : `/p${i}.jpg`, hd: i, uhd: 1, last: Date.now() / 1000 - i * 86400, slots: Array(i + 1).fill(39 - i),
}));
const ago = (days) => Math.floor(Date.now() / 1000 - days * 86400);
/** The ten most downloaded but the ninth, and two requests of mine. */
const media = [1, 2, 3, 4, 5, 6, 7, 8, 10, 100, 101].map((n) => ({
  id: n, ftp_path: `/Peliculas/T${n}.2024.1080p.mkv`, filename: `T${n}.2024.1080p.mkv`, size_bytes: 9e9, title: `T${n}`, year: 2024,
  media_type: n % 2 || n > 99 ? "movie" : "tv", tmdb_type: n % 2 || n > 99 ? "movie" : "tv", tmdb_id: n, tmdb_title: TITLES[n - 1] ?? `Subida ${n}`, tmdb_poster: `/p${n}.jpg`,
  account_id: 1, resolution: "1080p", added_at: "2026-12-01 10:00:00",
}));
const request = (id, over) => ({
  account_id: 1, id, media_type: "movie", tmdb_id: id, season: null, title: `Petición ${id}`, year: 2024, poster_path: `/p${id % 10}.jpg`, status: "pending", reject_reason: null,
  created_by: "ana", created_at: ago(9), updated_at: ago(2), votes: 1, voted_by_me: false, uploaded_at: null, ...over,
});
let requests = [
  request(100, { title: "Sirat", status: "uploaded", voted_by_me: true, uploaded_at: ago(3) }),
  request(101, { title: "Los domingos", status: "uploaded", voted_by_me: true, uploaded_at: ago(5) }),
  request(1, { title: "Dune: Parte Dos", status: "uploaded", voted_by_me: true, uploaded_at: ago(5) }),
  request(201, { title: "Andor", votes: 9, votes_uhd: 5, votes_hd: 2, created_at: ago(14) }),
  request(202, { title: "Twin Peaks", media_type: "tv", season: 3, votes: 4, created_at: ago(40) }),
  request(203, { votes: 2 }),
  request(204, {}),
  request(205, { voted_by_me: true }),
];
const STATIC = {
  "/api/media": media,
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/peticiones/accounts": [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "pablo", get role() { return role; } }],
  "/api/peticiones/login": { telegram: false },
  "/api/stats/downloads": mine,
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const page = await browser.newPage({
  viewport: { width, height: mobile ? 844 : 900 },
  deviceScaleFactor: 2,
  isMobile: mobile,
  hasTouch: mobile,
});
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
// Posters drawn here: the real ones are somebody else's.
await page.route(/image\.tmdb\.org/, (route) => {
  const hue = (Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 0) * 47 + 200) % 360;
  return route.fulfill({
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" y2="1"><stop stop-color="hsl(${hue} 60% 52%)"/><stop offset="1" stop-color="hsl(${hue + 40} 55% 16%)"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="171" cy="200" r="80" fill="#fff" opacity=".22"/></svg>`,
  });
});
await page.route(/\/api\//, (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (request.method() === "PUT") calls.push([path, request.postDataJSON()]);
  if (path === "/api/stats/share") {
    if (request.method() === "PUT") share = request.postDataJSON().enabled;
    return json({ enabled: share });
  }
  if (path === "/api/peticiones" && request.method() === "POST") {
    const body = request.postDataJSON();
    calls.push([path, body]);
    requests = requests.map((r) => (r.tmdb_id === body.tmdb_id ? { ...r, voted_by_me: true, votes: r.votes + 1 } : r));
    return json({ outcome: "voted", request: requests.find((r) => r.tmdb_id === body.tmdb_id) });
  }
  if (path === "/api/peticiones") return json(requests);
  if (path === "/api/notices") return json({ unread: notices.length, notices, off: [] });
  if (path === "/api/stats/group") return json({ named, mine: [{ month, requested: 4, uploaded: 3, votes: 6, waited: 5e5 }], group, downloads });
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
// The dialog that opens by itself once is another matter: peticiones.mjs.
await page.addInitScript(() => {
  (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
  localStorage.setItem("boxteam.cuenta.telegramLater", "1");
});

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 14).join(" / ")}`);
  }
};
/** `height`: the page scrolls inside, so a taller window shows more of it. */
const shot = async (name, height = 0) => {
  if (!shots) return;
  if (height) await page.setViewportSize({ width, height });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}${mobile ? "-mobile" : ""}.png`) });
  if (height) await page.setViewportSize({ width, height: mobile ? 844 : 900 });
};

const tab = (name) => page.getByRole("button", { name, exact: true });
const open = async () => {
  await page.goto(`http://localhost:${port}/estadisticas`);
  await page.locator(".stats-figures").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(400);
};
/** The page scrolls inside .stats-tab: the document alone never tells. */
const fits = async () => {
  const over = await page.evaluate(() => [document.documentElement, document.querySelector(".stats-tab")].map((e) => (e ? e.scrollWidth - e.clientWidth : 0)));
  assert.deepEqual(over, [0, 0], "wider than the screen");
};
/** On a computer it takes the whole width, as the other pages do. */
const fills = async () => {
  if (mobile) return;
  const free = await page.evaluate(() => {
    const tab = document.querySelector(".stats-tab");
    const body = document.querySelector(".stats-figures").getBoundingClientRect();
    return Math.round(tab.clientWidth - body.width);
  });
  assert.ok(free <= 48, `${free}px free at the sides`);
};
const periods = page.getByLabel("Mes o año");
const fold = (name) => page.locator(".stats-fold > summary").filter({ hasText: name });
const missingTitles = page.locator(".stats-missing .stats-rail-name");
const toggle = page.getByRole("switch", { name: /Sumar mis descargas/ });

try {
  await check("opens on what the group downloads and I'm missing", async () => {
    await open();
    assert.equal(await periods.inputValue(), month);
    // Six of the ten are downloaded, the "archivo" has no match and the ninth is not on the FTP.
    await missingTitles.first().waitFor();
    assert.deepEqual(await missingTitles.allInnerTexts(), ["Los Bridgerton", "Oppenheimer", "Slow Horses"]);
    assert.equal(await page.getByText("1 persona", { exact: true }).count(), 1);
    await fits();
    await fills();
    await shot("grupo", mobile ? 1900 : 1300);
  });
  await check("one I have goes away, and can come back", async () => {
    await page.getByRole("button", { name: "Ya tengo Oppenheimer" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".stats-missing li").length === 2);
    await page.getByRole("button", { name: "Deshacer" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".stats-missing li").length === 3);
  });
  await check("downloading leads to the title, and back returns", async () => {
    await page.getByRole("button", { name: "Descargar Oppenheimer" }).click();
    await page.locator(".stats-tab").waitFor({ state: "detached" });
    await page.getByText("Oppenheimer").first().waitFor();
    await page.goBack();
    await missingTitles.first().waitFor();
    // What was unfolded is still so on the way back.
    await fold("Quién participa").click();
    await page.getByRole("cell", { name: "lucia" }).waitFor();
    await page.getByRole("button", { name: "Descargar Oppenheimer" }).click();
    await page.locator(".stats-tab").waitFor({ state: "detached" });
    await page.goBack();
    await page.getByRole("cell", { name: "lucia" }).waitFor();
    await fold("Quién participa").click();
  });
  await check("how long requests take", async () => {
    const card = page.getByRole("region", { name: "¿Cuánto tarda una petición?" });
    assert.match(await card.innerText(), /La mitad llega en \d+ días o menos; 8 de cada 10, en \d+ días o menos/);
    assert.deepEqual(await card.locator(".stats-bars dd").allInnerTexts(), ["0", "2", "5", "4", "0"]);
  });
  await check("voting from here: the most voted first, and it goes away", async () => {
    const card = page.getByRole("region", { name: "Tu voto cuenta" });
    assert.equal(await card.locator("li").count(), 3);
    assert.match(await card.locator("li").first().innerText(), /Andor[\s\S]*9 votos · espera desde hace 14 días/);
    await card.getByRole("button", { name: "Votar Andor" }).click();
    const dialog = page.getByRole("dialog", { name: "Votar" });
    await dialog.waitFor();
    await shot("votar");
    await dialog.getByRole("button", { name: "Votar", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(lastCall("/api/peticiones").tmdb_id, 201);
    assert.match(await card.locator("li").first().innerText(), /Twin Peaks[\s\S]*Temporada 3/);
  });
  await check("the curiosities are folded: ranking, hours and uploads", async () => {
    assert.equal(await page.locator(".stats-rail").count(), 0);
    await fold("Curiosidades").click();
    await page.locator(".stats-rail li").first().waitFor();
    assert.equal(await page.locator(".stats-rail li").count(), 10);
    assert.equal(await page.getByText(/^Sobre todo, viernes de 21 a 24 h/).count(), 1);
    const grid = page.locator(".stats-uploads li");
    assert.equal(await grid.count(), 8);
    await page.getByRole("button", { name: "Ver los 11" }).click();
    assert.equal(await grid.count(), 11);
    await page.getByRole("button", { name: "Ver menos" }).click();
    await fits();
    await shot("curiosidades", mobile ? 4600 : 3000);
    await fold("Curiosidades").click();
    await fold("Quién participa").click();
    await page.getByRole("cell", { name: "lucia" }).waitFor();
  });
  await check("the whole year has its own figures", async () => {
    await periods.selectOption(String(year));
    await page.getByText("576", { exact: true }).waitFor();
    await periods.selectOption(month);
  });
  await check("the totals can be switched off", async () => {
    assert.equal(await toggle.count(), 0);
    // Away from the tab bar and the toasts, which would take the click.
    await fold("Privacidad").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await fold("Privacidad").click();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.click();
    await page.waitForFunction(() => document.querySelector(".stats-share [role=switch]")?.getAttribute("aria-checked") === "false");
    assert.deepEqual(lastCall("/api/stats/share"), { enabled: false });
  });
  await check("mine: what I asked for and is ready, without what I downloaded", async () => {
    await tab("Mías").click();
    const ready = page.getByRole("region", { name: "Pediste esto y ya está" });
    assert.deepEqual((await ready.locator("li .stats-title-name").allInnerTexts()).map((x) => x.split("\n")[0]), ["Sirat", "Los domingos"]);
    assert.equal(await page.getByText(/^Subidas: 3/).count(), 1);
    assert.equal(await page.getByText(/^Esperando: 2/).count(), 1);
    const largest = page.getByRole("region", { name: "Lo que más ocupa" });
    assert.deepEqual(await largest.locator("dd").allInnerTexts(), ["147 GB", "126 GB", "105 GB"]);
    await fits();
    await shot("mias", mobile ? 1300 : 1100);
    await fold("Tus curiosidades").click();
    await page.locator(".stats-hero").waitFor();
    assert.match(await page.locator(".stats-hero").innerText(), /Lo último[\s\S]*Dune/);
    assert.equal(await page.locator(".stats-rail li").count(), 6);
    await fits();
  });
  await check("who only asks has no tab to upload; who manages them does", async () => {
    assert.equal(await tab("Para subir").count(), 0);
    role = "admin";
    await open();
    await tab("Para subir").click();
    const next = page.getByRole("region", { name: "Qué subir ahora" });
    assert.match(await next.locator("li").first().innerText(), /Andor[\s\S]*10 votos · UHD 5 · HD 2 · espera desde hace 14 días/);
    const went = page.getByRole("region", { name: "Cómo ha ido lo que se ha subido" });
    await went.getByRole("button", { name: "Ver las 10" }).click();
    const people = await went.locator(".stats-people").allInnerTexts();
    assert.deepEqual([people.length, people[0], people[1]], [10, "Nadie aún", "3 personas"]);
    assert.match(await page.locator(".stats-figures").innerText(), /8 de 10/);
    await went.getByRole("button", { name: "Ver menos" }).click();
    await fits();
    await shot("subir", mobile ? 2000 : 1500);
    await next.getByRole("button", { name: "Ver la petición de Andor" }).click();
    await page.locator(".stats-tab").waitFor({ state: "detached" });
    assert.match(page.url(), /peticiones/);
    await page.goBack();
    await went.waitFor();
    // An older server doesn't say how many.
    const all = group.uploaded;
    group.uploaded = all.map(({ people: _people, ...u }) => u);
    await open();
    await tab("Para subir").click();
    await page.getByText(/Saldrá cuando se actualice el servidor/).waitFor();
    group.uploaded = all;
    await tab("Mías").click();
  });
  await check("the year, one fact at a time", async () => {
    await tab("Resumen").click();
    const story = page.locator(".stats-story");
    const seen = [];
    while (await story.count()) {
      const id = await story.getAttribute("data-story");
      seen.push(id);
      await fits();
      await shot(`resumen-${id}`);
      await tab("Siguiente").click();
    }
    assert.deepEqual(seen, ["size", "genre", "when", "group", "requests"]);
    assert.equal(await tab("Siguiente").isDisabled(), true);
    await shot("resumen-imagen");
    await page.keyboard.press("ArrowLeft");
    await tab("Anterior").click();
    const box = await story.boundingBox();
    const at = await story.getAttribute("data-story");
    await page.mouse.click(box.x + box.width - 20, box.y + 60);
    assert.notEqual(await story.getAttribute("data-story"), at, "a tap goes on");
  });
  await check("a month with nothing offers the whole year", async () => {
    const other = now.getMonth() === 0 ? null : `${year}-01`;
    if (!other) return;
    await tab("Mías").click();
    await periods.selectOption(other);
    await tab(`Ver todo ${year}`).click();
    await page.getByRole("region", { name: "Lo que más ocupa" }).waitFor();
  });
  await check("the notice leads to the switch", async () => {
    share = true;
    notices = [{ id: 3, kind: "stats_share", title: "", data: {}, created_at: Math.floor(Date.now() / 1000), read: false }];
    await page.goto(`http://localhost:${port}/`);
    await page.locator(".notices-bell").first().click();
    await page.waitForTimeout(400);
    await shot("aviso");
    await page.getByText("Lo más descargado, entre todos").first().click();
    await toggle.waitFor();
    await page.waitForTimeout(600);
    assert.equal(await toggle.isVisible(), true);
    const box = await toggle.boundingBox();
    assert.ok(box.y > 0 && box.y < (mobile ? 844 : 900), `switch at ${box.y}`);
    await shot("interruptor");
    notices = [];
  });
  await check("too few people: it says so, and the requests stay", async () => {
    downloads = { [month]: { ...period(0), people: 1, enough: false, top: [], genres: [], slots: [] } };
    await open();
    assert.equal(await page.getByText(/Aún no hay descargas suficientes/).count(), 1);
    assert.equal(await page.getByText("peticiones nuevas", { exact: true }).count(), 1);
    await fits();
    await shot("pocos");
  });
  await check("an older request server keeps what it had, without a switch", async () => {
    downloads = null;
    await open();
    assert.equal(await page.getByText("Lo más descargado llegará pronto").count(), 1);
    assert.equal(await fold("Privacidad").count(), 0);
  });
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message.split("\n")[0]}`);
} finally {
  if (pageErrors.length) {
    failed = true;
    console.log(`page errors: ${pageErrors.join(" | ")}`);
  }
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
