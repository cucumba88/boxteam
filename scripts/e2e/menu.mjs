#!/usr/bin/env node
// End-to-end checks of the welcome and Ajustes › Menú in web mode,
// on a desktop and a phone-sized screen, against a mocked API.
//
// Usage:
//   npm run build
//   node scripts/e2e/menu.mjs [--dist dist] [--port 4431] [--shots <dir>]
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
const port = Number(args.port ?? 4431);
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
    id: i + 1,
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

const pageErrors = [];
const open = async (options, welcome = false) => {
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
    const body = path === "/api/media" ? media : path === "/api/media/badges" ? {} : (STATIC[path] ?? []);
    return route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  });
  await page.addInitScript((skip) => {
    localStorage.setItem("boxteam_web_token", "e2e");
    if (skip) localStorage.setItem("boxteam.welcome.v1", "1");
  }, !welcome);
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
const openMenuSettings = async (page) => {
  const header = page.getByRole("button", { name: /^Menú Qué/ });
  await header.click();
  await page.locator(".menu-editor").waitFor();
  await header.scrollIntoViewIfNeeded();
};
const mode = (page, name) => page.locator(".menu-editor-modes").getByRole("button", { name }).click();

try {
  // ── Desktop ──
  const desk = await open({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  const entries = () => desk.locator(".shell-sidebar-nav .shell-sidebar-item-label").allTextContents();
  const lit = () => desk.locator('.shell-sidebar-nav [aria-current="page"] .shell-sidebar-item-label').allTextContents();
  const entry = (name) => desk.locator(".shell-sidebar-nav").getByRole("button", { name, exact: false }).first();
  const settings = () => desk.locator(".shell-sidebar-footer").getByRole("button", { name: "Ajustes" }).click();

  await check("without touching anything the menu is the short one", async () => {
    assert.deepEqual(await entries(), ["Inicio", "Biblioteca", "Descubrir", "Peticiones", "Listas", "Estadísticas", "Seguimiento", "Descargas"]);
  });
  await settings();
  await openMenuSettings(desk);
  await shot(desk, "desktop-compact");
  await check("says why there are no uploads", async () => {
    await desk.locator(".menu-editor").getByText("Subidas:").waitFor();
  });
  await mode(desk, "Completo");
  await check("full: every section, and the library page without tabs", async () => {
    assert.deepEqual(await entries(), ["Inicio", "Biblioteca", "Películas", "Películas clásicas", "Series", "Series clásicas", "Documentales", "Descubrir", "Peticiones", "Listas", "Estadísticas", "Seguimiento", "Descargas"]);
    await shot(desk, "desktop-full-settings");
    await entry("Películas").click();
    await desk.locator(".page-toolbar h1", { hasText: "Películas" }).waitFor();
    assert.deepEqual(await lit(), ["Películas"]);
    assert.equal(await desk.locator(".page-toolbar .section-tab").count(), 0);
    await desk.locator(".page-toolbar").getByRole("button", { name: "Seleccionar varios" }).waitFor();
    await shot(desk, "desktop-full");
  });
  await check("full: a small window scrolls the sections and keeps Ajustes in sight", async () => {
    await desk.setViewportSize({ width: 1000, height: 480 });
    const box = await desk.locator(".shell-sidebar-footer").boundingBox();
    assert.ok(box.y + box.height <= 480, "footer cut off");
    assert.ok(await desk.locator(".shell-sidebar-nav").evaluate((el) => el.scrollHeight > el.clientHeight));
    await shot(desk, "desktop-full-small");
    await desk.setViewportSize({ width: 1280, height: 860 });
  });
  await settings();
  await openMenuSettings(desk);
  await mode(desk, "A mi gusto");
  await check("custom starts from the menu on screen", async () => {
    assert.equal((await entries()).length, 13);
  });
  await check("what is taken out goes to «Más»; a kind, to Biblioteca", async () => {
    for (const name of ["Listas", "Estadísticas", "Series clásicas"]) await desk.getByRole("switch", { name: `Mostrar ${name} en el menú` }).click();
    assert.deepEqual(await entries(), ["Inicio", "Biblioteca", "Películas", "Películas clásicas", "Series", "Documentales", "Descubrir", "Peticiones", "Seguimiento", "Descargas", "Más"]);
  });
  await check("the arrows sort, and keep the focus", async () => {
    const up = desk.getByRole("button", { name: "Subir Descargas" });
    await up.focus();
    for (let i = 0; i < 3; i++) {
      await desk.keyboard.press("Enter");
      await desk.waitForTimeout(80);
    }
    assert.equal(await desk.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Subir Descargas");
    const now = await entries();
    assert.ok(now.indexOf("Descargas") < now.indexOf("Seguimiento"), now.join());
    await shot(desk, "desktop-custom-settings");
  });
  await check("«Más» unfolds and opens its sections", async () => {
    await entry("Más").click();
    await entry("Estadísticas").click();
    assert.deepEqual(await lit(), ["Estadísticas"]);
    await shot(desk, "desktop-custom-more");
    await entry("Más").click();
    assert.deepEqual(await lit(), ["Más"]);
  });
  await check("the library keeps its tabs while one kind is not in the menu", async () => {
    await entry("Biblioteca").click();
    await desk.locator(".page-toolbar").getByRole("button", { name: /Series clásicas/ }).click();
    assert.deepEqual(await lit(), ["Biblioteca"]);
    await shot(desk, "desktop-custom-library");
  });
  await check("it is remembered", async () => {
    const before = await entries();
    await desk.reload();
    await desk.locator(".shell-sidebar-nav").waitFor();
    await desk.waitForTimeout(500);
    assert.deepEqual(await entries(), before);
  });

  // ── Phone ──
  const phone = await open({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const bar = () => phone.locator(".mobile-tabbar-item > span:not(.mobile-tabbar-count)").allTextContents();
  const more = () => phone.locator(".mobile-tabbar button").last().click();
  const rows = () => phone.locator(".more-sheet-row .more-sheet-label").allTextContents();
  const lightBar = () => phone.locator('.mobile-tabbar-item[aria-current="page"] > span:first-of-type').allTextContents();

  await check("phone: the usual bar and «Más»", async () => {
    assert.deepEqual(await bar(), ["Biblioteca", "Descubrir", "Peticiones", "Descargas", "Más"]);
    await more();
    assert.ok(!(await rows()).includes("Películas"));
    await phone.locator(".more-sheet").getByRole("button", { name: "Ajustes" }).click();
    await openMenuSettings(phone);
  });
  await mode(phone, "Completo");
  await shot(phone, "phone-full-settings");
  await check("phone, full: everything in «Más»", async () => {
    await more();
    const all = await rows();
    for (const name of ["Películas", "Series clásicas", "Seguimiento", "Listas", "Estadísticas"]) assert.ok(all.includes(name), name);
    await shot(phone, "phone-full-more");
    await phone.locator(".more-sheet").getByRole("button", { name: "Películas", exact: false }).first().click();
    assert.deepEqual(await lightBar(), ["Biblioteca"]);
  });
  await more();
  await phone.locator(".more-sheet").getByRole("button", { name: "Ajustes" }).click();
  await openMenuSettings(phone);
  await mode(phone, "A mi gusto");
  await check("phone, custom: the first four are the bar", async () => {
    await phone.getByRole("button", { name: "Subir Seguimiento" }).click();
    await phone.getByRole("button", { name: "Subir Seguimiento" }).click();
    assert.deepEqual(await bar(), ["Biblioteca", "Descubrir", "Peticiones", "Seguimiento", "Más"]);
    for (let i = 0; i < 12 && !(await bar()).includes("P. clásicas"); i++) await phone.getByRole("button", { name: "Subir Películas clásicas" }).click();
    assert.equal((await bar())[3], "P. clásicas");
    const small = await phone.locator(".menu-editor-move").evaluateAll((all) => all.filter((el) => el.offsetWidth < 44 || el.offsetHeight < 44).length);
    assert.equal(small, 0, "arrows under 44px");
    const cut = await phone.locator(".mobile-tabbar-item > span").evaluateAll((all) => all.filter((el) => el.scrollWidth > el.parentElement.clientWidth || el.offsetHeight > 20).map((el) => el.textContent));
    assert.deepEqual(cut, []);
    await shot(phone, "phone-custom-settings");
  });
  // ── Welcome ──
  const next = (page) => page.locator(".welcome footer .ui-btn--primary").click();
  const hello = await open({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 }, true);
  const items = () => hello.locator(".shell-sidebar > .shell-sidebar-nav .shell-sidebar-item-label").allTextContents();
  await check("welcome: «Ahora no» leaves everything as it was, for good", async () => {
    await hello.locator(".welcome").waitFor();
    const before = await items();
    await shot(hello, "welcome-desktop-menu");
    // The previews are the real menu: level, with icons, Biblioteca lit.
    const previews = await hello.locator(".welcome-mode .preview").evaluateAll((all) =>
      all.map((el) => ({
        top: Math.round(el.getBoundingClientRect().top),
        icons: el.querySelectorAll(".shell-sidebar-item svg").length > 5,
        lit: el.querySelector(".shell-sidebar-item.active")?.textContent.startsWith("Biblioteca"),
      })),
    );
    assert.equal(previews.length, 3);
    assert.ok(previews.every((p) => p.icons && p.lit && p.top === previews[0].top), JSON.stringify(previews));
    await hello.locator(".welcome-mode", { hasText: "Completo" }).click();
    assert.equal((await items()).length, 13);
    await next(hello);
    await hello.locator(".welcome-mode", { hasText: "Inicio" }).click();
    await next(hello);
    await hello.getByLabel("Orden por defecto").selectOption("title-asc");
    await next(hello);
    await hello.getByRole("button", { name: "Grandes" }).click();
    await next(hello);
    await hello.getByRole("switch", { name: "Mostrar tráilers" }).click();
    await hello.getByRole("button", { name: "Rosa" }).click();
    for (let i = 0; i < 4; i += 1) await hello.locator(".welcome footer").getByRole("button", { name: "Atrás" }).click();
    await hello.getByRole("button", { name: "Ahora no" }).click();
    const kept = await hello.evaluate(() => JSON.parse(localStorage.getItem("boxteam.prefs.v1")));
    assert.deepEqual([kept.defaultTab, kept.defaultSort.all, kept.showTrailers, kept.posterSize, kept.accent], ["all", "added-desc", true, "medium", "violet"]);
    assert.deepEqual(await items(), before);
    // Closing goes back in the history: let it end before loading again.
    await hello.waitForTimeout(400);
    await hello.reload();
    await hello.waitForSelector("[data-alpha] img");
    await hello.waitForTimeout(600);
    assert.equal(await hello.locator(".welcome").count(), 0);
  });
  await check("welcome: again from Ajustes, custom adds a step, and all is kept", async () => {
    await hello.locator(".shell-sidebar-footer").getByRole("button", { name: "Ajustes" }).click();
    await openMenuSettings(hello);
    await hello.getByRole("button", { name: "Abrir el asistente" }).click();
    await hello.locator(".welcome-mode", { hasText: "A mi gusto" }).click();
    await next(hello);
    await hello.getByText("Paso 2 de 8").waitFor();
    await hello.locator(".welcome").getByRole("switch", { name: "Mostrar Listas en el menú" }).click();
    await shot(hello, "welcome-desktop-order");
    await next(hello);
    const box = hello.locator(".welcome");
    await box.locator(".welcome-mode", { hasText: "Inicio" }).click();
    await box.getByText("Qué sale en Inicio").click();
    await box.getByRole("switch", { name: "Mostrar Para ti en Inicio" }).click();
    await hello.locator(".welcome-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(hello, "welcome-desktop-start");
    await box.getByLabel("O empezar en otra sección").selectOption("discover");
    await next(hello);
    await box.getByLabel("Orden por defecto").selectOption("title-asc");
    await box.getByRole("group", { name: "Vista de Biblioteca" }).getByText("Archivos").click();
    await box.getByRole("group", { name: "Vista de Series" }).getByText("Episodios").click();
    await box.getByText("Un orden distinto en cada sección").click();
    await box.locator("details label").filter({ has: hello.getByText("Series", { exact: true }) }).locator("select").selectOption("year-desc");
    const boxes = await hello.locator(".pf-each select").evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map(({ top, bottom, left }) => ({ top, bottom, left })));
    assert.ok(boxes.every((a) => boxes.every((b) => a === b || a.left !== b.left || Math.abs(a.top - b.top) > a.bottom - a.top + 10)), "the lists stick together");
    await hello.locator(".welcome-body").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot(hello, "welcome-desktop-sorts");
    await hello.locator(".welcome summary").click();
    await shot(hello, "welcome-desktop-library");
    await next(hello);
    await box.getByRole("button", { name: "Grandes" }).click();
    await box.getByRole("group", { name: "Debajo del póster" }).getByText("Nota").click();
    await box.getByRole("switch", { name: "Marcar pósters 4K" }).click();
    await shot(hello, "welcome-desktop-posters");
    await next(hello);
    await box.getByRole("button", { name: "English" }).click();
    await box.getByText("Step 6 of 8").waitFor();
    await box.getByRole("button", { name: "Español" }).click();
    await box.getByRole("button", { name: "Claro" }).click();
    await box.getByRole("button", { name: "Turquesa" }).click();
    await box.getByRole("switch", { name: "Mostrar tráilers" }).click();
    await shot(hello, "welcome-desktop-look");
    await next(hello);
    await box.getByRole("button", { name: "Terror" }).click();
    await box.getByRole("button", { name: "Netflix" }).click();
    await shot(hello, "welcome-desktop-tastes");
    await next(hello);
    await shot(hello, "welcome-desktop-exclude");
    await next(hello);
    assert.equal(await hello.locator(".welcome").count(), 0);
    assert.ok((await items()).includes("Más"));
    assert.equal(await hello.evaluate(() => document.documentElement.dataset.theme), "light");
    const saved = await hello.evaluate(() => ({
      ...JSON.parse(localStorage.getItem("boxteam.prefs.v1")),
      all: localStorage.getItem("boxteam-all-view"),
      mark4k: localStorage.getItem("boxteam_mark_4k_posters"),
    }));
    assert.deepEqual(
      [saved.defaultTab, saved.defaultSort.all, saved.defaultSort.tv, saved.defaultTvView, saved.showTrailers, saved.all, saved.mark4k],
      ["discover", "title-asc", "year-desc", "episodes", false, "files", "0"],
    );
    assert.deepEqual(
      [saved.posterSize, saved.posterInfo, saved.accent, saved.tastes],
      ["large", { title: true, year: true, rating: false, extra: true }, "teal", { genres: [27], platforms: [8] }],
    );
    assert.equal(await hello.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()), "#0f766e");
  });
  await check("posters: big ones, without the rating", async () => {
    await hello.locator(".shell-sidebar-nav").getByRole("button", { name: "Biblioteca" }).first().click();
    const card = hello.locator("[data-alpha]").first();
    await card.locator("img").first().waitFor();
    assert.ok((await card.boundingBox()).width >= 230);
    assert.ok(!(await card.textContent()).includes("7.0"));
    await shot(hello, "posters-large");
  });
  await check("posters: only the cover, and small", async () => {
    await hello.evaluate(() => {
      const prefs = JSON.parse(localStorage.getItem("boxteam.prefs.v1"));
      localStorage.setItem("boxteam.prefs.v1", JSON.stringify({ ...prefs, posterSize: "small", posterInfo: { title: false, year: false, rating: false, extra: false } }));
    });
    await hello.reload();
    await hello.locator(".shell-sidebar-nav").getByRole("button", { name: "Biblioteca" }).first().click();
    const card = hello.locator("[data-alpha]").first();
    await card.locator("img").first().waitFor();
    const box = await card.boundingBox();
    assert.ok(box.width < 150 && Math.abs(box.height - box.width * 1.5) < 4, JSON.stringify(box));
    await shot(hello, "posters-small");
  });
  await check("Descubrir starts with their tastes", async () => {
    await hello.goto(`http://localhost:${port}/descubrir`);
    const first = hello.locator("[data-discover-card]").first();
    await first.waitFor();
    assert.equal(await first.getAttribute("data-discover-card"), "movie:3");
    assert.equal(await hello.locator("[data-platform-chip]").nth(1).getAttribute("data-platform-chip"), "8");
    await shot(hello, "discover-tastes");
  });
  const pocket = await open({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
  await check("welcome, phone: fits, and back goes step by step", async () => {
    await pocket.locator(".welcome").waitFor();
    await shot(pocket, "welcome-phone-menu");
    const inside = () => pocket.locator(".welcome footer").evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
    assert.ok(await inside());
    await pocket.locator(".welcome-mode", { hasText: "A mi gusto" }).click();
    await next(pocket);
    assert.ok(await inside());
    await shot(pocket, "welcome-phone-order");
    await next(pocket);
    await shot(pocket, "welcome-phone-start");
    assert.ok(await inside());
    await next(pocket);
    await shot(pocket, "welcome-phone-library");
    assert.ok(await inside());
    await next(pocket);
    await shot(pocket, "welcome-phone-posters");
    assert.ok(await inside());
    await next(pocket);
    await shot(pocket, "welcome-phone-look");
    await next(pocket);
    await shot(pocket, "welcome-phone-tastes");
    assert.ok(await inside());
    await next(pocket);
    await shot(pocket, "welcome-phone-exclude");
    assert.ok(await inside());
    for (const step of [7, 6, 5, 4, 3, 2, 1].map((n) => `Paso ${n} de 8`)) {
      await pocket.goBack();
      await pocket.getByText(step).waitFor();
      await pocket.waitForTimeout(100);
    }
    await pocket.goBack();
    await pocket.locator(".welcome").waitFor({ state: "detached" });
    await pocket.waitForSelector("[data-alpha] img");
  });
  await check("phone: four small posters per row, or two big ones", async () => {
    for (const [size, perRow] of [["small", 4], ["large", 2]]) {
      await pocket.evaluate((posterSize) => {
        localStorage.setItem("boxteam.welcome.v1", "1");
        localStorage.setItem("boxteam.prefs.v1", JSON.stringify({ posterSize }));
      }, size);
      await pocket.reload();
      await pocket.waitForSelector("[data-alpha] img");
      const tops = await pocket.locator("[data-alpha]").evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)));
      assert.equal(tops.filter((top) => top === tops[0]).length, perRow);
      await shot(pocket, `phone-posters-${size}`);
    }
  });
  await check("Ajustes › Apariencia has colour and posters", async () => {
    await hello.locator(".shell-sidebar-footer").getByRole("button", { name: "Ajustes" }).click();
    await hello.getByRole("button", { name: /^Apariencia Tema/ }).click();
    await hello.locator(".pf-colors").getByRole("button", { name: "Naranja" }).click();
    await hello.getByRole("button", { name: "Medianos" }).click();
    await shot(hello, "settings-look");
    await hello.getByRole("button", { name: /^Preferencias/ }).last().click();
    await hello.locator("#settings-field-1").scrollIntoViewIfNeeded();
    await shot(hello, "settings-prefs");
    assert.equal(await hello.evaluate(() => document.documentElement.dataset.accent), "orange");
  });
  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
