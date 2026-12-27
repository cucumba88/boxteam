#!/usr/bin/env node
// End-to-end checks of the menus on a desktop and on a phone, in web mode
// against a mocked API.
//
// Usage: npm run build && node scripts/e2e/navigation.mjs [--dist dist] [--port 4431] [--shots <dir>]
// Playwright is resolved from NODE_PATH or a local install; set
// BOXTEAM_E2E_BROWSER to use an installed Chromium browser.
//
// Checks:
//   1. Desktop: the seven entries, the kinds as tabs of «Biblioteca», downloads
//      and uploads as tabs of «Transferencias», the language in Ajustes, and
//      that the menu fits in a 640 px high window.
//   2. Phone: the five places of the bar, every other section inside «Más»,
//      the bar always marking where you are, search and three posters per row.
//   3. Phone ficha: the fixed download button follows the version you pick.
//   4. Phone downloads: no repeated counters and the first one near the top.
//   5. Without a request server nor uploads no section is left out of reach.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const args = Object.fromEntries(
  process.argv.slice(2).flatMap((cur, i, arr) => (cur.startsWith("--") ? [[cur.slice(2), arr[i + 1]]] : [])),
);
const port = Number(args.port ?? 4431);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  let file = join(dist, path);
  if (!existsSync(file) || path.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

const GB = 1024 ** 3;
const KINDS = ["movie", "tv", "movie", "classic", "movie", "classic_tv", "documentary", "tv"];
const media = Array.from({ length: 40 }, (_, i) => {
  const kind = KINDS[i % 8];
  const tv = kind.includes("tv");
  return {
    id: i + 1, account_id: 1, ftp_path: `/media/${i}.mkv`, filename: `Titulo.${i}.mkv`, size_bytes: 5 * GB,
    title: `Título ${i}`, year: 1990 + (i % 30), resolution: "1080p", release_type: "WEB-DL", media_type: kind,
    tmdb_id: 100 + i, tmdb_type: tv ? "tv" : "movie", tmdb_title: `Título ${i}`, tmdb_poster: `/p${i}.jpg`,
    season: tv ? 1 : null, episode: tv ? 1 : null, indexed_at: "2026-01-01",
  };
});
// Two versions of one film.
media[2] = { ...media[0], id: 3, ftp_path: "/media/2.mkv", filename: "Titulo.0.4K.mkv", resolution: "2160p", size_bytes: 18 * GB };
const download = (id, status, done) => ({
  id, account_id: 1, ftp_path: `/media/${id}.mkv`, filename: `Titulo.${id}.mkv`, local_path: `/d/${id}.mkv`, media_title: `Título ${id}`,
  status, bytes_done: done * GB, bytes_total: 5 * GB, attempt: 0, added_at_ms: 1000 - id,
});
const peticiones = { account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "ana", role: "user" };
const API = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "ana@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/media": media,
  "/api/media/badges": {},
  "/api/downloads": [download(1, "downloading", 2), download(3, "queued", 0), download(4, "done", 5)],
  "/api/uploads": { paused: false, queue_mode: true, items: [{ id: 1, status: "queued", filename: "x.mkv", remote_path: "/media/x.mkv", local_path: "/x.mkv", bytes_done: 0, bytes_total: GB, title: "X" }] },
  "/api/peticiones/account": peticiones,
  "/api/peticiones/accounts": [peticiones],
  "/api/peticiones/login": { telegram: false },
  "/api/lists": { lists: [], telegram: false },
};
const BARE = { "/api/uploads": { paused: false, queue_mode: false, items: [] }, "/api/peticiones/account": null, "/api/peticiones/accounts": [] };

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const pageErrors = [];
async function open(width, height, over = {}) {
  const mobile = width < 768;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, colorScheme: "dark" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route(/image\.tmdb\.org/, (r) =>
    r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><rect width="185" height="278" fill="#456"/></svg>' }));
  await page.route(/\/api\//, (r) => {
    const path = new URL(r.request().url()).pathname;
    r.fulfill({ contentType: "application/json", body: JSON.stringify(path in over ? over[path] : (API[path] ?? [])) });
  });
  await page.addInitScript(() => {
    (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
    localStorage.setItem("boxteam.cuenta.telegramLater", "1");
  });
  await page.goto(`http://localhost:${port}/`);
  await page.waitForSelector("[data-alpha] img", { timeout: 30_000 });
  return page;
}

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 3).join(" ")}`);
  }
};
const texts = async (locator) => (await locator.allInnerTexts()).map((s) => s.split("\n")[0].trim());

async function desktop() {
  const page = await open(1280, 640);
  const shot = (name) => shots && page.screenshot({ path: join(shots, `desktop-${name}.png`) });
  const items = page.locator(".shell-sidebar-section .shell-sidebar-item-label");
  const side = (name) => page.locator(".shell-sidebar button", { hasText: name }).first();
  const tab = (name) => page.locator(".section-tab").filter({ hasText: new RegExp(`^${name} ?\\d*$`) });
  const h1 = () => page.locator(".page-toolbar h1").innerText();

  await check("desktop: seven entries that fit in 640 px", async () => {
    await side("Peticiones").waitFor();
    await side("Transferencias").waitFor();
    assert.deepEqual(await texts(items), ["Inicio", "Biblioteca", "Descubrir", "Peticiones", "Listas", "Estadísticas", "Seguimiento", "Transferencias"]);
    const extra = await page.locator(".shell-sidebar").evaluate((el) => el.scrollHeight - el.clientHeight);
    assert.ok(extra <= 0, `${extra}px don't fit`);
    await shot("library");
  });
  await check("desktop: grouped or files, with their names", async () => {
    for (const name of ["Archivos", "Agrupadas"]) {
      const button = page.getByRole("button", { name, exact: true });
      await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.equal((await button.innerText()).trim(), name);
    }
  });
  await check("desktop: the kinds are tabs and the library stays lit", async () => {
    assert.deepEqual((await texts(page.locator(".section-tab"))).map((s) => s.replace(/ ?\d+$/, "")), ["Todo", "Películas", "Películas clásicas", "Series", "Series clásicas", "Documentales"]);
    await tab("Series").click();
    assert.equal(new URL(page.url()).pathname, "/series");
    assert.equal(await h1(), "Biblioteca");
    assert.match(await side("Biblioteca").getAttribute("class"), /active/);
  });
  await check("desktop: Biblioteca goes back to the kind you were in", async () => {
    await side("Seguimiento").click();
    assert.match(await h1(), /^Seguimiento/);
    await side("Biblioteca").click();
    assert.equal(new URL(page.url()).pathname, "/series");
  });
  await check("desktop: downloads and uploads are tabs of Transferencias", async () => {
    await side("Transferencias").click();
    assert.equal(await h1(), "Transferencias");
    assert.deepEqual((await texts(page.locator(".section-tab"))).map((s) => s.replace(/ ?\d+$/, "")), ["Descargas", "Subidas"]);
    await tab("Subidas").click();
    assert.equal(new URL(page.url()).pathname, "/subidas");
    assert.match(await side("Transferencias").getAttribute("class"), /active/);
  });
  await check("desktop: every row of the menu has the same size, folded too", async () => {
    const sizes = () => page.locator(".shell-sidebar-item").evaluateAll((rows) => new Set(rows.map((r) => [r.getBoundingClientRect()].map((b) => `${b.x} ${b.width} ${b.height}`)[0])).size);
    assert.ok((await page.locator(".shell-sidebar-footer .shell-sidebar-item").count()) >= 2);
    assert.equal(await sizes(), 1);
    await page.locator(".shell-sidebar-collapse").click();
    await page.waitForTimeout(400);
    assert.equal(await sizes(), 1);
    await page.locator(".shell-sidebar-collapse").click();
  });
  await check("desktop: the language is in Ajustes", async () => {
    await side("Ajustes").click();
    await page.getByRole("button", { name: /^Apariencia/ }).last().click();
    await page.getByRole("button", { name: "English", exact: true }).click();
    await side("Library").waitFor();
    await shot("settings");
    await page.reload();
    await side("Library").waitFor();
  });
  await page.close();
}

