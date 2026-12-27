#!/usr/bin/env node
// End-to-end check of Listas in web mode against a mocked API that keeps the
// lists in memory. Every title is made up and every poster is drawn here.
//
// Usage:
//   npm run build
//   node scripts/e2e/lists.mjs [--dist dist] [--port 4451] [--width 1440] [--shots <dir>]
//
// Playwright is resolved from NODE_PATH or a local install;
// BOXTEAM_E2E_BROWSER=<path> runs it with another Chromium. Exits non-zero
// if any check failed.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = (() => {
  try {
    return require("playwright");
  } catch {
    return require("playwright-core");
  }
})();

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const port = Number(arg("port", 4451));
const width = Number(arg("width", 1440));
const mobile = width < 768;
const dist = resolve(arg("dist", "dist"));
const shots = arg("shots", null);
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

// ── The group's lists ───────────────────────────────────────────────────
const ME = "pablo";
const TITLES = [
  [1, "El Faro del Norte", [35, 10749]],
  [2, "La Marea Perdida: el regreso a la isla", [16, 35]],
  [3, "Los Cometas de Cristal", [35, 10751]],
  [4, "Un Invierno Eterno", [18]],
  [5, "La Frontera Roja", [80, 18]],
  [6, "Eco", [27]],
  [7, "Las Brújulas Rotas", [12]],
];
let nextId = 100;
const item = (n, voters, added_by = "ana", media_type = "movie") => ({
  id: nextId++, media_type, tmdb_id: n, title: TITLES[n - 1][1], year: 2020 + n, poster_path: `/p${n}.jpg`, genres: TITLES[n - 1][2], added_by, voters,
});
const list = (id, name, created_by, items, more = {}) => ({ id, name, until: null, closed: false, created_by, created_at: 1, shared: false, items, ...more });
let lists = [
  list(1, "Para ver en Navidad", "ana", [
    item(1, ["ana", "marcos", "lucia", "dani", ME]), item(2, ["lucia", "ana", "dani"]), item(3, ["lucia", "nora", ME], ME),
    item(4, ["marcos", "nora"], "nora", "tv"), item(5, ["dani"]),
  ], { until: "2099-01-06" }),
  list(2, "Noche de terror", "marcos", [item(6, ["marcos", "nora", ME]), item(5, ["marcos"]), item(4, ["marcos"]), item(7, ["nora"])]),
  list(3, "Con los peques", "lucia", [item(3, ["lucia", "ana"]), item(2, ["lucia"])]),
  list(4, "Verano", "ana", [item(7, ["ana"]), item(1, ["dani"])], { until: "2020-08-31", closed: true }),
  list(5, "Lo mejor del año", "ana", [
    item(5, ["dani"]), item(1, ["ana", "marcos", "lucia", "dani", "nora"]), item(2, ["lucia", "ana", "dani", "nora"]),
    item(4, ["marcos", "nora", "ana"], "ana", "tv"), item(7, []), item(3, ["lucia", "nora"]),
  ], { until: "2020-12-31", closed: true }),
];
const view = (l) => ({
  ...l,
  can_manage: l.created_by === ME,
  items: l.items
    .map((i) => ({ ...i, votes: i.voters.length, voted_by_me: i.voters.includes(ME), can_remove: l.created_by === ME || i.added_by === ME }))
    .sort((a, b) => b.votes - a.votes),
});
const card = (l) => {
  const { items, ...v } = view(l);
  const people = [...new Set([l.created_by, ...items.flatMap((i) => i.voters)])].slice(0, 4);
  return { ...v, titles: items.length, votes: items.reduce((n, i) => n + i.votes, 0), posters: items.slice(0, 4).map((i) => i.poster_path), people };
};
let supported = true;
const calls = [];

function listsApi(method, path, body) {
  const [, id, sub, itemId, vote] = path.match(/^\/api\/lists(?:\/(\d+)(?:\/(items|share)(?:\/(\d+)(\/vote)?)?)?)?$/) ?? [];
  if (method !== "GET") calls.push([method, path, body]);
  if (!id) {
    if (method === "GET") return supported ? { lists: lists.map(card), telegram: true } : null;
    const made = list(nextId++, body.name, ME, [], { until: body.until });
    lists = [made, ...lists];
    return view(made);
  }
  const l = lists.find((x) => x.id === Number(id));
  if (!l) return undefined;
  const it = l.items.find((i) => i.id === Number(itemId));
  if (sub === "share") l.shared = true;
  else if (vote) it.voters = method === "POST" ? [...it.voters, ME] : it.voters.filter((v) => v !== ME);
  else if (sub === "items" && method === "POST") l.items.push(item(body.tmdb_id, [ME], ME, body.media_type));
  else if (sub === "items") l.items = l.items.filter((i) => i !== it);
  else if (method === "PUT") Object.assign(l, { name: body.name, until: body.until });
  else if (method === "DELETE") lists = lists.filter((x) => x !== l);
  return view(l);
}

