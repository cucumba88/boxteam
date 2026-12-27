#!/usr/bin/env node
// End-to-end check of the first-run wizards (desktop and web) with several
// FTP accounts: one is enough, more are optional, and a save that stops
// halfway can be repeated without adding an account twice.
//
// Usage:
//   npm run build
//   node scripts/e2e/wizard-accounts.mjs [--dist dist] [--port 4422] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. Exits non-zero if any check failed.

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
const port = Number(args.port ?? 4422);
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

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const pageErrors = [];
let page;
let failed = false;
const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 4).join("\n     ")}`);
    await shot(`FAIL-${name.slice(0, 20).replace(/\W+/g, "-")}`);
  }
  await page?.close();
};

// ── Mocked backend, shared by both wizards ──────────────────────────────
let state;
const reset = () => {
  state = { config: null, accounts: [], calls: [], failOnce: "" };
};
const handle = (cmd, a) => {
  state.calls.push(cmd);
  switch (cmd) {
    case "test_tmdb_key": return true;
    case "has_config": return state.config != null;
    case "get_config": return state.config ?? {};
    case "test_ftp_connection": return null;
    case "ftp_list_root_dirs_preview":
      if (a.pass === "mala") throw "530 Login incorrect";
      return ["Peliculas", "Series"];
    case "save_config":
      state.config = a.config;
      state.accounts[0] ??= { id: 1, name: "Principal", color: "violet" };
      return null;
    case "get_ftp_accounts": return state.accounts;
    case "list_ftp_accounts": return state.accounts;
    case "save_ftp_account": {
      if (!state.config) throw "main account not saved yet";
      if (state.failOnce === a.account.name) {
        state.failOnce = "";
        throw "database is locked";
      }
      const id = a.account.id || state.accounts.length + 1;
      state.accounts = [...state.accounts.filter((x) => x.id !== id), { ...a.account, id }];
      return id;
    }
    case "list_peticiones_accounts": case "list_plex_titles": return [];
    case "get_plex_account": return { connected: false };
    case "get_notices": return { unread: 0, notices: [], off: [] };
    case "get_uploads": return { paused: false, queue_mode: false, items: [] };
    case "plugin:app|version": return "0.0.0-e2e";
    case "get_all_media": case "get_watchlist": case "get_downloads": case "get_quality_profiles": return [];
    default: return null;
  }
};

const newPage = async (viewport) => {
  page = await browser.newPage({ viewport, deviceScaleFactor: shots ? 2 : 1 });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
};
const openDesktop = async (viewport = { width: 1280, height: 900 }) => {
  reset();
  await newPage(viewport);
  await page.exposeFunction("__e2eInvoke", (cmd, a) => {
    try {
      return { ok: handle(cmd, a) };
    } catch (error) {
      return { error: String(error) };
    }
  });
  await page.addInitScript(() => {
    let cb = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      transformCallback: (fn) => ((window[`_${++cb}`] = fn), cb),
      convertFileSrc: (p) => p,
      invoke: async (cmd, a = {}) => {
        if (cmd.startsWith("plugin:event|")) return cb++;
        const r = await window.__e2eInvoke(cmd, JSON.parse(JSON.stringify(a)));
        if (r.error) throw r.error;
        return r.ok;
      },
    };
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByRole("button", { name: /Empezar configuración nueva/ }).first().click();
  await page.locator("#wiz-ftp-host").fill("ftp1.example.invalid");
  await page.locator("#wiz-ftp-user").fill("usuario");
  await page.locator("#wiz-ftp-pass").fill("clave");
};
const openWeb = async (role) => {
  reset();
  await newPage({ width: 1280, height: 900 });
  await page.routeWebSocket(/\/api\/ws/, () => {});
  const API = {
    "GET /api/settings/has-config": "has_config", "GET /api/settings": "get_config", "PUT /api/settings": "save_config",
    "POST /api/ftp/test": "test_ftp_connection", "POST /api/ftp/root-dirs": "ftp_list_root_dirs_preview",
    "GET /api/ftp/accounts": "get_ftp_accounts", "PUT /api/ftp/accounts": "save_ftp_account",
    "GET /api/ftp/accounts/names": "list_ftp_accounts", "GET /api/uploads": "get_uploads",
  };
  await page.route(/\/api\//, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body ?? null), contentType: "application/json" });
    if (path === "/api/server-info") return json({ bootstrap_required: false, has_config: state.config != null });
    if (path === "/api/auth/me") return json({ id: 1, email: "e2e@example.invalid", role, disabled: false });
    if (path === "/api/indexing/status") return json({ running: false });
    if (path === "/api/notices") return json({ unread: 0, notices: [], off: [] });
    const cmd = API[`${request.method()} ${path}`];
    if (!cmd) return json([]);
    const body = request.postData() ? request.postDataJSON() : {};
    try {
      return json(handle(cmd, cmd === "save_config" ? { config: body } : cmd === "save_ftp_account" ? { account: body } : body));
    } catch (error) {
      return json({ error: String(error) }, 500);
    }
  });
  await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByPlaceholder("192.168.1.100").fill("ftp1.example.invalid");
  await page.locator('input[autocomplete="username"]').fill("usuario");
  await page.locator('input[type="password"]').fill("clave");
};

const more = () => page.locator("[data-wizard-accounts]");
const another = () => more().getByRole("button", { name: "Añadir otra cuenta" });
const testMain = () => page.getByRole("button", { name: "Probar conexión", exact: true }).click();
const finishButton = () => page.getByRole("button", { name: "Guardar y abrir biblioteca" });
const library = () => page.getByRole("button", { name: /^Seguimiento/ }).first().waitFor();
const next = () => page.getByRole("button", { name: /^(Siguiente|Omitir por ahora)/ }).last().click();
const fillDialog = async (name, host, pass = "clave") => {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre").fill(name);
  await dialog.getByLabel("Host").fill(host);
  await dialog.getByLabel("Usuario").fill("usuario");
  await dialog.getByLabel("Contraseña").fill(pass);
  await dialog.getByRole("button", { name: "Guardar" }).click();
  return dialog;
};
const finishDesktop = async () => {
  await next();
  await page.locator("#wiz-tmdb-key").fill("0123456789abcdef0123456789abcdef");
  await page.getByRole("button", { name: "Validar key" }).click();
  await next();
  await page.locator("#wiz-dl-max").waitFor();
  await next();
  await next();
  await finishButton().waitFor();
};

await check("desktop: one account is enough, and the rest wait until it connects", async () => {
  await openDesktop();
  assert.equal(await another().isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Siguiente" }).isDisabled(), true);
  await testMain();
  await page.waitForFunction(() => !document.querySelector("[data-wizard-accounts] button").disabled);
  await finishDesktop();
  await finishButton().click();
  await library();
  assert.equal(state.config.ftp_host, "ftp1.example.invalid");
  assert.equal(state.accounts.length, 1);
});
await check("desktop: more accounts; a wrong one isn't accepted; a failed save can be repeated", async () => {
  await openDesktop();
  await testMain();
  await another().click();
  let dialog = await fillDialog("Principal", "ftp2.example.invalid");
  await dialog.getByText("Ya hay una cuenta con ese nombre.").waitFor();
  await fillDialog("Casa", "ftp1.example.invalid");
  await dialog.getByText("Ya tienes una cuenta con ese servidor").waitFor();
  await fillDialog("Casa", "ftp2.example.invalid", "mala");
  await dialog.getByText(/530/).waitFor();
  await shot("20-asistente-editor");
  await fillDialog("Casa", "ftp2.example.invalid");
  await dialog.waitFor({ state: "hidden" });
  // Saving the dialog must not submit the step behind it.
  assert.equal(await page.locator("#wiz-ftp-host").count(), 1);
  for (const [name, host] of [["Oficina", "ftp3.example.invalid"], ["Sobra", "ftp4.example.invalid"]]) {
    await another().click();
    await fillDialog(name, host);
    await dialog.waitFor({ state: "hidden" });
  }
  await more().getByRole("button", { name: "Quitar Sobra" }).click();
  await shot("21-asistente-cuentas");
  assert.equal(state.calls.includes("save_ftp_account"), false);
  await finishDesktop();
  await page.getByText("usuario@ftp3.example.invalid").waitFor();
  await shot("22-asistente-resumen");
  state.failOnce = "Oficina";
  const finish = finishButton();
  await finish.click();
  await page.getByText("database is locked").waitFor();
  await finish.click();
  await library();
  assert.deepEqual(state.accounts.map((a) => a.name), ["Principal", "Casa", "Oficina"]);
  assert.equal(new Set(state.accounts.map((a) => a.color)).size, 3);
  assert.match(state.accounts[1].folder_types, /Peliculas/);
});
await check("phone width: the list fits", async () => {
  await openDesktop({ width: 390, height: 844 });
  await testMain();
  await another().click();
  await fillDialog("Servidor de la oficina", "ftp2.example.invalid");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  await shot("23-asistente-movil");
  assert.ok(wide <= 390, `page is ${wide}px wide`);
});
await check("web admin: adds a second account", async () => {
  await openWeb("admin");
  await testMain();
  await another().click();
  await fillDialog("Casa", "ftp2.example.invalid");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await shot("24-asistente-web");
  await next();
  await page.getByPlaceholder(/API key v3/).fill("0123456789abcdef0123456789abcdef");
  await page.getByRole("button", { name: /Guardar|Finalizar|Empezar/ }).last().click();
  await library();
  assert.deepEqual(state.accounts.map((a) => a.name), ["Principal", "Casa"]);
});
await check("web, not an admin: only the first account", async () => {
  await openWeb("user");
  await testMain();
  await page.getByText("Conexión correcta").waitFor();
  assert.equal(await more().count(), 0);
});
page = null;
await check("no page errors", async () => assert.deepEqual(pageErrors, []));

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
