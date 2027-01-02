#!/usr/bin/env node
// End-to-end check of Descubrir in web mode against a mocked API (same
// harness as upload-queue.mjs), plus the desktop app with Tauri IPC mocked.
// Every title is made up and every TMDB image is a generated placeholder,
// so screenshots carry no real posters.
//
// Usage:
//   npm run build
//   node scripts/e2e/discover.mjs [--dist dist] [--port 4432] [--width 1440] [--shots <dir>]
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

const argv = process.argv.slice(2);
const args = Object.fromEntries(
  argv.reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4432);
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

// ── Made-up catalogue ───────────────────────────────────────────────────
const WORDS = ["Faro", "Norte", "Marea", "Silencio", "Cumbre", "Ceniza", "Brújula", "Invierno", "Orilla", "Eco", "Tormenta", "Desierto", "Laberinto", "Cometa", "Frontera", "Niebla"];
const TITLE = (n) => `${["El", "La", "Los", "Las"][n % 4]} ${WORDS[n % WORDS.length]} ${["del Sur", "Perdido", "de Cristal", "Eterno", "Rojo"][Math.floor(n / WORDS.length) % 5]}`;
const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (n) => iso(new Date(today.getTime() + n * 86_400_000));
const KIND_BASE = { recent: 100, trending: 200, upcoming: 300, top_rated: 400 };
const PLATFORMS = [8, 119, 1899, 337, 350, 149, 1773, 63];

function single(kind, media, provider) {
  const base = KIND_BASE[kind] + (provider ? 1000 + (provider % 97) * 20 : 0) + (media === "tv" ? 5000 : 0);
  return Array.from({ length: 14 }, (_, i) => {
    const id = base + i;
    const tv = media === "tv";
    const when = kind === "recent" ? addDays(-(i * 2 + 1)) : kind === "upcoming" ? addDays(4 + i * 5) : null;
    // 2 = a rental store: not a chip platform, never shown on a poster.
    const providers = provider ? [provider] : i % 4 === 3 ? [] : [PLATFORMS[i % 8], 2, ...(i % 3 === 0 ? [PLATFORMS[(i + 1) % 8]] : [])];
    const episode =
      tv && kind === "recent" ? [2, i + 2] : tv && kind === "upcoming" ? (i === 0 ? [1, 1] : i === 1 ? [3, 1] : [2, i]) : null;
    return {
      id,
      media_type: media,
      title: TITLE(id) + (tv ? " (serie)" : ""),
      original_title: i % 3 === 0 ? `The ${WORDS[id % WORDS.length]}` : null,
      release_date: kind === "upcoming" && !tv ? when : kind === "recent" && !tv ? when : `20${10 + (id % 16)}-0${1 + (id % 9)}-15`,
      event_date: when ?? `20${10 + (id % 16)}-0${1 + (id % 9)}-15`,
      poster_path: i === 5 ? null : `/poster-${id}.jpg`,
      backdrop_path: `/backdrop-${id}.jpg`,
      vote_average: kind === "upcoming" ? null : 5 + ((id * 7) % 45) / 10,
      overview: `Sinopsis de prueba de «${TITLE(id)}». Una historia inventada para comprobar Descubrir sin datos reales.`,
      popularity: 100 - i,
      // The fifth is only in another country.
      ...(i === 4 && !provider ? { providers: [15], countries: { 15: { countries: ["US"], total: 1 } } } : { providers, countries: Object.fromEntries(providers.map((p) => [p, { countries: ["ES", "US", "GB"], total: 20 }])) }),
      season: episode?.[0] ?? null,
      episode: episode?.[1] ?? null,
      new_series: episode?.[0] === 1 && episode?.[1] === 1,
    };
  });
}

// "Todo": films and series interleaved, like the backend's popularity merge.
function list(kind, media, provider) {
  if (media !== "all") return single(kind, media, provider);
  const films = single(kind, "movie", provider);
  const shows = single(kind, "tv", provider);
  return films.slice(0, 7).flatMap((f, i) => [f, shows[i]]);
}