const media = [1, 2, 4].map((n) => ({
  id: n, ftp_path: `/media/${n}.mkv`, filename: `${n}.mkv`, size_bytes: 4e9, media_type: n === 4 ? "tv" : "movie", title: TITLES[n - 1][1], year: 2020 + n,
  season: n === 4 ? 1 : null, episode: n === 4 ? 1 : null, tmdb_id: n, tmdb_type: n === 4 ? "tv" : "movie", tmdb_title: TITLES[n - 1][1], tmdb_poster: `/p${n}.jpg`,
  metadata_at: "2026-12-01T00:00:00Z", indexed_at: "2026-12-01T00:00:00Z", account_id: 1,
}));
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "user", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/media": media,
  "/api/peticiones/login": { telegram: false },
  "/api/stats/downloads": [{ month: "2026-12", key: "movie:1", title: TITLES[0][1], media_type: "movie", genres: [], files: 1, bytes: 1, poster: null, hd: 1, uhd: 0, last: 1, slots: [] }],
};
let accounts = [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: ME, role: "user" }];

const browser = await chromium.launch(process.env.BOXTEAM_E2E_BROWSER ? { executablePath: process.env.BOXTEAM_E2E_BROWSER } : {});
const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, colorScheme: "dark" });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route(/image\.tmdb\.org/, (route) => {
  const n = Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 0);
  const hue = (n * 67 + 200) % 360;
  return route.fulfill({
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" y2="1"><stop stop-color="hsl(${hue} 60% 52%)"/><stop offset="1" stop-color="hsl(${hue + 40} 55% 16%)"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="171" cy="200" r="80" fill="#fff" opacity=".22"/></svg>`,
  });
});
await page.route(/\/api\//, (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (url.pathname.startsWith("/api/lists")) {
    const answer = listsApi(request.method(), url.pathname, request.postDataJSON());
    if (answer === undefined) return route.fulfill({ status: 400, body: JSON.stringify({ error: "Esa lista ya no existe." }), contentType: "application/json" });
    return json(answer);
  }
  if (url.pathname === "/api/peticiones/accounts") return json(accounts);
  if (url.pathname.includes("/tmdb/search")) return json([6, 7, 1].map((n) => ({ id: n, title: TITLES[n - 1][1], release_date: `${2020 + n}-01-01`, poster_path: `/p${n}.jpg` })));
  return json(STATIC[url.pathname] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => {
  (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
  localStorage.setItem("theme", "dark");
  localStorage.setItem("boxteam.cuenta.telegramLater", "1");
});

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 3).join(" ")}`);
    if (shots) await page.screenshot({ path: join(shots, `FAIL-${name.replace(/\W+/g, "-")}.png`) });
  }
};
const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}${mobile ? "-mobile" : ""}.png`) });
};
const button = (name, exact = true) => page.locator(".lists-tab, .lists-dialog").getByRole("button", { name, exact });
const rows = page.locator(".lists-rows > li");
const names = () => rows.locator("strong").allInnerTexts();
const fits = async () =>
  assert.equal(await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector(".lists-tab")].map((e) => e.scrollWidth - e.clientWidth))), 0, "wider than the screen");
const open = async () => {
  await page.goto(`http://localhost:${port}/listas`);
  await page.locator(".lists-tab").waitFor({ timeout: 30_000 });
};

