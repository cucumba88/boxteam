#!/usr/bin/env node
// Phone-size audit of the web UI: walks every screen against a mocked API
// with long, realistic test data and flags short labels (buttons, chips,
// badges, tags, menu items, table cells) whose text breaks onto several
// lines, which makes them hard to read and tap.
//
// Usage:
//   npm run build
//   node scripts/e2e/mobile-text-wrap.mjs [--dist dist] [--port 4421] [--shots <dir>]
//        [--width 390] [--height 844] [--browser chromium|webkit]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any screen has a wrapped label.
//
// A "label" is an element whose own text is short (at most 4 words / 40
// characters). It fails when that text spans more than one line, or when
// a longer text block is squeezed into a column narrower than 90px and
// runs over 3 lines. Elements marked data-wrap-ok are skipped.
//
// It also fails a screen whose main vertical scroller can be dragged
// sideways: something inside is wider than the phone.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const playwright = createRequire(import.meta.url)("playwright");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 4421);
const dist = resolve(args.dist ?? "dist");
const shots = args.shots ? resolve(args.shots) : null;
const width = Number(args.width ?? 390);
const height = Number(args.height ?? 844);
const browserType = playwright[args.browser ?? "chromium"];
if (shots) mkdirSync(shots, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let file = join(dist, url.pathname);
  if (!file.startsWith(dist) || !existsSync(file) || url.pathname.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

// ── Test data ───────────────────────────────────────────────────────────
// Long Spanish titles, many tech tags and long file names: the worst case
// a real library throws at a phone screen.
const movie = (id, o) => ({
  id,
  indexed_at: "2026-11-30 10:00:00",
  tmdb_type: "movie",
  media_type: "movie",
  tmdb_rating: 7.4,
  imdb_rating: 7.1,
  imdb_votes: 182345,
  tmdb_genres: "[28,12,878]",
  tmdb_watch_providers: "[8,337,119]",
  tmdb_release_date: "2024-03-01",
  tmdb_overview: "Una prueba larga de sinopsis para ver cómo se comporta el texto en una pantalla estrecha de teléfono con varias líneas.",
  ...o,
});
const media = [
  movie(1, {
    ftp_path: "/media/Peliculas/UHD/Las Crónicas del Bosque Infinito (2024) (WEB-DL.2160P.HEVC.X265.10BIT.SPA.ENG.TRUEHD 7.1 ATMOS)[Dolby Vision].mkv",
    filename: "Las Crónicas del Bosque Infinito (2024) (WEB-DL.2160P.HEVC.X265.10BIT.SPA.ENG.TRUEHD 7.1 ATMOS)[Dolby Vision].mkv",
    title: "Las Crónicas del Bosque Infinito", year: 2024, resolution: "2160p", codec: "HEVC", video_encoder: "x265", bit_depth: 10,
    audio_codec: "TrueHD Atmos 7.1", hdr: "Dolby Vision", languages: "SPA,ENG,FRE,ITA,GER", release_type: "WEB-DL", release_group: "EQUIPOPRUEBA",
    size_bytes: 58_400_000_000, tmdb_id: 900001, tmdb_title: "Las Crónicas del Bosque Infinito: El Regreso del Guardián", tmdb_title_en: "Chronicles of the Infinite Forest", tmdb_poster: "/poster1.jpg",
  }),
  movie(2, {
    ftp_path: "/media/Peliculas/Las Crónicas del Bosque Infinito (2024) (BDRIP.1080P.X264.SPA.ENG.AC3 5.1).mkv",
    filename: "Las Crónicas del Bosque Infinito (2024) (BDRIP.1080P.X264.SPA.ENG.AC3 5.1).mkv",
    title: "Las Crónicas del Bosque Infinito", year: 2024, resolution: "1080p", codec: "AVC", video_encoder: "x264",
    audio_codec: "AC3 5.1", languages: "SPA,ENG", release_type: "BDRip", size_bytes: 12_100_000_000, tmdb_id: 900001,
    tmdb_title: "Las Crónicas del Bosque Infinito: El Regreso del Guardián", tmdb_poster: "/poster1.jpg",
  }),
  ...Array.from({ length: 10 }, (_, k) =>
    movie(10 + k, {
      ftp_path: `/media/Peliculas/Película de prueba número ${k + 1} con un título bastante largo (2023).mkv`,
      filename: `Película de prueba número ${k + 1} con un título bastante largo (2023) (WEB-DL.1080P.HEVC.SPA.ENG.EAC3 5.1)[HDR10+].mkv`,
      title: `Película de prueba ${k + 1}`, year: 2023, resolution: k % 2 ? "2160p" : "1080p", codec: "HEVC", hdr: k % 3 ? "HDR10+" : "",
      audio_codec: "EAC3 5.1", languages: "SPA,ENG", release_type: k % 2 ? "REMUX" : "WEB-DL", size_bytes: 9_000_000_000 + k * 1e9,
      tmdb_id: 910000 + k, tmdb_title: `Película de prueba número ${k + 1} con un título bastante largo`, tmdb_poster: `/poster${k + 2}.jpg`,
    }),
  ),
  // A series: two seasons, long episode file names.
  ...[1, 2].flatMap((s) =>
    Array.from({ length: 4 }, (_, e) => ({
      id: 100 + s * 10 + e,
      ftp_path: `/media/Series/La Serie de Prueba Extraordinaria (2022)/Temporada ${s}/La Serie de Prueba Extraordinaria (2022) S0${s}E0${e + 1} (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1)[Dolby Vision].mkv`,
      filename: `La Serie de Prueba Extraordinaria (2022) S0${s}E0${e + 1} (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1)[Dolby Vision].mkv`,
      title: "La Serie de Prueba Extraordinaria", year: 2022, season: s, episode: e + 1,
      resolution: "1080p", codec: "HEVC", video_encoder: "x265", bit_depth: 10, audio_codec: "EAC3 5.1", hdr: "Dolby Vision",
      languages: "SPA,ENG", release_type: "WEB-DL", size_bytes: 2_400_000_000,
      tmdb_id: 920001, tmdb_type: "tv", media_type: "tv", tmdb_title: "La Serie de Prueba Extraordinaria", tmdb_poster: "/poster20.jpg",
      tmdb_rating: 8.2, tmdb_genres: "[18,9648]", tmdb_watch_providers: "[8]", tmdb_release_date: "2022-05-01",
      tmdb_overview: "Sinopsis de prueba de la serie para ver cómo se ve el texto largo en el móvil.",
      indexed_at: "2026-11-29 10:00:00",
    })),
  ),
  {
    id: 300, ftp_path: "/media/Documentales/Un Documental de Prueba sobre la Naturaleza Salvaje (2021) (WEB-DL.2160P.HEVC.SPA.AAC 2.0).mkv",
    filename: "Un Documental de Prueba sobre la Naturaleza Salvaje (2021) (WEB-DL.2160P.HEVC.SPA.AAC 2.0).mkv",
    title: "Un Documental de Prueba", year: 2021, resolution: "2160p", codec: "HEVC", audio_codec: "AAC 2.0", languages: "SPA",
    release_type: "WEB-DL", size_bytes: 7_000_000_000, tmdb_id: 930001, tmdb_type: "movie", media_type: "documentary",
    tmdb_title: "Un Documental de Prueba sobre la Naturaleza Salvaje", tmdb_poster: "/poster30.jpg", tmdb_rating: 7.9,
    tmdb_genres: "[99]", indexed_at: "2026-11-28 10:00:00",
  },
];
const badges = media.map((m) => ({ id: m.id, downloaded: m.id === 2, in_emby: m.id === 1, plex_in_library: m.id === 1, emby_in_library: m.id === 1 }));
const now = Date.now();
const downloads = [
  { id: 1, ftp_path: media[0].ftp_path, filename: media[0].filename, local_path: "/descargas/" + media[0].filename, media_title: media[0].tmdb_title, status: "downloading", bytes_total: 58_400_000_000, bytes_done: 21_000_000_000, added_at_ms: now - 600_000, started_at_ms: now - 500_000 },
  { id: 2, ftp_path: media[4].ftp_path, filename: media[4].filename, local_path: "/descargas/x.mkv", media_title: media[4].tmdb_title, status: "queued", bytes_total: 9e9, bytes_done: 0, added_at_ms: now - 300_000 },
  { id: 3, ftp_path: media[13].ftp_path, filename: media[13].filename, local_path: "/descargas/y.mkv", media_title: "La Serie de Prueba Extraordinaria S01E02", status: "error", error: "Conexión FTP cerrada por el servidor remoto durante la transferencia (421 Too many connections from this IP address)", bytes_total: 2.4e9, bytes_done: 1.1e9, added_at_ms: now - 3_600_000 },
  { id: 4, ftp_path: media[2].ftp_path, filename: media[2].filename, local_path: "/descargas/Peliculas/" + media[2].filename, media_title: media[2].tmdb_title, status: "done", bytes_total: 9e9, bytes_done: 9e9, added_at_ms: now - 7_200_000, completed_at_ms: now - 6_000_000 },
];
const watchlist = [
  { id: 1, user_id: 1, tmdb_id: 940001, tmdb_type: "tv", title: "Una Serie Seguida con un Nombre Realmente Largo para Probar", poster: "/poster40.jpg", overview: "Sinopsis de prueba.", status: "Returning Series", release_date: "2021-01-01", year: 2021, latest_season: 3, next_episode_date: "2026-12-20", scope: "latest", auto_download: 1, profile_id: 1, added_at: "2026-11-01", library_count: 3, library_status: "available" },
  { id: 2, user_id: 1, tmdb_id: 940002, tmdb_type: "movie", title: "Película Esperada de Prueba", poster: "/poster41.jpg", overview: "Sinopsis.", status: "Post Production", release_date: "2027-03-12", year: 2027, scope: "all", auto_download: 0, profile_id: 2, added_at: "2026-11-02", library_count: 0, library_status: "pending" },
];
const profiles = [
  { id: 1, name: "4K HDR preferido con audio Atmos", min_resolution: "1080p", preferred_resolution: "2160p", prefer_hdr: true, preferred_codecs: '["HEVC","AV1"]', preferred_audio_codecs: '["TrueHD Atmos","DTS-HD MA"]', preferred_release_types: '["REMUX","WEB-DL"]', min_size_gb: 10, max_size_gb: 80, is_builtin: true, created_at: "2026-01-01" },
  { id: 2, name: "1080p ligero", min_resolution: "720p", preferred_resolution: "1080p", prefer_hdr: false, preferred_codecs: '["HEVC"]', preferred_audio_codecs: "[]", preferred_release_types: '["WEB-DL"]', is_builtin: false, created_at: "2026-01-01" },
];
const users = [
  { id: 1, email: "admin.de.prueba@example.invalid", role: "admin", is_active: true },
  { id: 2, email: "un.usuario.con.correo.muy.largo.de.prueba@subdominio.example.invalid", role: "editor", is_active: true },
  { id: 3, email: "invitado@example.invalid", role: "user", is_active: false },
];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/auth/me": { id: 1, email: "admin.de.prueba@example.invalid", role: "admin", is_active: true, disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": {
    ftp_host: "ftp.servidor-de-prueba.example.invalid", ftp_port: 21, ftp_user: "usuario", ftp_pass: "", ftp_root: "/media/biblioteca/compartida",
    tmdb_api_key: "x", default_language: "es", download_folder: "/descargas/boxteam", folder_types: "{}", max_concurrent_downloads: 2,
    emby_url: "http://emby.example.invalid:8096", emby_api_key: "x", plex_url: "http://plex.example.invalid:32400", plex_token: "x",
    auto_check_updates: true, movie_destination: "/media/Peliculas", tv_destination: "/media/Series", documentary_destination: "/media/Documentales",
    alphabetical_subfolders: true, genre_destinations: '[{"id":"a","label":"Animación infantil","genre_ids":[16,10751],"destination":"/media/Peliculas/Infantiles y animación","media_types":["movie","tv"]}]',
    close_to_tray: false, telegram_bot_token: "", telegram_chat_id: "", omdb_api_key: "x", tvdb_api_key: "", rating_source_order: '["imdb","tmdb"]',
  },
  "/api/indexing/status": { running: false },
  "/api/downloads": downloads,
  "/api/watchlist": watchlist,
  "/api/quality-profiles": profiles,
  "/api/users": users,
  "/api/webgui/config": { enabled: true, host: "0.0.0.0", port: 47860, exposed_port: null, app_url: "https://boxteam.example.invalid", otp_enabled: true, smtp_host: "smtp.example.invalid", smtp_port: 587, smtp_tls_mode: "starttls", smtp_user: "correo@example.invalid", smtp_pass: "", smtp_from: "BoxTeam <correo@example.invalid>", pwa_name: "BoxTeam", pwa_short_name: "BoxTeam", pwa_enabled: true },
  "/api/notifications/subscription": null,
  "/api/ftp/permissions": [],
};

const posterSvg = (n) => {
  const hue = (n * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><rect width="185" height="278" fill="hsl(${hue},55%,40%)"/><text x="92" y="150" font-family="sans-serif" font-size="40" font-weight="700" fill="white" text-anchor="middle">${n}</text></svg>`;
};

// ── Wrap detector (runs in the page) ────────────────────────────────────
function findWrapped() {
  const out = [];
  const seen = new Set();
  const lineCount = (el) => {
    const tops = [];
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      const r = document.createRange();
      r.selectNodeContents(node);
      for (const rect of r.getClientRects()) {
        if (rect.width < 1) continue;
        if (!tops.some((t) => Math.abs(t - rect.top) < 4)) tops.push(rect.top);
      }
    }
    return tops.length;
  };
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("[data-wrap-ok]")) continue;
    // Headings may wrap like any title.
    if (/^H[1-6]$/.test(el.tagName)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\s+/g, " ").trim();
    if (!own) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.bottom < 0 || box.right < 0 || box.left > innerWidth) continue;
    const lines = lineCount(el);
    const words = own.split(" ").length;
    const short = words <= 4 && own.length <= 40;
    let reason = null;
    if (short && lines > 1) reason = `${lines} lines`;
    else if (!short && box.width < 90 && lines > 3) reason = `${lines} lines in ${Math.round(box.width)}px`;
    const inScroller = (() => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "hidden") return true;
      }
      return false;
    })();
    if (box.right > innerWidth + 1 && cs.position !== "fixed" && !inScroller) reason = (reason ? reason + ", " : "") + `overflows screen by ${Math.round(box.right - innerWidth)}px`;
    if (!reason) continue;
    const key = own + "|" + reason;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: own.slice(0, 60), tag: el.tagName.toLowerCase(), reason });
  }
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (!["auto", "scroll"].includes(cs.overflowY) || el.clientWidth < innerWidth * 0.8 || el.clientHeight < 200) continue;
    // Measured with the sideways clip off, so a clipped overflow shows too.
    const before = el.style.overflowX;
    el.style.overflowX = "auto";
    const extra = el.scrollWidth - el.clientWidth;
    el.style.overflowX = before;
    if (extra <= 1) continue;
    const limit = el.getBoundingClientRect().left + el.clientWidth - el.scrollLeft + 1;
    const widest = [...el.querySelectorAll("*")].filter((c) => c.getBoundingClientRect().right > limit).pop();
    out.push({ text: (widest?.textContent ?? "").trim().slice(0, 60), tag: (widest ?? el).tagName.toLowerCase(), reason: `screen scrolls sideways by ${extra}px` });
  }
  return out;
}

// ── Run ─────────────────────────────────────────────────────────────────
const browser = await browserType.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: 2,
  isMobile: browserType !== playwright.firefox,
  hasTouch: true,
  colorScheme: "dark",
});
const page = await context.newPage();
page.setDefaultTimeout(5000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route("**/image.tmdb.org/**", (route) => {
  const n = Number(route.request().url().match(/poster(\d+)/)?.[1] ?? 0);
  return route.fulfill({ body: posterSvg(n), contentType: "image/svg+xml" });
});
await page.route(/\/api\//, (route) => {
  const url = new URL(route.request().url());
  const path = url.pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/media") return json(media);
  if (path === "/api/media/badges") return json(badges);
  if (/^\/api\/media\/\d+\/overview$/.test(path)) return json({ es: media[0].tmdb_overview, en: "Test overview." });
  if (/^\/api\/watchlist\/check\//.test(path)) return json(null);
  if (/^\/api\/watchlist\/\d+\/coverage$/.test(path)) return json([]);
  if (/^\/api\/watchlist\/\d+\/seasons$/.test(path)) return json([]);
  return json(STATIC[path] ?? []);
});
await page.addInitScript(() => localStorage.setItem("boxteam_web_token", "e2e"));

const results = [];
let n = 0;
const audit = async (name) => {
  await page.waitForTimeout(400);
  n += 1;
  const id = `${String(n).padStart(2, "0")}-${name}`;
  const wrapped = await page.evaluate(findWrapped);
  if (shots) {
    // The page scrolls inside its own container, so a full-page shot would
    // only show one screen: grow the viewport to the content's height.
    const extra = await page.evaluate(() => {
      let best = 0;
      for (const el of document.querySelectorAll("*")) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === "auto" || oy === "scroll") && el.clientHeight > 200) {
          best = Math.max(best, el.scrollHeight - el.clientHeight);
        }
      }
      return best;
    });
    await page.setViewportSize({ width, height: Math.min(height + extra, 8000) });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${id}.png`), fullPage: true });
    await page.setViewportSize({ width, height });
  }
  results.push({ id, wrapped });
};
const step = async (name, fn) => {
  try {
    await fn();
    await audit(name);
  } catch (e) {
    results.push({ id: name, error: e.message.split("\n")[0] });
  }
};
const go = async (path) => {
  await page.goto(`http://localhost:${port}${path}`);
  await page.waitForLoadState("networkidle");
};
const closeOverlay = () => page.keyboard.press("Escape");

