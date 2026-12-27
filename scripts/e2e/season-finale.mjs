#!/usr/bin/env node
// End-to-end check of the season finale switch in Ajustes › Telegram (web
// mode, mocked API) and of "Es el final de temporada" in the upload form
// (desktop mode, mocked Tauri IPC).
//
// Usage:
//   npm run build
//   node scripts/e2e/season-finale.mjs [--dist dist] [--port 4423] [--shots <dir>] [--browser <path>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH.
// Exits non-zero if any check failed.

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
const port = Number(args.port ?? 4423);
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

const executablePath = args.browser ?? process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 4).join("\n     ")}`);
  }
};
const newPage = async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  page.setDefaultTimeout(10_000);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  return page;
};
const settings = {
  ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es",
  telegram_bot_token: "", telegram_chat_id: "", telegram_mark_4k: true, telegram_season_finale: true,
};

try {
  // ── Ajustes › Telegram ────────────────────────────────────────────────
  await check("Ajustes › Telegram has the switch, on by default, and saves it", async () => {
    const page = await newPage();
    const saved = [];
    const answers = {
      "/api/server-info": { bootstrap_required: false, has_config: true },
      "/api/notices": { unread: 0, notices: [], off: [] },
      "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
      "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
      "/api/settings/has-config": true,
      "/api/settings": settings,
      "/api/indexing/status": { running: false },
      "/api/uploads": { items: [], paused: false, queue_mode: false },
    };
    await page.routeWebSocket(/\/api\/ws/, () => {});
    await page.route(/\/api\//, (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === "/api/settings" && req.method() !== "GET") saved.push(req.postDataJSON());
      return route.fulfill({ body: JSON.stringify(answers[path] ?? []), contentType: "application/json" });
    });
    await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));
    await page.goto(`http://localhost:${port}/ajustes`);
    // Not the bell, which has the same name.
    await page.getByRole("button", { name: /^Avisos/ }).nth(1).click();
    await page.getByRole("button", { name: /^Notificaciones/ }).last().click();
    const channelTab = page.getByRole("button", { name: "Canal de anuncios", exact: true });
    await channelTab.click();
    const toggle = page.getByRole("switch", { name: "Avisar del final de temporada" });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: join(shots, "01-ajustes-telegram.png") });
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await page.getByRole("button", { name: /^Guardar/ }).first().click();
    await page.waitForTimeout(500);
    const last = JSON.stringify(saved.at(-1) ?? null);
    assert.match(last, /"telegram_season_finale":false/);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  // ── Upload form (desktop) ─────────────────────────────────────────────
  await check("the upload form queues the hand-made mark, only for single episodes", async () => {
    const page = await newPage();
    await page.addInitScript((cfg) => {
    localStorage.setItem("boxteam.welcome.v1", "1");
      const calls = (window.__tauriCalls = []);
      const name = "Infamia (2026) S01E06 WEB DL 1080p.mkv";
      const answers = {
        list_peticiones_accounts: [], get_plex_account: { connected: false }, list_plex_titles: [], get_notices: { unread: 0, notices: [], off: [] }, has_config: true, get_settings: cfg, load_config: cfg, get_config: cfg,
        check_ftp_write_permission: true, get_all_media: [], get_watchlist: [], get_downloads: [], get_quality_profiles: [],
        get_uploads: { paused: false, queue_mode: false, items: [] },
        is_portable_mode: false, get_db_path: "/tmp/e2e/library.db", "plugin:app|version": "0.0.0-e2e",
        "plugin:dialog|open": [`/Users/e2e/${name}`], check_ffprobe: true, is_ffprobe_available: true,
        analyze_local_file: {
          resolution: "1080p", width: 1920, height: 1080, codec: "AVC", video_bitrate_kbps: 8800,
          audio_tracks: [{ codec: "EAC3", language: "spa", channels: 6, is_default: true, bitrate_kbps: 640 }],
          languages: ["spa"], hdr: null, duration_secs: 3060, size_bytes: 3690000000, format: "matroska", subtitle_tracks: [],
        },
        suggest_upload_destination: {
          dest: "/media/Series/Infamia (2026) S01", media_type: "tv", detected_title: "Infamia",
          detected_season: 1, detected_episode: 6, detected_year: 2026, detected_release_type: "WEB-DL",
          detected_resolution: "1080p", detected_codec: "AVC", detected_audio_codec: "EAC3", detected_languages: ["SPA"],
          detected_hdr: null, movie_dest: "/media/Peliculas", tv_dest: "/media/Series", tv_category_dest: "/media/Series", folder_options: [],
        },
        search_tmdb: [{ id: 315222, imdb_id: null, title: "Infamia", title_en: null, release_date: "2026-11-13", overview: null, overview_en: null, poster_path: null, poster_path_en: null, vote_average: 8.1, genre_ids: [] }], queue_upload: 1,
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
          return cmd in answers ? answers[cmd] : null;
        },
      };
    }, settings);
    const queued = () => page.evaluate(() => window.__tauriCalls.filter(([c]) => c === "queue_upload").map(([, a]) => a));
    const openForm = async () => {
      await page.getByRole("button", { name: "Subir archivos" }).first().click();
      await page.getByText("Archivos de vídeo").click();
      await page.getByRole("button", { name: "Siguiente" }).click();
    };
    const toggle = page.getByRole("switch", { name: "Es el final de temporada" });
    const queue = () => page.getByRole("button", { name: "Añadir a la cola" }).click();
    await page.goto(`http://localhost:${port}/`);
    await page.getByRole("button", { name: /^Transferencias/ }).first().click();
    await page.locator(".section-tab", { hasText: "Subidas" }).click();
    await openForm();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await toggle.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: join(shots, "02-formulario-subida.png") });
    await queue();
    await toggle.waitFor({ state: "detached" });
    assert.equal((await queued()).at(-1).seasonFinale, true);

    // Marked, then switched to a whole season: the mark is dropped.
    await openForm();
    await toggle.click();
    await page.getByRole("button", { name: /Temporada/ }).first().click();
    await toggle.waitFor({ state: "detached" });
    await queue();
    await page.waitForTimeout(300);
    assert.equal((await queued()).at(-1).seasonFinale, false);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
