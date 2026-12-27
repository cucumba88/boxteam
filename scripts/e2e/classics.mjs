#!/usr/bin/env node
// End-to-end check of «Películas clásicas» and «Series clásicas» in web mode against a mocked
// API (same harness as poster-best-version.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/classics.mjs [--dist dist] [--port 4437] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Set BOXTEAM_E2E_BROWSER to use an installed Chromium browser.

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
const port = Number(args.port ?? 4437);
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

// ── Mocked API (made-up titles) ─────────────────────────────────────────
const film = (id, title, year, media_type, folder, extra = {}) => {
  const resolution = extra.resolution ?? "1080P";
  const filename = `${title} (${year}.BDRIP.${resolution}.HEVC.SPA.ENG.AC3 2.0).mkv`;
  return {
    id, title, year, media_type, tmdb_type: "movie", tmdb_id: 980000 + id, tmdb_title: title, tmdb_year: String(year),
    tmdb_release_date: `${year}-05-01`, tmdb_poster: `/p${id}.svg`, tmdb_rating: 7 + (id % 3) / 2, tmdb_genres: "[18]",
    resolution, codec: "HEVC", release_type: "BDRip", indexed_at: `2026-12-${10 + id}T10:00:00Z`,
    filename, ftp_path: `/media/${folder}/${filename}`, size_bytes: 6e9, ...extra,
  };
};
const CLASSICS = "Peliclas Clasicas"; // with a typo, like the real one
const CLASSIC_SERIES = "Series Clasicas";
const classics = [
  film(1, "El faro de medianoche", 1947, "classic", CLASSICS),
  film(2, "Una carta sin sello", 1952, "classic", CLASSICS),
  film(3, "La ciudad callada", 1939, "classic", CLASSICS),
  film(4, "El último tranvía", 1958, "classic", CLASSICS),
  film(5, "Noches de abril", 1961, "classic", CLASSICS),
];
const episode = (id, title, year, media_type, folder, tmdb_id, number) => {
  const filename = `${title} (${year}) S01E0${number} DVDRip 1080p.mkv`;
  return {
    ...film(id, title, year, media_type, folder), tmdb_type: "tv", tmdb_id, tmdb_poster: `/p${tmdb_id - 990000}.svg`, season: 1, episode: number,
    filename, ftp_path: `/media/${folder}/${title} (${year}) S01/${filename}`, size_bytes: 1e9,
  };
};
const media = [
  ...classics,
  episode(11, "La posada del cruce", 1964, "classic_tv", CLASSIC_SERIES, 990011, 1),
  episode(12, "La posada del cruce", 1964, "classic_tv", CLASSIC_SERIES, 990011, 2),
  episode(13, "Doctor Salvatierra", 1971, "classic_tv", CLASSIC_SERIES, 990013, 1),
  episode(14, "Turno de noche", 2025, "tv", "Series HD 1080p", 990014, 1),
  // Another copy of the first one, in a regular films folder.
  film(6, "El faro de medianoche", 1947, "movie", "Peliculas UHDRemux 2160p", { tmdb_id: 980001, tmdb_poster: "/p1.svg", resolution: "2160P" }),
  film(7, "Órbita baja", 2026, "movie", "Peliculas BDrip 1080p X265"),
  film(8, "Los mapas del agua", 2025, "movie", "Peliculas BDrip 1080p X265"),
];
const svg = (id) => {
  const f = media.find((m) => m.id === id);
  const grey = f.year < 1980;
  const [a, b] = grey ? ["#8b867c", "#25231f"] : ["#2f7fb5", "#1b1f4a"];
  const words = f.title.split(" ").reduce((l, w) => (l.at(-1) && (l.at(-1) + w).length < 12 ? [...l.slice(0, -1), `${l.at(-1)} ${w}`] : [...l, w]), []);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="${90 + id * 28}" cy="170" r="70" fill="#fff" opacity=".18"/>${words.map((w, i) => `<text x="28" y="${330 + i * 42}" font-family="Georgia" font-size="36" fill="#fff">${w}</text>`).join("")}</svg>`;
};

let settings = {
  ftp_host: "ftp.example.invalid", ftp_port: 21, ftp_user: "u", ftp_pass: "", ftp_root: "/media", tmdb_api_key: "x",
  default_language: "es", folder_types: "{}", max_concurrent_downloads: 2, alphabetical_subfolders: true, genre_destinations: "[]",
  download_folder: "/descargas", movie_destination: "", classic_destination: "", classic_tv_destination: "", tv_destination: "", documentary_destination: "",
};
const account = {
  id: 1, name: "Principal", color: "violet", allow_uploads: true, is_default: true, host: "ftp.example.invalid", port: 21,
  user: "u", pass: "", root: "/media", tls: false, tls_accept_invalid_certs: false, count_peticiones: true, notify_telegram: true,
  peticiones_url: "", telegram_bot_token: "", telegram_chat_id: "", last_indexed_at: null, last_error: null,
  folder_types: JSON.stringify({ "Peliculas BDrip 1080p X265": "movie", "Peliculas y Series mas antiguas": "mixed", "Series HD 1080p": "tv" }),
};
const STATIC = {
  "/api/ftp/accounts": [account],
  "/api/ftp/accounts/names": [account],
  "/api/ftp/root-dirs": [CLASSICS, CLASSIC_SERIES, "Peliculas BDrip 1080p X265", "Peliculas y Series mas antiguas", "Series HD 1080p"],
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/indexing/status": { running: false },
};

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const pageErrors = [];
const open = async (viewport) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route("**/image.tmdb.org/**", (route) => {
    const id = Number(/p(\d+)\.svg/.exec(route.request().url())?.[1] ?? 1);
    return route.fulfill({ body: svg(id), contentType: "image/svg+xml" });
  });
  await page.route(/\/api\//, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
    if (path === "/api/settings") {
      if (request.method() !== "GET") settings = { ...settings, ...(request.postDataJSON()?.config ?? request.postDataJSON()) };
      return json(settings);
    }
    if (path === "/api/media") return json(media);
    if (path === "/api/media/badges") return json({});
    return json(STATIC[path] ?? []);
  });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
    localStorage.setItem("boxteam.language", "es");
  });
  return page;
};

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
const shot = async (page, name) => {
  await page.waitForTimeout(500);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const cards = (page) => page.locator(".media-card");

try {
  const page = await open({ width: 1440, height: 900 });
  await page.goto(`http://localhost:${port}/peliculas-clasicas`);
  await cards(page).first().waitFor({ timeout: 30_000 });

  await check("the section lists only the classics", async () => {
    assert.equal(await cards(page).count(), classics.length);
    assert.equal(await cards(page).filter({ hasText: "Órbita baja" }).count(), 0);
  });
  await shot(page, "01-peliculas-clasicas");

  await check("a classic opens as a film, with its copies in other folders", async () => {
    await cards(page).filter({ hasText: "El faro de medianoche" }).click();
    await page.locator("[data-version-row]").first().waitFor();
    assert.equal(await page.locator("[data-version-row]").count(), 2);
    assert.equal(new URL(page.url()).pathname, "/peliculas-clasicas/980001");
  });
  await shot(page, "03-ficha");

  await check("the address of v0.27.0 still opens the section", async () => {
    await page.goto(`http://localhost:${port}/cine-clasico`);
    await cards(page).filter({ hasText: "La ciudad callada" }).waitFor();
    assert.equal(await cards(page).count(), classics.length);
  });

  await check("Series clásicas groups its episodes, and Series leaves them out", async () => {
    await page.goto(`http://localhost:${port}/series-clasicas`);
    await cards(page).filter({ hasText: "Doctor Salvatierra" }).waitFor();
    assert.equal(await cards(page).count(), 2);
    await shot(page, "02-series-clasicas");
    await cards(page).filter({ hasText: "La posada del cruce" }).click();
    await page.waitForURL("**/series-clasicas/990011");
    await page.getByText(/E0?2/).first().waitFor();
    await page.reload();
    await page.getByText(/E0?2/).first().waitFor();
    await page.goto(`http://localhost:${port}/series`);
    await cards(page).filter({ hasText: "Turno de noche" }).waitFor();
    assert.equal(await cards(page).count(), 1);
  });

  await check("Películas no longer mixes them in", async () => {
    await page.goto(`http://localhost:${port}/peliculas`);
    await cards(page).filter({ hasText: "Órbita baja" }).waitFor();
    assert.equal(await cards(page).filter({ hasText: "La ciudad callada" }).count(), 0);
  });

  await check("Settings offers a folder of its own, empty by default", async () => {
    await page.goto(`http://localhost:${port}/ajustes`);
    await page.locator(".settings-overlay").getByRole("button", { name: /^Biblioteca/ }).first().click();
    await page.getByRole("button", { name: /^Enrutamiento de carpetas/ }).last().click();
    const input = page.getByPlaceholder("Vacío: la misma carpeta que Películas");
    await input.scrollIntoViewIfNeeded();
    assert.equal(await input.inputValue(), "");
    assert.equal(await page.getByPlaceholder("Vacío: la misma carpeta que Series").inputValue(), "");
  });
  await shot(page, "04-ajustes");

  await check("the FTP account offers it as a folder type and recognises the folder", async () => {
    await page.goto(`http://localhost:${port}/ajustes`);
    await page.getByRole("button", { name: /^Conexión/ }).first().click();
    await page.getByRole("button", { name: "Editar Principal" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /^Carpetas/ }).click();
    await dialog.getByRole("button", { name: "Probar conexión y ver carpetas" }).click();
    const type = (dir) => dialog.locator("label", { hasText: dir }).locator("select");
    await type(CLASSICS).waitFor();
    assert.equal(await type(CLASSICS).inputValue(), "classic");
    assert.equal(await type(CLASSIC_SERIES).inputValue(), "classic_tv");
    assert.equal(await type("mas antiguas").inputValue(), "mixed");
    await type("mas antiguas").selectOption({ label: "Películas clásicas" });
    assert.equal(await type("mas antiguas").inputValue(), "classic");
    await type("mas antiguas").selectOption("mixed");
    await type("Series HD 1080p").scrollIntoViewIfNeeded();
  });
  await shot(page, "05-cuenta-ftp");

  const phone = await open({ width: 390, height: 844 });
  await phone.goto(`http://localhost:${port}/peliculas-clasicas`);
  await cards(phone).first().waitFor();
  await check("it fits on a phone", async () => {
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
  await shot(phone, "06-movil");

  // ── Upload form (desktop) ───────────────────────────────────────────
  const SERIES = "/media/Series/Temporadas en emision";
  for (const { name, label, dest, tv } of [
    { name: "sends a classic film to its folder", label: "Película clásica", dest: `/media/${CLASSICS}` },
    { name: "sends a classic series to its folder", label: "Serie clásica", dest: `/media/${CLASSIC_SERIES}`, tv: true },
    { name: "offers no classics without a folder for them", label: "clásica", dest: "" },
  ]) {
    await check(`the upload form ${name}`, async () => {
      const desk = await open({ width: 1440, height: 900 });
      await desk.addInitScript(({ cfg, dest, tv, SERIES }) => {
        const answers = {
          list_peticiones_accounts: [], get_plex_account: { connected: false }, list_plex_titles: [],
          get_notices: { unread: 0, notices: [], off: [] }, has_config: true, get_settings: cfg, load_config: cfg, get_config: cfg,
          check_ftp_write_permission: true, get_all_media: [], get_watchlist: [], get_downloads: [], get_quality_profiles: [],
          get_uploads: { paused: false, queue_mode: false, items: [] }, is_portable_mode: false,
          get_db_path: "/tmp/e2e/library.db", "plugin:app|version": "0.0.0-e2e",
          "plugin:dialog|open": [tv ? "/Users/e2e/Doctor Salvatierra (1971) S01E02 DVDRip 1080p.mkv" : "/Users/e2e/La ciudad callada (1939) BDRip 1080p.mkv"],
          check_ffprobe: true, is_ffprobe_available: true, search_tmdb: [], queue_upload: 1,
          analyze_local_file: {
            resolution: "1080p", width: 1440, height: 1080, codec: "HEVC", audio_tracks: [], languages: ["spa"], hdr: null,
            duration_secs: 5400, size_bytes: 6e9, format: "matroska", subtitle_tracks: [],
          },
          suggest_upload_destination: {
            dest: tv ? SERIES : "/media/Peliculas", media_type: tv ? "tv" : "movie",
            detected_title: tv ? "Doctor Salvatierra" : "La ciudad callada", detected_season: tv ? 1 : null,
            detected_episode: tv ? 2 : null, detected_year: tv ? 1971 : 1939, detected_release_type: "BDRip", detected_resolution: "1080p",
            detected_codec: "HEVC", detected_audio_codec: null, detected_languages: ["SPA"], detected_hdr: null,
            movie_dest: "/media/Peliculas", classic_dest: tv ? "" : dest, classic_tv_dest: tv ? dest : "",
            tv_dest: "/media/Series", tv_category_dest: SERIES,
            folder_options: [],
          },
        };
        let cb = 0;
        window.__uploads = [];
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
          transformCallback: (fn) => ((window[`_${++cb}`] = fn), cb),
          convertFileSrc: (p) => p,
          invoke: async (cmd, a = {}) => {
            if (cmd === "queue_upload") window.__uploads.push(a);
            if (cmd.startsWith("plugin:event|")) return cb++;
            return cmd in answers ? answers[cmd] : null;
          },
        };
      }, { cfg: settings, dest, tv, SERIES });
      await desk.goto(`http://localhost:${port}/`);
      await desk.getByRole("button", { name: /^Transferencias/ }).first().click();
      await desk.locator(".section-tab", { hasText: "Subidas" }).click();
      await desk.getByRole("button", { name: "Subir archivos" }).first().click();
      await desk.getByText("Archivos de vídeo").click();
      await desk.getByRole("button", { name: "Siguiente" }).click();
      await desk.getByText("TIPO DE CONTENIDO").waitFor();
      const kinds = desk.getByText("TIPO DE CONTENIDO").locator("..").getByRole("button", { name: label });
      assert.equal(await kinds.count(), dest ? 1 : 0);
      if (dest) {
        await kinds.click();
        await shot(desk, tv ? "08-subida-serie" : "07-subida-pelicula");
        await desk.getByRole("button", { name: "Añadir a la cola" }).click();
        await desk.waitForTimeout(300);
        const sent = JSON.stringify(await desk.evaluate(() => window.__uploads));
        assert.ok(sent.includes(tv ? `"${dest}/Doctor Salvatierra` : `"${dest}`), sent);
        assert.ok(!sent.includes("Temporadas"), sent);
      }
      await desk.close();
    });
  }

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
