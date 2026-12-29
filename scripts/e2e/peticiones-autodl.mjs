#!/usr/bin/env node
// Peticiones auto-download in web mode against a mocked API (same harness
// as peticiones.mjs): the card dialog (quality profile, change, turn off),
// the ask modal switch with its profile (remembered as the default for the
// next request), the create-your-first-profile form when there is none, and
// no switch on rejected requests.
//
// Usage:
//   npm run build
//   node scripts/e2e/peticiones-autodl.mjs [--dist dist] [--port 4425] [--width 1440] [--shots <dir>] [--before]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install (playwright or playwright-core; PW_CHROME = browser binary). Exits non-zero if any check failed. `--before` only takes
// screenshots (for a build without the feature).
//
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
const port = Number(args.port ?? 4425);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const before = args.before === true;
const dist = resolve(args.dist ?? "dist");
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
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
const DAY = 86400;
const t0 = Math.floor(Date.now() / 1000);
const req = (id, media_type, title, year, season, status, by, daysAgo, votes, voted, extra = {}) => ({
  id, account_id: 1, media_type, tmdb_id: 1000 + id, season, title, year, poster_path: `/p${id}.jpg`, status,
  reject_reason: null, created_by: by, created_at: t0 - daysAgo * DAY, updated_at: t0, votes, voted_by_me: voted,
  admin_note: null, admin_note_at: null, uploaded_at: null, ...extra,
});
let requests = [
  req(1, "movie", "Dune: Parte dos", 2024, null, "pending", "laura", 12, 3, true),
  req(2, "tv", "Juego de tronos", 2011, 4, "accepted", "javi", 30, 2, false),
  req(3, "movie", "Oppenheimer", 2023, null, "rejected", "marta", 2, 1, false, { reject_reason: "Ya está en la biblioteca" }),
];
let autodl = before ? [] : [{ account_id: 1, peticion_id: 2, profile_id: 1 }];
const puts = [];
const noProfiles = args["no-profiles"] === true;
let profiles = noProfiles
  ? []
  : [
      { id: 1, name: "Cualquiera", prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]" },
      { id: 2, name: "4K HDR", preferred_resolution: "2160P", prefer_hdr: true, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]" },
    ];
