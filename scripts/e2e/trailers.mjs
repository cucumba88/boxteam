#!/usr/bin/env node
// End-to-end check of the trailer button and dialog in web mode against a
// mocked API (same harness as discover.mjs), under the CSP the web server
// really sends. YouTube is replaced by a page that speaks its player's
// message protocol; --real-youtube plays an actual (Creative Commons) video.
//
// Usage:
//   npm run build
//   node scripts/e2e/trailers.mjs [--dist dist] [--port 4434] [--width 1440] [--shots <dir>] [--real-youtube]
//
// Playwright is resolved from NODE_PATH or a local install;
// BOXTEAM_E2E_BROWSER=<path> runs it with another Chromium. Exits non-zero
// if any check failed.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4434);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const dist = resolve(args.dist ?? "dist");
const real = Boolean(args["real-youtube"]);
const shots = typeof args.shots === "string" ? resolve(args.shots) : null;
if (shots) mkdirSync(shots, { recursive: true });

// The policy of the real web server, so a frame it would block fails here.
const rust = readFileSync(new URL("../../src-tauri/src/web/mod.rs", import.meta.url), "utf8");
const CSP = rust.match(/"(default-src 'self'; \\[\s\S]*?)"/)[1].replace(/\\\n\s*/g, "");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let file = join(dist, url.pathname);
  if (!file.startsWith(dist) || !existsSync(file) || url.pathname.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

// ── Made-up library ─────────────────────────────────────────────────────
const ES = "aqz-KE-bpKQ";
const EN = "eRsGyueVLvQ";
const BROKEN = "broken_____";
const film = (id, tmdb_id, title, extra = {}) => ({
  id, tmdb_id, title, tmdb_title: title, year: 2024, resolution: "2160p", codec: "x265",
  ftp_path: `/media/${title}.mkv`, filename: `${title}.2024.2160p.mkv`, size_bytes: 18e9,
  tmdb_type: "movie", media_type: "movie", tmdb_poster: `/poster-${tmdb_id}.jpg`, indexed_at: "2026-01-01",
  tmdb_overview: "Una historia inventada para comprobar los tráilers sin datos reales.", ...extra,
});
const media = [
  film(1, 101, "El Faro del Norte"),
  film(2, 102, "La Marea Perdida"),
  film(3, 103, "Sin Avance"),
  film(4, 104, "Vídeo Retirado"),
  film(5, 201, "Los Ecos", { tmdb_type: "tv", media_type: "tv", season: 1, episode: 1, filename: "Los.Ecos.S01E01.mkv", ftp_path: "/media/Los Ecos/Los.Ecos.S01E01.mkv" }),
];
const es = { key: ES, name: "Tráiler oficial en español", language: "es" };
const en = { key: EN, name: "Official Trailer", language: "en" };
const TRAILERS = { "movie:101": { es, en }, "movie:102": { en }, "movie:104": { es: { ...es, key: BROKEN } }, "tv:201": { es }, "movie:900": { es, en } };

const art = (path) => {
  const hue = (Number(path.match(/(\d+)\.jpg$/)?.[1] ?? 0) * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><rect width="100%" height="100%" fill="hsl(${hue},45%,32%)"/><circle cx="240" cy="150" r="80" fill="hsl(${hue},45%,48%)"/></svg>`;
};
// Stand-in for the player: answers "listening" like YouTube's, and reports
// an error for the broken id.
const fakePlayer = (key) => `<!doctype html><body style="margin:0;height:100vh;background:#1d2b44;color:#fff;font:600 18px Arial;display:flex;align-items:center;justify-content:center">Reproductor de prueba<script>
addEventListener("message",(e)=>{if(JSON.parse(e.data).event!=="listening")return;
parent.postMessage(JSON.stringify({event:"onReady"}),"*");
${key === BROKEN ? 'parent.postMessage(JSON.stringify({event:"onError",info:150}),"*");' : ""}})</script>`;

const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/media": media,
  "/api/media/badges": {},
  "/api/discover": [{ id: 900, media_type: "movie", title: "Cumbre de Cristal", original_title: null, release_date: "2026-12-01", event_date: "2026-12-01", poster_path: "/poster-900.jpg", backdrop_path: "/backdrop-900.jpg", vote_average: 7.1, overview: "Sinopsis de prueba.", popularity: 1, providers: [8], season: null, episode: null, new_series: false }],
};

const executablePath = process.env.BOXTEAM_E2E_BROWSER || undefined;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
const errors = [];
const lookups = [];
let youtubeHits = 0;
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.url().includes("youtube")) youtubeHits++;
});
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (r) => r.fulfill({ body: art(new URL(r.request().url()).pathname), contentType: "image/svg+xml" }));
if (!real) {
  await page.route("**/www.youtube-nocookie.com/**", (r) =>
    r.fulfill({ body: fakePlayer(new URL(r.request().url()).pathname.split("/").pop()), contentType: "text/html" }),
  );
}
await page.route(new RegExp(`localhost:${port}/api/`), (r) => {
  const url = new URL(r.request().url());
  const json = (body) => r.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (url.pathname === "/api/trailer") {
    lookups.push(url.search);
    const list = TRAILERS[`${url.searchParams.get("media_type")}:${url.searchParams.get("tmdb_id")}`] ?? {};
    return json(list[url.searchParams.get("language")] ?? list.en ?? null);
  }
  return json(STATIC[url.pathname] ?? []);
});
page.setDefaultTimeout(8000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${mobile ? "-mobile" : ""}.png`) });
};
let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
    await shot(`fail-${name.replace(/\W+/g, "-").slice(0, 40)}`);
  }
};
// The same stored choice the ES/EN control writes; it sits elsewhere on mobile.
const switchLanguage = async (language) => {
  await page.evaluate((l) => localStorage.setItem("boxteam.language", l), language);
  await page.reload();
};
const open = async (path) => {
  // A dialog just closed takes its history entry away a moment later.
  await page.waitForTimeout(100);
  await page.goto(`http://localhost:${port}${path}`);
};
const button = () => page.getByRole("button", { name: "Tráiler", exact: true });
const dialog = () => page.getByRole("dialog", { name: /^Tráiler de/ });
const frame = () => dialog().locator("iframe");