// Library: the newest release (the hero) and the 2nd trending film are on the FTP.
const media = [
  { id: 1, tmdb_id: 100, title: TITLE(100) },
  { id: 2, tmdb_id: 201, title: TITLE(201) },
  { id: 3, tmdb_id: 910, title: TITLE(910) },
].map((m) => ({
  ...m,
  ftp_path: `/media/${m.title}.mkv`,
  filename: `${m.title}.2020.1080p.mkv`,
  year: 2020,
  resolution: "1080p",
  tmdb_type: "movie",
  media_type: "movie",
  tmdb_title: m.title,
  indexed_at: "2026-01-01",
}));
let peticiones = [
  { id: 1, account_id: 1, media_type: "movie", tmdb_id: 102, season: null, title: TITLE(102), year: 2020, poster_path: null, status: "pending", reject_reason: null, created_by: "otra", created_at: 1, updated_at: 1, votes: 2, voted_by_me: false },
];
let watchlist = [
  { id: 1, user_id: 0, tmdb_id: 103, tmdb_type: "movie", title: TITLE(103), scope: "all", auto_download: 0, profile_id: 1, added_at: "2026-01-01", library_count: 0, library_status: "pending" },
];
let nextWatch = 2;

// What the FTP has that looks like something downloaded / asked for.
const GENRES = [[28, 80], [28, 53], [80, 18], [36, 28]];
const onFtp = (base) =>
  Array.from({ length: 10 }, (_, i) => ({
    ...single("top_rated", "movie", null)[i],
    id: base + i,
    title: TITLE(base + i),
    poster_path: `/poster-${base + i}.jpg`,
    genres: GENRES[i % 4],
  }));
const recommendations = [
  { seed: { key: "movie:901", title: TITLE(901), poster_path: "/poster-901.jpg", downloaded: true }, genres: [28, 80], items: onFtp(910) },
  { seed: { key: "movie:103", title: "", poster_path: null, downloaded: false }, genres: [18, 36], items: onFtp(930) },
];

// Placeholder art: a gradient with the id, never a real image.
function placeholder(path) {
  const id = Number(path.match(/(\d+)\.jpg$/)?.[1] ?? 0);
  if (path.includes("logo-")) {
    const hue = (id * 83) % 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="92" height="92" viewBox="0 0 92 92"><rect width="92" height="92" fill="hsl(${hue},65%,38%)"/><text x="46" y="60" text-anchor="middle" font-family="Inter,Arial" font-size="40" font-weight="800" fill="#fff">${id % 100}</text></svg>`;
  }
  const hue = (id * 47) % 360;
  const wide = path.includes("backdrop");
  const [w, h] = wide ? [1280, 720] : [342, 513];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,42%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},60%,18%)"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<circle cx="${w * 0.72}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.22}" fill="rgba(255,255,255,0.10)"/>
<text x="50%" y="${wide ? "58%" : "88%"}" text-anchor="middle" font-family="Inter,Arial" font-size="${wide ? 40 : 22}" font-weight="700" fill="rgba(255,255,255,0.55)">#${id}</text>
</svg>`;
}

const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/peticiones/account": { server_url: "https://peticiones.example.invalid", connected: true, username: "e2e", role: "user" },
  "/api/peticiones/accounts": [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "e2e", role: "user" }],
};

const executablePath = process.env.BOXTEAM_E2E_BROWSER || undefined;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const calls = [];
let discoverDelay = 600;
// The last row fails until the retry check: it shows the error box.
let failKind = "top_rated";

