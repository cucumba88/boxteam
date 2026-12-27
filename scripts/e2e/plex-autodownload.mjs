#!/usr/bin/env node
// Automatic download of what is added to the Plex list (Settings → Conexión →
// Tu lista de Plex), in web mode against a mocked API: off by default, only
// in automatic mode, with its quality profile, changing it, creating one from
// there (with --no-profiles, the first one) and turning it off.
//
// Usage:
//   npm run build
//   node scripts/e2e/plex-autodownload.mjs [--dist dist] [--port 4431] [--width 1440] [--shots <dir>] [--no-profiles]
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
const port = Number(args.port ?? 4431);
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
const noProfiles = args["no-profiles"] === true;
const PROFILE = { prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]" };
let profiles = noProfiles ? [] : [{ id: 1, name: "Cualquiera", ...PROFILE }, { id: 2, name: "4K HDR", ...PROFILE, preferred_resolution: "2160P" }];
let plex = {
  connected: true, ended: false, username: "pablo", mode: "ask", account_id: null, quality: "hd", auto_download: false, profile_id: null,
};
const puts = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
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
await page.route(/\/api\//, (route) => {
  const r = route.request();
  const path = new URL(r.url()).pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/plex" && r.method() === "PUT") {
    const b = r.postDataJSON();
    puts.push(b);
    // As the backend does: what doesn't come stays as it was.
    plex = { ...plex, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v != null)) };
    return json(plex);
  }
  if (path === "/api/plex") return json(plex);
  if (path === "/api/quality-profiles" && r.method() === "POST") {
    const p = { id: 7, ...PROFILE, ...r.postDataJSON() };
    profiles = [...profiles, p];
    return json(p);
  }
  if (path === "/api/quality-profiles") return json(profiles);
  return json(STATIC[path] ?? []);
});
page.setDefaultTimeout(5000);
await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));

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

const toggle = page.getByRole("switch", { name: "Descargar automáticamente" });
const select = page.getByLabel("Perfil de calidad", { exact: true });
const open = async () => {
  await page.goto(`http://localhost:${port}/ajustes`);
  await page.getByRole("button", { name: /^Conexión/ }).first().click({ timeout: 30_000 });
  await page.getByText("Cuando añades algo a tu lista").scrollIntoViewIfNeeded();
};

try {
  await open();
  await check("it only shows in automatic mode, and off", async () => {
    assert.equal(await toggle.count(), 0);
    await page.getByRole("radio", { name: /^Automático/ }).click();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await select.count(), 0);
    assert.deepEqual([puts.at(-1).mode, puts.at(-1).auto_download], ["auto", null]);
    await toggle.scrollIntoViewIfNeeded();
    await shot("01-apagado");
  });
  if (noProfiles) {
    await check("with no profile it asks for one, and nothing is on until it exists", async () => {
      const n = puts.length;
      await toggle.click();
      await page.getByText("Crea tu primer perfil de calidad").waitFor();
      assert.equal(puts.length, n);
      await page.getByText("Crea tu primer perfil de calidad").scrollIntoViewIfNeeded();
      await shot("04-primer-perfil");
    });
  } else {
    await check("turning it on picks a profile, which can be changed", async () => {
      await toggle.click();
      await select.waitFor();
      await page.waitForTimeout(300);
      assert.deepEqual([puts.at(-1).auto_download, puts.at(-1).profile_id], [true, 1]);
      await select.selectOption("2");
      await page.waitForTimeout(300);
      assert.deepEqual([puts.at(-1).auto_download, puts.at(-1).profile_id], [true, 2]);
      await select.scrollIntoViewIfNeeded();
      await shot("02-encendido");
    });
    await page.getByRole("button", { name: "+ Nuevo perfil" }).click().catch(() => undefined);
  }
  await check("a profile made here is the one it uses", async () => {
    const group = page.getByRole("group", { name: "Nuevo perfil de calidad" });
    await group.locator("input").first().fill("Mi perfil");
    await group.scrollIntoViewIfNeeded();
    await shot("03-crear-perfil");
    await group.getByRole("button", { name: "Crear perfil" }).click();
    await select.waitFor();
    await page.waitForTimeout(300);
    assert.equal(await select.inputValue(), "7");
    assert.deepEqual([puts.at(-1).auto_download, puts.at(-1).profile_id], [true, 7]);
  });
  await check("it is still there after reloading, and other options don't touch it", async () => {
    await open();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await page.waitForTimeout(300);
    assert.equal(await select.inputValue(), "7");
    await page.getByLabel("Calidad que pide").selectOption("uhd");
    await page.waitForTimeout(300);
    assert.deepEqual([plex.quality, plex.auto_download, plex.profile_id], ["uhd", true, 7]);
  });
  await check("it turns off", async () => {
    await toggle.click();
    await page.waitForTimeout(300);
    assert.equal(plex.auto_download, false);
    assert.equal(await select.count(), 0);
  });
  await check("no sideways scroll", async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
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
