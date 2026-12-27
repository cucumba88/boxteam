#!/usr/bin/env node
// Reminder to link Telegram, in web mode against a mocked API: a strip on
// every page and a dot on the bell, only with a request server set up and
// while this person has no Telegram there. Closing the strip hides it for a
// week; the dot stays.
//
// Usage:
//   npm run build
//   node scripts/e2e/telegram-reminder.mjs [--dist dist] [--port 4432] [--width 1440] [--shots <dir>]
//
// Playwright: from NODE_PATH or a local install (PW_CHROME = browser binary).
// Exits non-zero if any check failed.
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


// ── Mocked API ──────────────────────────────────────────────────────────
const SERVER = "https://peticiones.example.invalid";
const link = (connected, role = "user") => ({ account_id: 1, server_url: SERVER, connected, username: connected ? "pablo" : null, role: connected ? role : null });
let links = [];
let profile = null;
let telegramLogin = true;
let unread = 0;
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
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
await page.route(/\/api\//, (route) => {
  const path = new URL(route.request().url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/notices") return json({ unread, notices: [], off: [] });
  if (path === "/api/peticiones/accounts") return json(links);
  if (path === "/api/peticiones/login") return json({ telegram: telegramLogin });
  if (path === "/api/peticiones/profile") return json(profile);
  if (path.startsWith("/api/peticiones/login/telegram")) {
    return json({ bot: "BoxTeamBot", code: "K7QM-4XPA", command: "/vincular K7QM-4XPA", link: "https://t.me/x", expires_in: 600, state: "waiting", seen: false });
  }
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
// The dialog that opens by itself once is another matter: peticiones.mjs.
await page.addInitScript(() => {
  (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
  localStorage.setItem("boxteam.cuenta.telegramLater", "1");
});

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
  }
};
const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}${mobile ? "-mobile" : ""}.png`) });
};

const strip = page.getByRole("region", { name: "Conecta tu Telegram" });
const bell = page.locator(".notices-bell");
const dot = page.locator(".notices-bell-dot");
const open = async (path = "/") => {
  await page.goto(`http://localhost:${port}${path}`);
  await bell.first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
};
const nothing = async () => {
  await open();
  assert.deepEqual([await strip.count(), await dot.count()], [0, 0]);
};

try {
  await check("nothing without a request server", nothing);
  links = [link(false)];
  await check("nothing when the server doesn't take Telegram", async () => {
    telegramLogin = false;
    await nothing();
    telegramLogin = true;
  });
  await check("a strip on every page, and a dot on the bell", async () => {
    for (const path of ["/", "/peliculas", "/descargas", "/peticiones", "/estadisticas", "/ajustes"]) {
      await open(path);
      assert.ok(await strip.isVisible(), path);
      assert.equal(await dot.count(), 1, path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path}: sideways scroll`);
      if (path === "/" || path === "/ajustes") await shot(path === "/" ? "01-franja" : "02-ajustes");
    }
  });
  await check("its button opens the Telegram dialog", async () => {
    await strip.getByRole("button", { name: "Conectar" }).click();
    await page.getByRole("dialog", { name: "Conecta tu Telegram" }).waitFor();
    await page.keyboard.press("Escape");
  });
  await check("closed, it stays away for a week and the dot stays", async () => {
    await strip.getByRole("button", { name: "Recordármelo en una semana" }).click();
    assert.equal(await strip.count(), 0);
    await open();
    assert.deepEqual([await strip.count(), await dot.count()], [0, 1]);
  });
  await check("the bell opens the dialog too", async () => {
    await bell.first().click();
    await shot("03-campana");
    await page.locator(".notices-telegram").click();
    await page.getByRole("dialog", { name: "Conecta tu Telegram" }).waitFor();
    await page.keyboard.press("Escape");
    // Its history entry goes away a moment later.
    await page.waitForFunction(() => !history.state?.overlay);
  });
  await check("with unread notices the bell shows their count", async () => {
    unread = 3;
    await open();
    assert.deepEqual([await dot.count(), await page.locator(".notices-bell-count").textContent()], [0, "3"]);
    unread = 0;
  });
  await check("a week later it is back", async () => {
    await page.evaluate(() => localStorage.setItem("boxteam.cuenta.telegramStrip.1", String(Date.now() - 7 * 86400e3 - 1)));
    await open();
    assert.equal(await strip.count(), 1);
  });
  await check("a password account without Telegram is reminded too", async () => {
    links = [link(true)];
    profile = { username: "pablo", role: "user", telegram_linked: false };
    await open();
    assert.deepEqual([await strip.count(), await dot.count()], [1, 1]);
  });
  await check("not once linked, nor to staff", async () => {
    profile = { username: "pablo", role: "user", telegram_linked: true };
    await nothing();
    links = [link(true, "owner")];
    profile = { username: "pablo", role: "owner", telegram_linked: false };
    await nothing();
  });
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