try {
  await step("library", async () => {
    await go("/");
    await page.waitForSelector("[data-alpha] img", { timeout: 30_000 });
  });
  await step("library-filters", async () => {
    const btn = page.locator('button[aria-label*="iltro"], button:has-text("Filtros")').first();
    await btn.click();
  });
  await closeOverlay();
  await step("menu", async () => {
    await go("/");
    await page.locator(".mobile-tabbar button").last().click();
  });
  await step("library-list", async () => {
    await go("/series");
    await page.getByRole("button", { name: "Filtros" }).first().click();
    await page.locator('button[aria-pressed="false"][title="Episodios"]').first().click();
  });
  await step("account", async () => {
    await go("/");
    await page.locator(".mobile-tabbar button").last().click();
    await page.locator('button:text-is("A")').first().click();
  });
  await step("movie-detail", async () => go("/peliculas/900001"));
  await step("fix-match", async () => {
    await page.locator('button[aria-label*="orregir"], button[title*="orregir"]').first().click();
  });
  await step("series-detail", async () => go("/series/920001"));
  await step("documentary-detail", async () => go("/documentales/930001"));
  await step("downloads", async () => go("/descargas"));
  await step("watchlist", async () => go("/watchlist"));
  await step("watchlist-add", async () => {
    await page.locator('button[title="Agregar título"]').first().click();
  });
  await step("watchlist-detail", async () => go("/watchlist/940001"));
  for (const [group, label] of [["general", "General"], ["library", "Biblioteca"], ["connection", "Conexión"], ["notifications", "Avisos"], ["system", "Sistema"]]) {
    await step(`settings-${group}`, async () => {
      await go("/ajustes");
      await page.getByRole("button", { name: label, exact: true }).first().click();
      await page.waitForTimeout(200);
      for (const b of await page.locator('section[data-settings-group] > button[aria-expanded="false"]').all()) {
        if (await b.isVisible()) await b.click();
      }
    });
  }
  await step("users", async () => go("/usuarios"));
  await step("no-page-errors", async () => {
    if (pageErrors.length) throw new Error(pageErrors.join(" | "));
  });
} finally {
  await browser.close();
  server.close();
}

let failed = false;
for (const r of results) {
  if (r.error) {
    failed = true;
    console.log(`FAIL ${r.id}: ${r.error}`);
  } else if (r.wrapped.length) {
    failed = true;
    console.log(`FAIL ${r.id}: ${r.wrapped.length} wrapped label(s)`);
    for (const w of r.wrapped) console.log(`     <${w.tag}> "${w.text}" — ${w.reason}`);
  } else {
    console.log(`ok   ${r.id}`);
  }
}
process.exit(failed ? 1 : 0);