await check("the index shows every list, with its votes and who takes part", async () => {
  await open();
  await page.locator(".lists-cards li").nth(3).waitFor();
  const first = page.locator(".lists-cards li").first();
  assert.match(await first.innerText(), /Para ver en Navidad[\s\S]*5 títulos, 14 votos\. La creó ana\. Hasta el 6 de enero de 2099\./);
  assert.match(await page.locator(".lists-cards li").last().innerText(), /Votación cerrada el/);
  assert.equal(await first.locator(".lists-people > span").count(), 4);
  await fits();
  await shot("listas");
});
await check("a list goes by votes and says what is on the FTP", async () => {
  await page.getByRole("button", { name: /Para ver en Navidad/ }).click();
  await rows.nth(4).waitFor();
  assert.equal((await names())[0], TITLES[0][1]);
  assert.deepEqual(await rows.locator("[data-state]").evaluateAll((all) => all.map((e) => e.dataset.state)), ["downloaded", "ftp", "missing", "ftp", "missing"]);
  await fits();
  await shot("lista");
  await button("Más opciones").click();
  await fits();
  await button("Más opciones").click();
});
await check("voting moves the title up, and again takes it back", async () => {
  const vote = page.getByRole("button", { name: /^Votar Un Invierno/ });
  assert.equal(await vote.getAttribute("aria-pressed"), "false");
  await vote.click();
  await page.waitForFunction(() => document.querySelectorAll(".lists-vote[aria-pressed=true]").length === 3);
  await vote.click();
  await page.waitForFunction(() => document.querySelectorAll(".lists-vote[aria-pressed=true]").length === 2);
  assert.deepEqual(calls.slice(-2).map((c) => c[0]), ["POST", "DELETE"]);
});
await check("someone else's list: no editing, and only my title can go", async () => {
  await button("Más opciones").click();
  assert.deepEqual(await page.getByRole("menuitem").allInnerTexts(), ["Quitar títulos"]);
  await page.getByRole("menuitem").click();
  assert.equal(await button("Quitar", false).count(), 1);
  await button("Quitar", false).click();
  await page.waitForFunction(() => document.querySelectorAll(".lists-rows > li").length === 4);
  await button("Hecho").click();
});
await check("adding titles from the search", async () => {
  await button("Añadir título").click();
  await page.getByLabel("Buscar un título").fill("faro");
  await button("Buscar").click();
  await page.locator(".lists-results li").nth(2).waitFor();
  assert.match(await page.locator(".lists-results li").nth(2).innerText(), /En la lista/);
  await button(`Añadir: ${TITLES[5][1]}`).click();
  await page.waitForFunction(() => document.querySelectorAll(".lists-there").length === 2);
  await fits();
  await shot("anadir");
  await page.keyboard.press("Escape");
  assert.equal(await rows.count(), 5);
});
await check("sharing asks first", async () => {
  const before = calls.length;
  await button("Compartir en Telegram").click();
  await shot("compartir");
  assert.equal(calls.length, before);
  await page.getByRole("button", { name: "Compartir", exact: true }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".lists-actions button")].some((b) => b.textContent.includes("Telegram")));
  assert.match(calls.at(-1)[1], /\/share$/);
});
await check("a title that isn't there can be asked for", async () => {
  await rows.filter({ hasText: TITLES[4][1] }).locator(".lists-title").click();
  await page.getByRole("dialog", { name: "Pedir un título" }).getByText(TITLES[4][1]).waitFor();
  await page.keyboard.press("Escape");
});
await check("one that is there opens its page, and Listas comes back to the list", async () => {
  await rows.first().locator(".lists-title").click();
  await page.waitForURL(/\/peliculas\/1/);
  await page.goBack();
  await rows.first().waitFor();
  await button("Listas").click();
});
await check("a new list, renamed and deleted", async () => {
  await button("Nueva lista").click();
  assert.equal(await button("Crear lista").isDisabled(), true);
  await page.getByLabel("Nombre").fill("Sesión doble");
  await shot("nueva");
  await button("Crear lista").click();
  await page.getByText("Todavía no hay títulos").waitFor();
  assert.equal(await button("Compartir en Telegram").count(), 0, "nothing to share yet");
  await shot("vacia");
  await button("Más opciones").click();
  await page.getByRole("menuitem", { name: "Editar" }).click();
  await page.getByLabel("Nombre").fill("Sesión triple");
  await button("Guardar").click();
  await page.getByRole("heading", { name: "Sesión triple" }).waitFor();
  await button("Más opciones").click();
  await page.getByRole("menuitem", { name: "Borrar" }).click();
  await page.getByRole("button", { name: "Borrar", exact: true }).click();
  await page.locator(".lists-cards li").nth(3).waitFor();
  assert.equal(await page.getByText("Sesión triple").count(), 0);
});
const podium = page.locator(".lists-podium li");
const places = () => podium.locator("strong").allInnerTexts();
const left = async (n) => (await podium.nth(n).boundingBox()).x;
await check("a closed list has a podium, with the winner in the middle", async () => {
  await page.getByRole("button", { name: /Lo mejor del año/ }).click();
  await podium.first().waitFor();
  assert.match(await page.locator(".lists-head").innerText(), /Votación cerrada el 31 de diciembre de 2020/);
  assert.deepEqual(await places(), [0, 1, 3].map((n) => TITLES[n][1]));
  assert.match(await podium.first().innerText(), /Ganadora[\s\S]*5 votos/);
  assert.equal((await left(1)) < (await left(0)) && (await left(0)) < (await left(2)), true);
  assert.deepEqual(await rows.locator(".lists-number").allTextContents(), ["4", "5", "6"]);
  assert.match(await rows.first().innerText(), /2 votos/);
  await fits();
  await shot("podio");
});
await check("it can only be read, and its titles still open", async () => {
  assert.equal(await page.locator(".lists-vote").count(), 0);
  assert.equal(await button("Añadir título").count(), 0);
  await podium.first().getByRole("button").click();
  await page.waitForURL(/\/peliculas\/1/);
  await page.goBack();
  await podium.first().waitFor();
  await button("Listas").click();
});
await check("a tie shares the prize", async () => {
  await page.getByRole("button", { name: /Verano/ }).click();
  await podium.nth(1).waitFor();
  await page.getByText("Empate: premio compartido").waitFor();
  assert.equal(await page.getByText("Ganadora").count(), 0);
  assert.equal(await rows.count(), 0);
  await fits();
  await shot("empate");
});
await check("a server without lists says so", async () => {
  supported = false;
  await open();
  await page.getByText("Este grupo todavía no tiene listas").waitFor();
  assert.equal(await button("Nueva lista").count(), 0);
});
await check("without an account it offers to connect", async () => {
  accounts = [{ ...accounts[0], connected: false, username: null, role: null }];
  await open();
  await page.getByText("Conecta tu cuenta para ver las listas").waitFor();
});
if (pageErrors.length) {
  failed = true;
  console.log(`page errors: ${pageErrors.join(" | ")}`);
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