async function openPage() {
  const page = await browser.newPage({
    viewport: { width, height: mobile ? 844 : 900 },
    deviceScaleFactor: 2,
    isMobile: mobile,
    hasTouch: mobile,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route("**/image.tmdb.org/**", (route) =>
    route.fulfill({ body: placeholder(new URL(route.request().url()).pathname), contentType: "image/svg+xml" }),
  );
  await page.route(/\/api\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body), contentType: "application/json" });
    if (method !== "GET" || path === "/api/discover" || path === "/api/discover/recommendations") calls.push({ method, path: path + url.search, body: req.postDataJSON?.() ?? null });
    if (path === "/api/auth/me") return json({ id: 1, email: "e2e@example.invalid", role: "admin", disabled: false });
    if (path === "/api/media") return json(media);
    if (path === "/api/discover/recommendations") {
      const mt = url.searchParams.get("media_type");
      if (url.searchParams.get("provider") || mt === "tv") return json([]);
      return json(recommendations);
    }
    if (path === "/api/discover/providers") {
      // Logos are placeholders too; names match the app's list.
      return json([[8, "Netflix"], [119, "Amazon Prime Video"], [337, "Disney Plus"], [63, "Filmin"]].map(([id, name]) => ({ provider_id: id, provider_name: name, logo_path: `/logo-${id}.jpg` })));
    }
    if (path === "/api/discover") {
      const kind = url.searchParams.get("kind");
      const mt = url.searchParams.get("media_type");
      const provider = Number(url.searchParams.get("provider")) || null;
      await new Promise((r) => setTimeout(r, discoverDelay));
      if (kind === failKind) return json({ error: "No se ha podido cargar esta lista de TMDB." }, 500);
      return json(list(kind, mt, provider));
    }
    if (path === "/api/peticiones" && method === "GET") return json(peticiones);
    if (path === "/api/peticiones" && method === "POST") {
      const b = req.postDataJSON();
      const created = { ...peticiones[0], id: peticiones.length + 1, media_type: b.media_type, tmdb_id: b.tmdb_id, season: b.season ?? null, title: `#${b.tmdb_id}`, votes: 1, voted_by_me: true, created_by: "e2e" };
      peticiones = [...peticiones, created];
      return json({ outcome: "created", request: created });
    }
    if (path === "/api/watchlist" && method === "GET") return json(watchlist);
    if (path === "/api/watchlist" && method === "POST") {
      const b = req.postDataJSON();
      watchlist = [...watchlist, { ...watchlist[0], ...b, id: nextWatch++ }];
      return json(nextWatch - 1);
    }
    let m;
    if ((m = path.match(/^\/api\/watchlist\/(\d+)$/)) && method === "DELETE") {
      watchlist = watchlist.filter((w) => w.id !== Number(m[1]));
      return json({ ok: true });
    }
    if ((m = path.match(/^\/api\/watchlist\/(\d+)\/seasons$/))) {
      return json([1, 2].map((n) => ({ season_number: n, name: `Temporada ${n}`, air_date: `202${n}-01-01`, episode_count: 8, episodes: [] })));
    }
    return json(STATIC[path] ?? []);
  });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));
  return { page, errors };
}