const created = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", peticiones_url: "https://peticiones.example.invalid" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/peticiones/account": { server_url: "https://peticiones.example.invalid", connected: true, username: "pablo", role: "user" },
  "/api/peticiones/accounts": [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "pablo", role: "user" }],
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
const posters = ["#5b4bd6", "#c8932a", "#3db07e", "#e05555", "#0ea5e9"];
await page.route("**/image.tmdb.org/**", (route) => {
  const n = Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${posters[(n - 1) % 5]}"/><stop offset="1" stop-color="#111"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/></svg>`;
  return route.fulfill({ body: svg, contentType: "image/svg+xml" });
});
await page.route(/\/api\//, (route) => {
  const r = route.request();
  const url = new URL(r.url());
  const path = url.pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/peticiones" && r.method() === "GET") return json(requests);
  if (path === "/api/peticiones" && r.method() === "POST") {
    const b = r.postDataJSON();
    const created = req(4, b.media_type, "Del revés 2", 2024, b.season, "pending", "pablo", 0, 1, true, { tmdb_id: b.tmdb_id });
    requests = [...requests, created];
    return json({ outcome: "created", request: created });
  }
  if (path === "/api/peticiones/autodl") return json(autodl);
  const m = /^\/api\/peticiones\/(\d+)\/autodl$/.exec(path);
  if (m && r.method() === "PUT") {
    const id = Number(m[1]);
    const b = r.postDataJSON();
    puts.push({ id, ...b });
    autodl = autodl.filter((x) => x.peticion_id !== id);
    if (b.enabled) autodl.push({ account_id: 1, peticion_id: id, profile_id: b.profile_id ?? 1 });
    return json({ ok: true });
  }
  if (path === "/api/quality-profiles" && r.method() === "GET") return json(profiles);
  if (path === "/api/quality-profiles" && r.method() === "POST") {
    const b = r.postDataJSON();
    const p = { id: 7, prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]", ...b };
    created.push(b.name);
    profiles = [...profiles, p];
    return json(p);
  }
  if (path === "/api/tmdb/search") {
    return json([{ id: 1022789, title: "Del revés 2", release_date: "2024-06-12", poster_path: "/p4.jpg", vote_average: 7.6, media_type: "movie" }]);
  }
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

let failed = false;
const check = async (name, fn) => {
  if (before) return;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
  }
};
const suffix = mobile ? "-mobile" : "";
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`), ...opts });
};
const card = (title) => page.locator("article.media-card", { hasText: title });
// The bolt a card offers where there is a pointer; by touch it is in the details (peticiones.mjs).
const autoBtn = (title) => card(title).locator(".peticion-auto");

try {
  await page.goto(`http://localhost:${port}/peticiones`);
  await page.getByText("Dune: Parte dos").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot("01-tarjetas");

  const dialog = page.getByRole("dialog");
  if (noProfiles) {
    await check("with no profile, turning it on asks to create one first", async () => {
      await autoBtn("Dune: Parte dos").click();
      await dialog.getByText("Crea tu primer perfil de calidad").waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Activar" }).isDisabled(), true);
      await shot("05-sin-perfil");
      await dialog.locator("input").first().fill("Mi perfil");
      await dialog.getByRole("button", { name: "Crear perfil" }).click();
      await dialog.getByLabel("Perfil de calidad", { exact: true }).waitFor();
      assert.deepEqual(created, ["Mi perfil"]);
      assert.equal(await dialog.getByLabel("Perfil de calidad", { exact: true }).inputValue(), "7");
      await shot("06-perfil-creado");
      await dialog.getByRole("button", { name: "Activar" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(puts.at(-1), { id: 1, media_type: "movie", tmdb_id: 1001, season: null, title: "Dune: Parte dos", enabled: true, profile_id: 7 });
    });
  } else {
  await check("a marked request shows as on", async () => {
    assert.equal(await autoBtn("Juego de tronos").getAttribute("aria-pressed"), "true");
    assert.equal(await autoBtn("Dune: Parte dos").getAttribute("aria-pressed"), "false");
  });
  await check("rejected requests offer no switch", async () => {
    await page.getByRole("button", { name: /^Resueltas/ }).first().click();
    await card("Oppenheimer").waitFor();
    assert.equal(await autoBtn("Oppenheimer").count(), 0);
    await page.getByRole("button", { name: /^Abiertas/ }).first().click();
  });
  await check("the card opens the dialog and marks a movie with the chosen profile", async () => {
    await autoBtn("Dune: Parte dos").click();
    await dialog.getByText("No se añade a Seguimiento", { exact: false }).waitFor();
    await dialog.getByLabel("Perfil de calidad", { exact: true }).selectOption("2");
    await shot("02-dialogo-perfil");
    await dialog.getByRole("button", { name: "Activar" }).click();
    await page.getByText("Se descargará sola cuando esté en el FTP").first().waitFor();
    assert.deepEqual(puts.at(-1), { id: 1, media_type: "movie", tmdb_id: 1001, season: null, title: "Dune: Parte dos", enabled: true, profile_id: 2 });
    assert.equal(await autoBtn("Dune: Parte dos").getAttribute("aria-pressed"), "true");
  });
  await page.waitForTimeout(300);
  await shot("03-activada");
  await check("an active one shows its profile and turns off from the dialog", async () => {
    await autoBtn("Juego de tronos").click();
    assert.equal(await dialog.getByLabel("Perfil de calidad", { exact: true }).inputValue(), "1");
    await dialog.getByRole("button", { name: "Desactivar" }).click();
    await page.getByText("Descarga automática desactivada").first().waitFor();
    assert.deepEqual(puts.at(-1), { id: 2, media_type: "tv", tmdb_id: 1002, season: 4, title: "Juego de tronos", enabled: false, profile_id: null });
    assert.equal(await autoBtn("Juego de tronos").getAttribute("aria-pressed"), "false");
  });

  await check("asking with the switch on marks the new request with the remembered profile", async () => {
    await page.getByRole("button", { name: "Pedir", exact: true }).first().click();
    await page.getByPlaceholder("Título, enlace de TMDB o id de IMDb").fill("del reves 2");
    await page.keyboard.press("Enter");
    await page.getByText("Del revés 2").first().click();
    const sw = page.getByRole("switch", { name: "Descargar automáticamente cuando esté" });
    assert.equal(await sw.getAttribute("aria-checked"), "false");
    await sw.click();
    assert.equal(await sw.getAttribute("aria-checked"), "true");
    // Last one chosen (4K HDR from the card) comes preselected.
    assert.equal(await dialog.getByLabel("Perfil de calidad", { exact: true }).inputValue(), "2");
    await page.waitForTimeout(300);
    await shot("04-pedir-con-autodescarga");
    await dialog.getByRole("button", { name: "Pedir", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    assert.deepEqual(puts.at(-1), { id: 4, media_type: "movie", tmdb_id: 1022789, season: null, title: "Del revés 2", enabled: true, profile_id: 2 });
    assert.equal(await autoBtn("Del revés 2").getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("boxteam.peticiones.autodl")), "1");
  });
  }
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