try {
  await check("a film offers its trailer without touching YouTube", async () => {
    await open("/peliculas/101");
    await button().waitFor({ timeout: 30_000 });
    assert.equal(youtubeHits, 0);
    assert.match(lookups.at(-1), /media_type=movie&tmdb_id=101&language=es/);
    await shot("01-ficha");
  });

  await check("it plays in the app's language, with no language switch", async () => {
    await button().click();
    assert.match(await frame().getAttribute("src"), new RegExp(`youtube-nocookie\\.com/embed/${ES}\\?autoplay=1.*hl=es`));
    if (!real) await page.frameLocator("iframe").getByText("Reproductor de prueba").waitFor();
    const box = await frame().boundingBox();
    assert.ok(Math.abs(box.width / box.height - 16 / 9) < 0.02, `${box.width}x${box.height}`);
    const card = await dialog().boundingBox();
    const vh = mobile ? 844 : 900;
    assert.ok(card.y >= 0 && card.y + card.height <= vh + 1, `fits on screen: ${card.y}+${card.height}`);
    await page.waitForTimeout(real ? 6000 : 300);
    await shot("02-ventana");
    assert.equal(await dialog().getByRole("button").count(), 2, "only close and YouTube");
    assert.equal(await dialog().getByRole("status").count(), 0, "no fallback notice");
  });

  if (real) {
    await check("YouTube really plays", async () => {
      const player = page.frameLocator("iframe").locator("video");
      await player.waitFor({ state: "attached" });
      await page.waitForTimeout(5000);
      const state = await player.evaluate((v) => ({ t: v.currentTime, paused: v.paused }));
      console.log("     ", JSON.stringify(state));
      assert.ok(state.t > 0.5 && !state.paused);
    });
  }

  await check("Escape closes only the trailer and focus goes back to the button", async () => {
    await dialog().getByRole("button", { name: "Cerrar tráiler" }).focus();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    assert.ok(await button().evaluate((el) => el === document.activeElement));
    assert.equal(await page.evaluate(() => location.pathname), "/peliculas/101");
  });

  await check("Tab stays inside the dialog", async () => {
    await button().click();
    await dialog().getByRole("button", { name: "Abrir en YouTube" }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Cerrar tráiler");
    await page.keyboard.press("Shift+Tab");
    assert.match(await page.evaluate(() => document.activeElement?.textContent), /Abrir en YouTube/);
    await page.keyboard.press("Escape");
  });

  await check("only in English: it says so", async () => {
    await open("/peliculas/102");
    await button().click();
    await dialog().getByText("No hay tráiler en español. Se muestra en inglés.").waitFor();
    await page.waitForTimeout(300);
    await shot("03-solo-ingles");
  });

  await check("changing the app's language changes the trailer", async () => {
    await open("/peliculas/101");
    await button().waitFor();
    await switchLanguage("en");
    await page.getByRole("button", { name: "Trailer", exact: true }).click();
    const english = page.getByRole("dialog", { name: /^Trailer for/ });
    assert.match(await english.locator("iframe").getAttribute("src"), new RegExp(`embed/${EN}.*hl=en`));
    await switchLanguage("es");
    await button().waitFor();
  });

  await check("no trailer, no button", async () => {
    const before = lookups.length;
    await open("/peliculas/103");
    await page.getByText("Sin Avance.2024.2160p.mkv").first().waitFor();
    await page.waitForTimeout(300);
    assert.ok(lookups.length > before);
    assert.equal(await button().count(), 0);
  });

  if (!real) {
    await check("a video that can't be embedded shows a message and the way out", async () => {
      await open("/peliculas/104");
      await button().click();
      await dialog().getByRole("alert").waitFor();
      assert.equal(await frame().count(), 0);
      await dialog().getByRole("button", { name: "Abrir en YouTube" }).waitFor();
      await shot("04-error");
    });
  }

  await check("series have it too", async () => {
    await open("/series/201");
    await button().waitFor();
    assert.match(lookups.at(-1), /media_type=tv&tmdb_id=201/);
    await shot("05-serie");
  });

  await check("Descubrir: the trailer opens over the sheet, and Escape leaves the sheet", async () => {
    await open("/descubrir");
    await page.locator('[data-discover-card="movie:900"]').first().click();
    await button().waitFor();
    await shot("06-descubrir");
    await button().click();
    await frame().waitFor();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog", { name: "Cumbre de Cristal" }).count(), 1);
  });

  await check("the Settings switch removes the button and the lookups", async () => {
    await open("/ajustes");
    await page.getByRole("button", { name: /Preferencias/ }).first().click();
    const toggle = page.getByRole("switch", { name: "Mostrar tráilers" });
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.scrollIntoViewIfNeeded();
    await shot("07-ajustes");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    const before = lookups.length;
    await open("/peliculas/101");
    await page.getByText("El Faro del Norte.2024.2160p.mkv").first().waitFor();
    await page.waitForTimeout(400);
    assert.equal(await button().count(), 0);
    assert.equal(lookups.length, before);
  });

  await check("no page errors", async () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
