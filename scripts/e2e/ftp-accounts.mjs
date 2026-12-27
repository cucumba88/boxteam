#!/usr/bin/env node
// End-to-end check of several FTP accounts in web mode, against a mocked API
// (same harness as detail-versions.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/ftp-accounts.mjs [--dist dist] [--port 4421] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed.
//
// Two accounts share the library: one film is on both (at the very same
// path), one only on each. The «Cuenta» chips narrow the grid before titles
// are grouped, survive a reload and disappear with a single account.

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
const port = Number(args.port ?? 4421);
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
const film = (id, account_id, tmdb_id, title, resolution, path) => ({
  id, account_id, tmdb_id, title, tmdb_title: title, year: 2024, resolution,
  tmdb_type: "movie", media_type: "movie", codec: "x265", release_type: "WEB-DL",
  tmdb_poster: `/${tmdb_id}.png`, ftp_path: path, filename: path.split("/").pop(), size_bytes: 8e9,
  indexed_at: `2026-01-0${(id % 9) + 1}`,
});
const show = (id, account_id) => ({
  id, account_id, tmdb_id: 900, title: "Faro Norte", tmdb_title: "Faro Norte", year: 2023, resolution: "1080p",
  tmdb_type: "tv", media_type: "tv", season: 1, episode: 1, codec: "x264", release_type: "WEB-DL",
  tmdb_poster: "/900.png", ftp_path: "/Series/Faro Norte T01/Faro.Norte.S01E01.1080p.mkv",
  filename: "Faro.Norte.S01E01.1080p.mkv", size_bytes: 2e9, indexed_at: "2026-01-02",
});
const BOTH = "/Films/La.Marea.2024.1080p.WEB-DL.mkv";
let media = [
  film(1, 1, 100, "La Marea", "1080p", BOTH),
  film(2, 2, 100, "La Marea", "1080p", BOTH),
  film(3, 2, 100, "La Marea", "2160p", "/Films/La.Marea.2024.2160p.WEB-DL.mkv"),
  film(4, 1, 200, "Solo Principal", "1080p", "/Films/Solo.Principal.mkv"),
  film(5, 2, 300, "Solo Casa", "2160p", "/Films/Solo.Casa.mkv"),
  show(6, 1),
  show(7, 2),
];
const full = (id, name, color, more) => ({
  id, name, color, host: `ftp${id}.example.invalid`, port: 21, user: "usuario", pass: "••••••••", root: "/",
  tls: true, tls_accept_invalid_certs: false, folder_types: "{}", count_peticiones: id === 1,
  notify_telegram: id === 1, allow_uploads: true, is_default: id === 1,
  last_indexed_at: "2026-01-05T10:00:00Z", last_error: null, peticiones_url: "", telegram_chat_id: "", telegram_bot_token: "", ...more,
});
let accounts = [full(1, "Principal", "violet", { folder_types: JSON.stringify({ "Peliculas UHDRemux 2160p": "movie", "Series HD 1080p": "tv", "Peliculas y Series mas antiguas": "mixed" }) }), full(2, "Casa", "teal")];
const saved = [];
const queued = [];
const probed = [];
const folderTests = [];
const settingsSaved = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp1.example.invalid", ftp_root: "/", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { items: [], paused: false, queue_mode: false },
};

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (route) => {
  const hue = Number(/(\d+)\.png/.exec(route.request().url())?.[1] ?? 0) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 45% 45%)"/><stop offset="1" stop-color="hsl(${hue + 50} 50% 18%)"/></linearGradient></defs><rect width="200" height="300" fill="url(#g)"/></svg>`;
  return route.fulfill({ body: svg, contentType: "image/svg+xml" });
});
await page.route(/\/api\//, async (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json([]);
  if (path === "/api/ftp/accounts/names")
    return json(accounts.map(({ id, name, color, allow_uploads, is_default }) => ({ id, name, color, allow_uploads, is_default })));
  if (path === "/api/ftp/accounts" && request.method() === "GET") return json(accounts);
  if (path === "/api/ftp/accounts") {
    const body = request.postDataJSON();
    saved.push(body);
    accounts = body.id ? accounts.map((a) => (a.id === body.id ? body : a)) : [...accounts, { ...body, id: 3 }];
    return json(body.id || 3);
  }
  if (path.startsWith("/api/ftp/accounts/")) {
    const id = Number(path.split("/").pop());
    accounts = accounts.filter((a) => a.id !== id);
    media = media.filter((m) => m.account_id !== id);
    return json(1);
  }
  if (path === "/api/ftp/permissions") {
    probed.push(new URL(request.url()).searchParams.get("account_id"));
    return json({ connected: true, tls: true, can_list: true, can_create_dirs: true, can_upload: true, can_download: true, can_delete: false, error: null, checked_at: "2026-01-05T10:00:00Z" });
  }
  if (path === "/api/settings" && request.method() === "PUT") {
    settingsSaved.push(request.postDataJSON());
    return json({ ok: true });
  }
  if (path === "/api/settings") {
    const { host, port, user, pass, root, tls, folder_types } = accounts.find((a) => a.id === 1);
    return json({ ...STATIC[path], ftp_host: host, ftp_port: port, ftp_user: user, ftp_pass: pass, ftp_root: root, ftp_tls: tls, folder_types });
  }
  if (path === "/api/ftp/root-dirs") {
    folderTests.push(request.postDataJSON());
    return json(["Peliculas", "Series HD", "Copias"]);
  }
  if (path === "/api/downloads" && request.method() === "POST") {
    queued.push(request.postDataJSON());
    return json(queued.length);
  }
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const open = (path = "/") => page.goto(`http://127.0.0.1:${port}${path}`);
const cards = () => page.locator(".media-card").count();
const chip = (name) => page.getByRole("group", { name: "Cuenta" }).getByRole("button", { name, exact: true });
const cardOf = (title) => page.locator(".media-card", { hasText: title });

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 3).join("\n     ")}`);
    await shot(`FAIL-${name.slice(0, 20).replace(/\W+/g, "-")}`);
  }
};

await check("all accounts: one card per title, marked with its accounts", async () => {
  await open("/peliculas");
  await cardOf("La Marea").waitFor();
  assert.equal(await cards(), 3);
  const dots = (t) => cardOf(t).locator("[data-account-dots]").getAttribute("aria-label");
  assert.equal(await dots("La Marea"), "FTP: Principal, Casa");
  assert.equal(await dots("Solo Casa"), "FTP: Casa");
  await shot("01-todas");
});
await check("the account filter applies before grouping and is remembered", async () => {
  await chip("Principal").click();
  await cardOf("Solo Casa").waitFor({ state: "detached" });
  assert.equal(await cards(), 2);
  await shot("02-una-cuenta");
  await page.reload();
  await cardOf("Solo Principal").waitFor();
  assert.equal(await chip("Principal").getAttribute("aria-pressed"), "true");
  assert.equal(await cards(), 2);
  await chip("Todas").click();
  await cardOf("Solo Casa").waitFor();
});
await check("the detail page names the account of each version and downloads from it", async () => {
  await cardOf("La Marea").click();
  const rows = page.locator("[data-version-row]");
  await rows.nth(2).waitFor();
  const text = await rows.allInnerTexts();
  assert.match(text[0], /Casa[\s\S]*2160p/);
  assert.match(text[1], /Principal/); // same quality: the default account first
  assert.match(text[2], /Casa/);
  await shot("03-versiones");
  await rows.nth(2).getByRole("button", { name: /Descargar/ }).click();
  await page.waitForTimeout(300);
  assert.deepEqual([queued[0]?.account_id, queued[0]?.ftp_path], [2, BOTH]);
});
await check("a season on two accounts at the same path is two copies", async () => {
  await open("/series/900");
  await page.getByText("/Series/Faro Norte T01", { exact: true }).nth(1).waitFor();
  await shot("04-serie");
});
await check("settings: add an account", async () => {
  await open("/ajustes");
  await page.getByRole("button", { name: /^Conexión/ }).first().click();
  const add = page.getByRole("button", { name: "Añadir cuenta" });
  await add.scrollIntoViewIfNeeded();
  await shot("05-ajustes");
  await add.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre").fill("Amigo");
  await dialog.getByLabel("Host").fill("ftp3.example.invalid");
  await dialog.getByLabel("Usuario").fill("usuario");
  await dialog.getByLabel("Contraseña").fill("x");
  await dialog.getByRole("button", { name: /Probar conexión/ }).click();
  await dialog.getByText("Copias").waitFor();
  await shot("06-nueva-cuenta");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.locator('[data-ftp-account="3"]').waitFor();
  assert.equal(saved[0].name, "Amigo");
  assert.equal(saved[0].count_peticiones, false);
  assert.deepEqual(JSON.parse(saved[0].folder_types), { Peliculas: "movie", "Series HD": "tv" });
});
await check("settings: the main account is edited in the same place as the rest", async () => {
  for (const gone of ["Servidor FTP", "Tipos de carpeta"]) assert.equal(await page.getByRole("button", { name: gone }).count(), 0, gone);
  await page.getByRole("button", { name: "Editar Principal" }).click();
  const dialog = page.getByRole("dialog");
  const block = (name) => dialog.getByRole("button", { name: new RegExp(`^${name}`) });
  // Closed blocks say what they have, and permissions aren't tried until asked.
  await block("Conexión").getByText("usuario@ftp1.example.invalid:21 · cifrada").waitFor();
  await block("Carpetas").getByText("3 carpetas con tipo").waitFor();
  await block("Subidas").getByText("Permitidas · Por defecto · Avisa en Telegram").waitFor();
  await block("Peticiones").getByText("Sin peticiones").waitFor();
  assert.equal(await dialog.getByLabel("Host").count(), 0);
  assert.equal(probed.length, 0);
  await shot("11-editar-principal");
  for (const name of ["Carpetas", "Subidas", "Peticiones"]) {
    await block(name).click();
    await shot(`12-${name.toLowerCase()}`);
    await block(name).click();
  }
  await block("Permisos").click();
  await dialog.getByText("Se crea y se borra una carpeta temporal", { exact: false }).waitFor();
  assert.equal(probed.at(-1), "1");
  await shot("12-permisos");
  // Escape closes the editor, not Settings below it.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Editar Principal" }).click();
  await block("Conexión").click();
  assert.equal(await dialog.getByLabel("Host").inputValue(), "ftp1.example.invalid");
  await shot("12-conexion");
  await dialog.getByLabel("Host").fill("nuevo.example.invalid");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("usuario@nuevo.example.invalid").waitFor();
  // Saving another setting must not bring the old server back.
  await page.getByRole("button", { name: /^Descargas Controla/ }).click();
  await page.getByRole("spinbutton").first().fill("3");
  await page.getByRole("button", { name: /^Guardar/ }).first().click();
  await page.waitForTimeout(400);
  assert.equal(settingsSaved.at(-1)?.ftp_host, "nuevo.example.invalid");
});
await check("settings: changing host and port keeps the stored password", async () => {
  await page.getByRole("button", { name: "Editar Casa" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Conexión/ }).click();
  await dialog.getByLabel("Host").fill("mudanza.example.invalid");
  await dialog.getByLabel("Puerto").fill("2121");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await dialog.waitFor({ state: "detached" });
  // The server only finds the stored password if it knows which account it is.
  const { account_id, port: tested, pass } = folderTests.at(-1);
  assert.deepEqual([account_id, tested, pass], [2, 2121, full(2).pass]);
  assert.deepEqual([saved.at(-1).id, saved.at(-1).port, saved.at(-1).pass], [2, 2121, full(2).pass]);
});
await check("settings: removing an account asks first and drops its titles", async () => {
  await page.getByRole("button", { name: "Quitar Amigo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Quitar Amigo" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal(accounts.length, 3);
  for (const name of ["Amigo", "Casa"]) {
    await page.getByRole("button", { name: `Quitar ${name}` }).click();
    if (name === "Casa") await shot("07-quitar");
    await page.getByRole("alertdialog").getByRole("button", { name: "Quitar cuenta" }).click();
    await page.getByRole("alertdialog").waitFor({ state: "detached" });
  }
  assert.equal(await page.getByRole("button", { name: "Quitar Principal" }).count(), 0);
});
await check("with one account nothing about accounts shows", async () => {
  await open("/peliculas");
  await cardOf("La Marea").waitFor();
  assert.equal(await cards(), 2);
  assert.equal(await page.getByRole("group", { name: "Cuenta" }).count(), 0);
  assert.equal(await page.locator("[data-account-dots]").count(), 0);
});
await check("phone: the chips stay on one line", async () => {
  accounts = [full(1, "Principal", "violet"), full(2, "Casa", "teal"), full(3, "Servidor de la oficina", "orange")];
  await page.setViewportSize({ width: 390, height: 844 });
  await open("/peliculas");
  await cardOf("La Marea").waitFor();
  const box = await page.getByRole("group", { name: "Cuenta" }).boundingBox();
  assert.ok(box.height < 50 && box.x + box.width <= 390, JSON.stringify(box));
  await shot("08-movil");
});
await check("phone: the account editor fits", async () => {
  await open("/ajustes");
  await page.getByRole("button", { name: /^Conexión/ }).first().click();
  await page.getByRole("button", { name: "Editar Casa" }).click();
  const dialog = page.getByRole("dialog");
  await shot("13-movil-bloques");
  await dialog.getByRole("button", { name: /^Conexión/ }).click();
  await shot("14-movil-conexion");
  const [inner, outer] = await dialog.evaluate((el) => [Math.max(...[...el.querySelectorAll("*")].map((x) => x.getBoundingClientRect().right)), innerWidth]);
  assert.ok(inner <= outer, `${inner} > ${outer}`);
});
await check("desktop: uploads go to the picked account; read-only ones aren't offered", async () => {
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  desktop.setDefaultTimeout(5000);
  desktop.on("pageerror", (e) => pageErrors.push(e.message));
  await desktop.addInitScript((list) => {
    localStorage.setItem("boxteam.welcome.v1", "1");
    const calls = (window.__tauriCalls = []);
    const name = "Faro Norte (2026) 1080p WEB-DL.mkv";
    const cfg = { ftp_host: "ftp.example.invalid", ftp_root: "/", tmdb_api_key: "x", default_language: "es", folder_types: "{}" };
    const answers = {
      list_peticiones_accounts: [], get_plex_account: { connected: false }, list_plex_titles: [], get_notices: { unread: 0, notices: [], off: [] }, has_config: true, get_config: cfg, get_all_media: [], get_watchlist: [], get_downloads: [], get_quality_profiles: [],
      get_uploads: { paused: false, queue_mode: false, items: [] }, list_ftp_accounts: list,
      "plugin:app|version": "0.0.0-e2e", "plugin:dialog|open": [`/Users/e2e/${name}`], check_ffprobe: "/x",
      analyze_local_file: { resolution: "1080p", codec: "AVC", audio_tracks: [], languages: [], hdr: null, size_bytes: 1, subtitle_tracks: [] },
      search_tmdb: [], queue_upload: 1,
    };
    let cb = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      transformCallback: (fn) => ((window[`_${++cb}`] = fn), cb),
      convertFileSrc: (p) => p,
      invoke: async (cmd, a = {}) => {
        calls.push([cmd, a]);
        if (cmd.startsWith("plugin:event|")) return cb++;
        if (cmd === "check_ftp_write_permission") return a.accountId !== 3;
        if (cmd === "suggest_upload_destination")
          return {
            dest: `/Cuenta${a.accountId}/Peliculas`, media_type: "movie", detected_title: "Faro Norte", detected_languages: [],
            movie_dest: `/Cuenta${a.accountId}/Peliculas`, tv_dest: "", tv_category_dest: "", folder_options: [],
          };
        return cmd in answers ? answers[cmd] : null;
      },
    };
  }, accounts);
  await desktop.goto(`http://127.0.0.1:${port}/`);
  await desktop.getByRole("button", { name: /^Transferencias/ }).first().click();
  await desktop.locator(".section-tab", { hasText: "Subidas" }).click();
  await desktop.getByRole("button", { name: "Subir archivos" }).first().click();
  await desktop.getByText("Archivos de vídeo").click();
  const picker = desktop.getByRole("group", { name: "Subir a" });
  assert.deepEqual(await picker.getByRole("button").allInnerTexts(), ["Principal", "Casa"]);
  assert.equal(await picker.getByRole("button", { name: "Principal" }).getAttribute("aria-pressed"), "true");
  await picker.getByRole("button", { name: "Casa" }).click();
  if (shots) await desktop.screenshot({ path: join(shots, "09-subida.png") });
  await desktop.getByRole("button", { name: "Siguiente" }).click();
  await desktop.getByRole("button", { name: "Añadir a la cola" }).click();
  await desktop.waitForFunction(() => window.__tauriCalls.some(([c]) => c === "queue_upload"));
  const sent = await desktop.evaluate(() => window.__tauriCalls.find(([c]) => c === "queue_upload")[1]);
  assert.equal(sent.accountId, 2);
  assert.match(sent.ftpDestPath, /^\/Cuenta2\//);
  await desktop.close();
});
await check("no page errors", async () => assert.deepEqual(pageErrors, []));

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