let failed = false;
let page;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
    await page?.keyboard.press("Escape").catch(() => {});
  }
};
const suffix = mobile ? "-mobile" : "";
const opened = await openPage();
page = opened.page;
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`), ...opts });
};
const discoverCalls = () => calls.filter((c) => c.path.startsWith("/api/discover?")).map((c) => c.path);
const card = (type, id) => page.locator(`[data-discover-card="${type}:${id}"]`).first();
const sheet = () => page.getByRole("dialog").last();
const quick = (type, id) => card(type, id).locator("xpath=following-sibling::button[@data-quick-action]");

try {
  await page.goto(`http://localhost:${port}/descubrir`);

  await check("shows skeletons while the rows load", async () => {
    await page.locator('[aria-busy="true"] .skeleton').first().waitFor();
    await shot("01-loading");
  });

  await check("loads the hero and the first rows, not the far ones", async () => {
    await page.getByRole("heading", { name: "Recién estrenado" }).waitFor();
    await card("movie", 100).waitFor();
    await page.getByTestId("discover-hero").getByText("Estreno ayer").waitFor();
    await page.getByTestId("discover-hero").locator('[data-hero-action="library"]').waitFor();
    const asked = discoverCalls();
    assert.ok(asked.some((p) => p.includes("kind=recent&media_type=all")));
    assert.equal(asked.filter((p) => p.includes("kind=recent&")).length, 1, "the hero and its row share one request");
    assert.ok(!asked.some((p) => p.includes("kind=top_rated")), "the last row waits until scrolled to");
    discoverDelay = 0;
    await page.waitForTimeout(500);
    await shot("02-discover");
  });

  await check("«Porque descargaste X» comes first, with what's on the FTP", async () => {
    const downloaded = page.getByRole("heading", { name: `Porque descargaste ${TITLE(901)}` });
    await downloaded.waitFor();
    await page.getByRole("heading", { name: `Porque sigues ${TITLE(103)}` }).waitFor();
    await page.getByText("Acción y crimen, ya en el FTP").waitFor();
    await page.getByText("Drama e historia, ya en el FTP").waitFor();
    const [row, hero] = await Promise.all([downloaded.boundingBox(), page.getByTestId("discover-hero").boundingBox()]);
    assert.ok(row.y < hero.y, "above the hero");
    assert.ok(calls.some((c) => c.path.startsWith("/api/discover/recommendations") && c.path.includes("extra=movie%3A103")));
    assert.equal(await quick("movie", 910).getAttribute("aria-label"), `Descargar ${TITLE(910)}`);
    assert.match(await card("movie", 910).textContent(), /Acción, Crimen/);
    assert.equal(await card("movie", 910).locator("[data-card-state]").count(), 0);
  });

  await check("the page scrolls with the mouse wheel / finger", async () => {
    const scroller = page.getByTestId("discover-scroller");
    const box = await scroller.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300));
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(400);
    const top = await scroller.evaluate((el) => el.scrollTop);
    assert.ok(top > 300, `scrollTop ${top}`);
    await shot("03-rows");
    await scroller.evaluate((el) => el.scrollTo(0, 0));
  });

  await check("cards show platforms, episode and state", async () => {
    // 100 = Netflix (8) + Prime Video (119), both with TMDB logos.
    const logos = card("movie", 100).locator("[data-card-platforms] img");
    assert.equal(await logos.count(), 2);
    assert.match(await logos.first().getAttribute("src"), /logo-8\.jpg$|^data:image\//);
    assert.equal(await card("tv", 5100).locator("[data-card-episode]").textContent(), "T2 · E2");
    const shown = await page.locator("[data-card-platforms]").evaluateAll((els) => els.map((e) => e.dataset.cardPlatforms));
    assert.ok(shown.length > 0 && shown.every((ids) => !ids.split(",").includes("2")), "only chip platforms on posters");
    assert.match(await card("movie", 100).getAttribute("aria-label"), /En biblioteca/);
    assert.match(await card("movie", 102).getAttribute("aria-label"), /Pedida/);
    assert.match(await card("movie", 103).getAttribute("aria-label"), /Siguiendo/);
    assert.match(await card("movie", 101).getAttribute("aria-label"), /Hace 3 días/);
    assert.doesNotMatch(await card("movie", 104).getAttribute("aria-label"), /biblioteca|Pedida|Siguiendo/);
    assert.equal(await quick("movie", 100).getAttribute("data-quick-action"), "library");
    assert.equal(await quick("movie", 104).getAttribute("data-quick-action"), "request");
  });

  await check("platform chips use TMDB's logos (app glyph as fallback) and filter every row", async () => {
    const netflix = page.locator('[data-platform-chip="8"]');
    assert.match(await netflix.locator("img").getAttribute("src"), /logo-8\.jpg$|^data:image\//);
    const max = page.locator('[data-platform-chip="1899"]');
    assert.match(await max.textContent(), /Max/);
    assert.equal(await max.locator("img").count(), 1, "bundled logo");
    await netflix.click();
    assert.equal(await netflix.getAttribute("aria-pressed"), "true");
    await card("movie", 1000 + 8 * 20 + 100).waitFor();
    assert.ok(discoverCalls().some((p) => p.includes("kind=recent&media_type=all&provider=8")));
    await page.getByRole("heading", { name: "Lo más popular" }).waitFor();
    await shot("04-platform");
    await page.locator('[data-platform-chip="all"]').click();
    await card("movie", 100).waitFor();
  });

  await check("ask for a title from the poster's button", async () => {
    await quick("movie", 104).click();
    const ask = page.getByRole("dialog", { name: "Pedir un título" });
    await ask.getByText(TITLE(104)).waitFor();
    await ask.getByRole("button", { name: "Pedir", exact: true }).click();
    await page.getByText("Petición enviada").first().waitFor();
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/peticiones?account_id=1");
    assert.deepEqual([post.body.media_type, post.body.tmdb_id, post.body.season], ["movie", 104, null]);
    await page.waitForTimeout(300);
    assert.match(await card("movie", 104).getAttribute("aria-label"), /Pedida/);
  });

  await check("upcoming: new series / new season badges, follow from the poster", async () => {
    await page.getByRole("heading", { name: "Próximamente" }).scrollIntoViewIfNeeded();
    await card("tv", 5300).waitFor();
    assert.equal(await card("tv", 5300).locator("[data-card-episode]").textContent(), "Serie nueva");
    assert.equal(await card("tv", 5301).locator("[data-card-episode]").textContent(), "Temporada 3");
    assert.match(await card("movie", 300).getAttribute("aria-label"), /Dentro de 4 días/);
    assert.equal(await quick("movie", 300).getAttribute("data-quick-action"), "follow");
    await page.waitForTimeout(4500); // the request toast goes away
    await shot("05-upcoming");
    await quick("movie", 300).click();
    await page.waitForFunction(() => document.querySelector('[data-discover-card="movie:300"]')?.getAttribute("aria-label")?.includes("Siguiendo"));
    assert.ok(calls.some((c) => c.method === "POST" && c.path === "/api/watchlist" && c.body.tmdb_id === 300));
  });

  await check("a failed row can retry", async () => {
    await page.getByRole("heading", { name: "Mejor valoradas" }).scrollIntoViewIfNeeded();
    await page.getByRole("alert").filter({ hasText: "No se ha podido cargar" }).waitFor();
    failKind = null;
    await page.getByRole("button", { name: "Reintentar" }).click();
    await card("movie", 400).waitFor();
  });

  await check("follow from the sheet, and unfollow only after confirming", async () => {
    await card("movie", 204).scrollIntoViewIfNeeded();
    await card("movie", 204).click();
    await sheet().getByRole("heading", { name: TITLE(204) }).waitFor();
    await shot("06-sheet");
    await sheet().getByRole("button", { name: "Seguir", exact: true }).click();
    await sheet().getByText("En seguimiento").waitFor();
    assert.ok(calls.some((c) => c.method === "POST" && c.path === "/api/watchlist" && c.body.tmdb_id === 204 && c.body.tmdb_type === "movie"));
    await sheet().getByRole("button", { name: "Siguiendo" }).click();
    await page.getByRole("button", { name: "Cancelar" }).last().waitFor();
    await page.getByRole("button", { name: "Cancelar" }).last().click();
    assert.ok(!calls.some((c) => c.method === "DELETE"), "cancel removes nothing");
    await sheet().getByRole("button", { name: "Siguiendo" }).click();
    await page.getByRole("button", { name: "Dejar de seguir" }).last().click();
    await sheet().getByRole("button", { name: "Seguir", exact: true }).waitFor();
    assert.ok(calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/watchlist/")));
    await page.keyboard.press("Escape");
  });

  await check("series: the switch reloads the rows and a request picks a season", async () => {
    await page.getByRole("tab", { name: "Series" }).click();
    await card("tv", 5201).first().waitFor();
    assert.ok(discoverCalls().some((p) => p.includes("kind=recent&media_type=tv")));
    await page.waitForTimeout(300);
    await card("tv", 5201).click();
    await sheet().getByRole("button", { name: "Pedir", exact: true }).click();
    const ask = page.getByRole("dialog", { name: "Pedir un título" });
    await ask.getByLabel("Temporada").waitFor();
    await ask.getByLabel("Temporada").selectOption("1");
    await ask.getByRole("button", { name: "Pedir", exact: true }).click();
    await page.getByText("Petición enviada").first().waitFor();
    const post = calls.filter((c) => c.method === "POST" && c.path === "/api/peticiones?account_id=1").at(-1);
    assert.deepEqual([post.body.media_type, post.body.tmdb_id, post.body.season], ["tv", 5201, 1]);
    await page.getByRole("tab", { name: "Todo" }).click();
    await card("movie", 100).waitFor();
  });

  await check("the hero opens a library title in the library", async () => {
    await page.getByTestId("discover-scroller").evaluate((el) => el.scrollTo(0, 0));
    await page.getByTestId("discover-hero").locator('[data-hero-action="library"]').click();
    await page.waitForURL(/\/peliculas/);
  });

  await check("opens at once with the titles of last time, and keeps them if TMDB fails", async () => {
    discoverDelay = 3000;
    failKind = "recent";
    await page.goto(`http://localhost:${port}/descubrir`);
    await page.getByTestId("discover-hero").waitFor({ timeout: 2500 });
    await card("movie", 100).waitFor({ timeout: 500 });
    // «Para ti» is personal, so it is not kept on the device.
    const busy = await page.locator('[data-testid="discover-scroller"] [aria-busy="true"] h2').allTextContents();
    assert.deepEqual(busy.filter((t) => t !== "Para ti"), [], "no skeletons");
    await page.waitForTimeout(3200);
    assert.ok(await card("movie", 100).isVisible());
    assert.equal(await page.getByRole("alert").count(), 0);
    // A platform never opened has nothing to show yet.
    failKind = null;
    await page.locator('[data-platform-chip="337"]').click();
    await page.locator('[data-testid="discover-scroller"] [aria-busy="true"]').first().waitFor();
    assert.equal(await card("movie", 100).count(), 0, "never the titles of another platform");
    await page.locator('[data-platform-chip="all"]').click();
    await card("movie", 100).waitFor({ timeout: 500 });
    discoverDelay = 0;
  });

  await check("a recommendation opens in the library, to choose the version", async () => {
    await page.goto(`http://localhost:${port}/descubrir`);
    await quick("movie", 910).click();
    await page.waitForURL(/\/peliculas/);
    await page.getByText(TITLE(910)).first().waitFor();
    await page.waitForTimeout(600);
    await shot("08-recommendation-open");
  });

  await check("no page errors", async () => {
    assert.deepEqual(opened.errors, []);
  });
} finally {
  await page.close();
}

// ── Desktop app (Tauri IPC mocked onto the same fake API) ────────────────
if (!mobile) {
  await check("desktop: Descubrir in the sidebar asks get_discover through invoke", async () => {
    const { page: desk, errors } = await openPage();
    await desk.addInitScript(() => {
      const calls = [];
      window.__tauriCalls = calls;
      const qs = (o) => Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
      const routes = {
        get_discover: (a) => ["GET", `/api/discover?${qs({ kind: a.kind, media_type: a.mediaType, provider: a.provider })}`],
        get_recommendations: (a) => ["GET", `/api/discover/recommendations?${qs({ media_type: a.mediaType, provider: a.provider, extra: a.extra })}`],
        get_discover_providers: () => ["GET", "/api/discover/providers"],
        get_watchlist: () => ["GET", "/api/watchlist"],
        get_peticiones_status: () => ["GET", "/api/peticiones/account"],
        list_peticiones_accounts: () => ["GET", "/api/peticiones/accounts"],
        list_peticiones: () => ["GET", "/api/peticiones"],
        get_all_media: () => ["GET", "/api/media"],
        get_config: () => ["GET", "/api/settings"],
        get_indexing_status: () => ["GET", "/api/indexing/status"],
      };
      const answers = { list_peticiones_accounts: [], get_plex_account: { connected: false }, list_plex_titles: [], get_notices: { unread: 0, notices: [], off: [] }, has_config: true, check_ftp_write_permission: true, get_downloads: [], get_uploads: { paused: false, queue_mode: false, items: [] }, get_quality_profiles: [], is_portable_mode: false, get_db_path: "/tmp/e2e/library.db", "plugin:app|version": "0.0.0-e2e" };
      let cb = 0;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
        transformCallback: (fn) => {
          const id = ++cb;
          window[`_${id}`] = fn;
          return id;
        },
        convertFileSrc: (p) => p,
        invoke: async (cmd, args = {}) => {
          calls.push([cmd, args]);
          if (routes[cmd]) {
            const [method, url] = routes[cmd](args);
            const r = await fetch(url, { method });
            const data = await r.json();
            if (!r.ok) throw data.error;
            return data;
          }
          if (cmd.startsWith("plugin:event|")) return cb++;
          return cmd in answers ? answers[cmd] : null;
        },
      };
    });
    await desk.goto(`http://localhost:${port}/`);
    await desk.getByRole("button", { name: /^Descubrir/ }).first().click({ timeout: 15_000 });
    await desk.locator('[data-discover-card="movie:100"]').first().waitFor({ timeout: 15_000 });
    await desk.waitForTimeout(500);
    if (shots) await desk.screenshot({ path: join(shots, "07-desktop-app.png") });
    const invoked = await desk.evaluate(() => window.__tauriCalls.filter(([c]) => c === "get_discover").map(([, a]) => a));
    assert.ok(invoked.some((a) => a.kind === "recent" && a.mediaType === "all"));
    assert.deepEqual(errors, []);
    await desk.close();
  });
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