async function phone() {
  const page = await open(393, 852);
  const shot = (name) => shots && page.screenshot({ path: join(shots, `phone-${name}.png`) });
  const bar = page.locator(".mobile-tabbar button");
  const sheet = page.getByRole("dialog", { name: "Más" });
  const lit = () => texts(page.locator(".mobile-tabbar [aria-current]"));
  const go = (name) => bar.filter({ hasText: name }).click();

  await check("phone: the bar and what «Más» holds", async () => {
    await bar.filter({ hasText: "Peticiones" }).waitFor();
    assert.deepEqual(await texts(bar.locator("span:first-of-type")), ["Biblioteca", "Descubrir", "Peticiones", "Descargas", "Más"]);
    assert.deepEqual(await lit(), ["Biblioteca"]);
    await go("Más");
    assert.deepEqual(await texts(sheet.locator(".more-sheet-label")), ["Mi cuenta", "Inicio", "Seguimiento", "Listas", "Estadísticas", "Subidas", "Usuarios", "Ajustes", "Idioma", "Tema", "Cerrar sesión"]);
    await shot("more");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
  });
  await check("phone: three posters per row, near the top", async () => {
    const boxes = await page.locator("[data-alpha]").evaluateAll((els) => els.slice(0, 4).map((e) => e.getBoundingClientRect().toJSON()));
    assert.equal(boxes[0].top, boxes[2].top);
    assert.ok(boxes[3].top > boxes[0].top);
    assert.ok(boxes[0].top < 160, `first poster at ${boxes[0].top}`);
    await shot("library");
  });
  await check("phone: order and grouping in sight, with their names", async () => {
    const files = page.getByRole("button", { name: "Archivos", exact: true });
    const all = async () => Number((await page.locator(".section-tab").first().innerText()).match(/\d+/)[0]);
    const grouped = await all();
    await files.click();
    assert.equal(await files.getAttribute("aria-pressed"), "true");
    assert.ok((await all()) > grouped, "files show every version");
    await page.getByRole("button", { name: "Agrupadas", exact: true }).click();
    assert.equal(await all(), grouped);
    await page.getByRole("combobox", { name: "Orden" }).selectOption("title-asc");
    await page.locator(".phone-sort", { hasText: "Título" }).waitFor();
    await page.getByRole("combobox", { name: "Orden" }).selectOption("added-desc");
  });
  await check("phone: search in the header", async () => {
    await page.locator(".mobile-header button").first().click();
    await page.locator(".mobile-search input").fill("Título 12");
    await page.locator(".mobile-library-count", { hasText: /^1 / }).waitFor();
    await page.locator(".mobile-search-close").click();
    assert.equal(await page.locator(".mobile-header h1").innerText(), "Biblioteca");
  });
  await check("phone: every section of «Más» lights it up", async () => {
    for (const name of ["Seguimiento", "Listas", "Subidas", "Ajustes"]) {
      await go("Más");
      await sheet.locator("button", { hasText: name }).first().click();
      assert.deepEqual(await lit(), ["Más"], name);
    }
    await go("Biblioteca");
    assert.deepEqual(await lit(), ["Biblioteca"]);
  });
  await check("phone: account, users, theme and sign out are in «Más»", async () => {
    await go("Más");
    await sheet.getByText("Mi cuenta").click();
    await page.getByText("Cambiar contraseña").waitFor();
    assert.equal(await sheet.count(), 0);
    await page.getByRole("button", { name: "Cancelar" }).click();
    await go("Más");
    await sheet.getByRole("button", { name: "Claro" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    await sheet.getByRole("button", { name: "Oscuro" }).click();
    await sheet.getByRole("button", { name: "Usuarios" }).click();
    await page.getByRole("heading", { name: "Usuarios" }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/usuarios");
    assert.deepEqual(await lit(), ["Más"]);
    await go("Más");
    await sheet.getByRole("button", { name: "Ajustes" }).click();
    await page.getByRole("heading", { name: "Usuarios" }).waitFor({ state: "detached" });
    await go("Más");
    await sheet.getByRole("button", { name: "Usuarios" }).click();
    await page.getByRole("heading", { name: "Usuarios" }).waitFor();
    await go("Biblioteca");
    assert.deepEqual(await lit(), ["Biblioteca"]);
  });
  await check("phone: the fixed download button follows the version", async () => {
    await page.locator(".section-tab", { hasText: "Películas" }).first().click();
    await page.locator("[data-alpha]", { hasText: "Título 0" }).first().locator("img").click();
    const button = page.locator(".detail-download-bar button");
    assert.match(await button.innerText(), /Descargar\s+4K · 18/);
    const [box, tabs] = [await button.boundingBox(), await page.locator(".mobile-tabbar").boundingBox()];
    assert.ok(box.y + box.height <= tabs.y && box.y > tabs.y - 90, `button at ${box.y}, tabs at ${tabs.y}`);
    await shot("ficha");
    await page.locator(".detail-version-row").first().click({ position: { x: 20, y: 10 } });
    await page.locator(".detail-download-bar", { hasText: /1080p · 5/ }).waitFor();
    assert.ok(await page.locator(".detail-version-row").first().evaluate((el) => el.getBoundingClientRect().top < innerHeight), "keeps its place");
  });
  await check("phone: downloads without repeated counters", async () => {
    await go("Descargas");
    const first = page.locator(".transfer-compact").first();
    const box = await first.boundingBox();
    assert.ok(box.y < 180, `first download at ${box.y}`);
    assert.ok(box.height < 110, `card of ${box.height}px`);
    assert.equal(await page.getByText("Completadas").count(), 1);
    await first.getByRole("button", { name: "Pausar" }).waitFor();
    await shot("downloads");
  });
  await check("phone: nothing scrolls the page sideways", async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  });
  await page.close();
}

async function users() {
  const admin = await open(1280, 800);
  const entry = (page) => page.locator(".shell-sidebar-footer .shell-sidebar-item", { hasText: "Usuarios" });
  await check("desktop web: admins have Usuarios in the menu", async () => {
    await admin.getByRole("button", { name: "Ajustes" }).first().click();
    await entry(admin).click();
    await admin.getByRole("heading", { name: "Usuarios" }).waitFor();
    assert.deepEqual(await texts(admin.locator(".shell-sidebar [aria-current]")), ["Usuarios"]);
    await admin.locator(".shell-sidebar-item", { hasText: "Biblioteca" }).click();
    await admin.getByRole("heading", { name: "Usuarios" }).waitFor({ state: "detached" });
  });
  await admin.close();
  const MEMBER = { "/api/auth/me": { id: 2, email: "luis@example.invalid", role: "user", disabled: false } };
  const member = await open(1280, 800, MEMBER);
  await check("others don't: desktop", async () => {
    await member.locator(".shell-sidebar-item", { hasText: "Biblioteca" }).waitFor();
    assert.equal(await entry(member).count(), 0);
  });
  await member.close();
  const phone = await open(393, 852, MEMBER);
  await check("others don't: phone", async () => {
    await phone.locator(".mobile-tabbar button").last().click();
    const labels = await texts(phone.locator(".more-sheet-label"));
    assert.ok(labels.includes("Mi cuenta") && labels.includes("Cerrar sesión"));
    assert.ok(!labels.includes("Usuarios"), labels.join());
  });
  await phone.close();
}

async function bare() {
  const phonePage = await open(393, 852, BARE);
  await check("no requests nor uploads: phone", async () => {
    const bar = phonePage.locator(".mobile-tabbar button");
    assert.deepEqual(await texts(bar.locator("span:first-of-type")), ["Biblioteca", "Descubrir", "Seguimiento", "Descargas", "Más"]);
    await bar.last().click();
    assert.deepEqual(await texts(phonePage.locator(".more-sheet-label")), ["Mi cuenta", "Inicio", "Estadísticas", "Usuarios", "Ajustes", "Idioma", "Tema", "Cerrar sesión"]);
  });
  const desk = await open(1280, 800, BARE);
  await check("no requests nor uploads: desktop", async () => {
    assert.deepEqual(await texts(desk.locator(".shell-sidebar-section .shell-sidebar-item-label")), ["Inicio", "Biblioteca", "Descubrir", "Seguimiento", "Estadísticas", "Descargas"]);
    await desk.locator(".shell-sidebar button", { hasText: "Descargas" }).click();
    assert.equal(await desk.locator(".page-toolbar h1").innerText(), "Descargas");
    assert.equal(await desk.locator(".section-tab").count(), 0);
  });
}

try {
  await Promise.all([desktop(), phone(), bare(), users()]);
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
