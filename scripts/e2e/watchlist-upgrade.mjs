#!/usr/bin/env node
// Checks the "upgrade existing downloads" option of a quality profile: off by
// default, saved from Settings, and explained in the followed title. Mocked
// API and made-up titles. The rule itself is tested in Rust
// (watchlist_quality.rs and commands.rs).
//
// Usage: npm run build && node scripts/e2e/watchlist-upgrade.mjs [--width 390] [--shots <dir>]
// BOXTEAM_E2E_BROWSER=<path> runs it with another Chromium.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
const width = Number(arg("width") ?? 1280);
const mobile = width < 768;
const shots = arg("shots") ? resolve(arg("shots")) : null;
if (shots) mkdirSync(shots, { recursive: true });

const dist = resolve("dist");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  let file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || path.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, r));

const profile = { id: 1, name: "WEB-DL 1080p", min_resolution: "1080P", preferred_resolution: null, prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: '["WEB-DL"]', is_builtin: false, created_at: "2026-01-01" };
const show = { id: 1, user_id: 0, tmdb_id: 501, tmdb_type: "tv", title: "El Faro del Norte", overview: "Serie inventada para esta prueba.", year: 2026, scope: "all", auto_download: 1, profile_id: 1, added_at: "2026-01-01", library_count: 3, library_status: "available" };
const file = (episode, resolution, downloaded) => ({ season: 1, episode, resolution, downloaded, filename: `El Faro del Norte S01E0${episode} ${resolution}.mkv`, ftp_path: `/tv/${episode}-${resolution}` });
const coverage = [file(1, "1080P", false), file(1, "2160P", true), file(2, "1080P", true)];
const seasons = [{ season_number: 1, name: "Temporada 1", air_date: "2026-01-01", episode_count: 3, episodes: [1, 2, 3].map((n) => ({ episode_number: n, name: `Episodio ${n}`, air_date: "2026-01-01" })) }];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/watchlist": [show],
  "/api/quality-profiles": [profile],
};

const browser = await chromium.launch(process.env.BOXTEAM_E2E_BROWSER ? { executablePath: process.env.BOXTEAM_E2E_BROWSER } : {});
const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route(/\/api\//, (route) => {
  const path = new URL(route.request().url()).pathname;
  if (path === "/api/quality-profiles/1" && route.request().method() === "PUT") {
    Object.assign(profile, route.request().postDataJSON());
    return route.fulfill({ body: '{"ok":true}', contentType: "application/json" });
  }
  const body = path.endsWith("/coverage") ? coverage : path.endsWith("/seasons") ? seasons : STATIC[path] ?? [];
  return route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
});
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));
const suffix = mobile ? "-movil" : "";

const base = `http://localhost:${server.address().port}`;
const UPGRADES = "sustituye a la anterior";

/** Opens the followed title and returns its auto-download explanation. */
async function followedHint() {
  await page.goto(`${base}/watchlist/501`);
  const hint = page.getByText("Baja una sola versión de cada episodio o película", { exact: false });
  await hint.waitFor();
  await page.getByText("Episodio 1").waitFor();
  await page.getByRole("combobox").filter({ hasText: profile.name }).first().waitFor();
  await hint.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = await hint.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, "the hint fits the screen");
  return hint;
}

try {
  assert.ok(!(await (await followedHint()).innerText()).includes(UPGRADES), "off: no mention of upgrades");
  console.log("ok   without the option, the title only promises one version");

  await page.goto(`${base}/ajustes`);
  await page.locator(".settings-overlay").getByRole("button", { name: /^Biblioteca/ }).first().click();
  await page.getByRole("button", { name: /^Perfiles de calidad/ }).last().click();
  await page.getByRole("button", { name: "Editar", exact: true }).first().click();
  const option = page.getByRole("switch", { name: "Mejorar lo ya descargado" });
  assert.equal(await option.getAttribute("aria-checked"), "false", "off by default");
  await option.click();
  await option.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const right = await option.evaluate((el) => el.closest("section[data-settings-group]").getBoundingClientRect().right);
  assert.ok(right <= width, "the profile editor fits the screen");
  await page.waitForTimeout(300); // the switch slides
  if (shots) await page.screenshot({ path: join(shots, `02-perfil${suffix}.png`) });
  await page.getByRole("button", { name: "Guardar", exact: true }).last().click();
  await option.waitFor({ state: "detached" });
  assert.equal(profile.allow_upgrades, true, "saved with the profile");
  console.log("ok   the option is off by default and saved with the profile");

  const hint = await followedHint();
  await page.getByText(UPGRADES, { exact: false }).waitFor();
  assert.ok((await hint.innerText()).includes(UPGRADES));
  if (shots) await page.screenshot({ path: join(shots, `01-seguimiento${suffix}.png`) });
  console.log("ok   with the option, the title explains the replacement");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
