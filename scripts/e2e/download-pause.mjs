#!/usr/bin/env node
// End-to-end check of pausing, resuming and cancelling downloads in web mode
// against a mocked API (same harness as redownload.mjs).
//
// Usage:
//   npm run build
//   node scripts/e2e/download-pause.mjs [--dist dist] [--port 4424] [--width 1440] [--shots <dir>] [--before]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. BOXTEAM_E2E_BROWSER can name the browser to use. Exits
// non-zero if any check failed. `--before` only takes screenshots.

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
const port = Number(args.port ?? 4424);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const before = args.before === true;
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

// ── Mocked API: a tiny download queue ───────────────────────────────────
const GB = 1024 ** 3;
const now = Date.now();
const item = (id, title, status, done, total, extra = {}) => ({
  id, ftp_path: `/media/${title}.mkv`, filename: `${title} (2026) (WEB-DL.2160P.HEVC.SPA.ENG.EAC3 5.1).mkv`,
  local_path: `/descargas/Peliculas/${title}.mkv`, media_title: title, status,
  bytes_done: done, bytes_total: total, attempt: 0, added_at_ms: now - id * 60_000, started_at_ms: now - 600_000, ...extra,
});
const downloads = [
  item(1, "Película de Prueba", "downloading", 5 * GB, 13 * GB),
  item(2, "Otra de Prueba", "downloading", 2 * GB, 8 * GB, { attempt: 2 }),
  item(3, "Tercera de Prueba", "queued", 0, 0, { started_at_ms: null }),
  item(4, "Cuarta de Prueba", "error", 3 * GB, 9 * GB, {
    error: "El servidor dejó de enviar datos durante 90 s. Al reanudar sigue por donde iba.",
    completed_at_ms: now - 60_000,
  }),
];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { items: [], paused: false, queue_mode: false },
};

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const page = await browser.newPage({
  viewport: { width, height: mobile ? 844 : 900 },
  deviceScaleFactor: 2,
  isMobile: mobile,
  hasTouch: mobile,
});
const pageErrors = [];
const posts = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.routeWebSocket(/\/api\/ws/, () => {});
await page.route(/\/api\//, (route) => {
  const req = route.request();
  const path = new URL(req.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  const action = path.match(/^\/api\/downloads\/(\d+)\/(pause|retry|cancel)$/);
  if (action) {
    posts.push(`${action[2]} ${action[1]}`);
    const d = downloads.find((x) => x.id === Number(action[1]));
    d.status = { pause: "paused", retry: "downloading", cancel: "cancelled" }[action[2]];
    d.error = null;
    if (action[2] === "cancel") d.bytes_done = 0;
    return json({ ok: true });
  }
  if (path === "/api/downloads") {
    if (downloads[0].status === "downloading") downloads[0].bytes_done += 60 * 1024 ** 2;
    return json(downloads);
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
const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`) });
};
const row = (title) => page.locator("article", { hasText: title });
const button = (title, name) => row(title).getByRole("button", { name, exact: true });

try {
  await page.goto(`http://localhost:${port}/descargas`);
  await row("Película de Prueba").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  await shot("01-downloads");

  await check("a cut download says it is reconnecting", async () => {
    await row("Otra de Prueba").getByText("Reconectando").waitFor();
    assert.equal(await row("Película de Prueba").getByText("Reconectando").count(), 0);
  });

  await check("pausing shows where it stopped and offers resume", async () => {
    await button("Película de Prueba", "Pausar").click();
    await row("Película de Prueba").getByText(/Pausada en .* al reanudar sigue desde ahí/).waitFor();
    assert.deepEqual(posts, ["pause 1"]);
    assert.equal(await button("Película de Prueba", "Pausar").count(), 0);
    await page.waitForTimeout(400);
    await shot("02-paused");
  });

  await check("a queued download can be paused too", async () => {
    await button("Tercera de Prueba", "Pausar").click();
    await row("Tercera de Prueba").getByText("no empezará hasta que la reanudes").waitFor();
  });

  await check("the paused filter lists only those", async () => {
    await page.getByRole("button", { name: /^Pausadas ?\d/ }).click();
    assert.equal(await page.locator("article").count(), 2);
    await page.getByRole("button", { name: /^Todo ?\d/ }).last().click();
  });

  await check("resume goes back to downloading", async () => {
    await button("Película de Prueba", "Reanudar").click();
    await button("Película de Prueba", "Pausar").waitFor();
    assert.equal(posts.at(-1), "retry 1");
  });

  await check("a failed download that got halfway offers resume", async () => {
    await row("Cuarta de Prueba").getByText("Llegó al 33%").waitFor();
    await button("Cuarta de Prueba", "Reanudar").waitFor();
  });

  await check("cancelling one with data asks first", async () => {
    const count = posts.length;
    await button("Película de Prueba", "Cancelar").click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText(/se borra lo que ya se había bajado/).waitFor();
    await page.waitForTimeout(300);
    await shot("03-cancel");
    assert.equal(posts.length, count, "nothing sent before confirming");
    await dialog.getByRole("button", { name: "Cancelar descarga" }).click();
    await page.waitForTimeout(300);
    assert.equal(posts.at(-1), "cancel 1");
  });

  await check("no page errors", async () => assert.deepEqual(pageErrors, []));
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message.split("\n")[0]}`);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
