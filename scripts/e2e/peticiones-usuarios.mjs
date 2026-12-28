#!/usr/bin/env node
// Asking without a Telegram of one's own, in web mode against a mocked API
// (same harness as peticiones.mjs): a user asks in the admin's name unless
// the admin picks «Con su propio Telegram» in Usuarios, and the admin says
// yes or no on top of Peticiones.
//
// Usage:
//   npm run build
//   node scripts/e2e/peticiones-usuarios.mjs [--dist dist] [--port 4431] [--width 1440] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install (playwright or playwright-core; PW_CHROME = browser binary).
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
const t0 = Math.floor(Date.now() / 1000);
const DAY = 86400;
const URL_ = "https://peticiones.example.invalid";
const ADMIN = { id: 1, email: "pablo@example.invalid", role: "admin", is_active: true };
const MARTA = { id: 2, email: "marta@example.invalid", role: "user", is_active: true };
let me = ADMIN;
/** How marta asks: what she gets without anyone choosing it. */
let permission = "approval";
/** Whether the admin has an account to lend. */
let lent = true;
const puts = [];
const answers = [];
const req = (id, title, year, status, by, votes, voted, extra = {}) => ({
  id, account_id: 1, media_type: "movie", tmdb_id: 1000 + Math.abs(id), season: null, title, year, poster_path: `/p${Math.abs(id)}.jpg`,
  status, reject_reason: null, created_by: by, created_at: t0 - DAY, updated_at: t0, votes, voted_by_me: voted,
  admin_note: null, admin_note_at: null, uploaded_at: null, votes_hd: votes, votes_uhd: 0, my_quality: voted ? "hd" : null, my_note: null, waiting: false, ...extra,
});
let group = [req(1, "Dune: Parte dos", 2024, "pending", "laura", 3, false), req(2, "Oppenheimer", 2023, "accepted", "javi", 2, false)];
/** Marta's asks: { id, tmdb_id, title, state, quality, note, reason }. */
let asks = [];
let notices = [];
const listOf = () => {
  if (me === ADMIN) {
    return group.map((r) => ({ ...r, voters: [{ username: r.created_by, quality: "hd", note: null }], asked_for: r.forMarta ? [MARTA.email] : undefined }));
  }
  const own = asks
    .filter((a) => a.state !== "sent")
    .map((a) => req(-a.id, a.title, 2024, a.state === "rejected" ? "rejected" : "pending", "marta", 0, true, {
      tmdb_id: a.tmdb_id, poster_path: "/p4.jpg", waiting: a.state === "waiting", reject_reason: a.reason ?? null,
      votes_hd: a.quality === "hd" ? 1 : 0, votes_uhd: a.quality === "uhd" ? 1 : 0, my_quality: a.quality, my_note: a.note,
    }));
  return [...own, ...group.map((r) => ({ ...r, voted_by_me: Boolean(r.forMarta) }))];
};
const linkOf = () => {
  const base = { account_id: 1, server_url: URL_ };
  if (me === ADMIN) return { ...base, connected: true, username: "pablo", role: "owner" };
  if (permission === "off") return { ...base, connected: false, username: null, role: null };
  if (!lent) return { ...base, connected: false, username: null, role: null, guest: true };
  return { ...base, guest: true, connected: true, username: null, role: "user", through: { username: "pablo", approval: permission === "approval" } };
};
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", peticiones_url: URL_ },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/users": [ADMIN, MARTA],
  "/api/peticiones/login": { telegram: true },
  "/api/peticiones/profile": { username: "pablo", role: "owner", telegram_linked: true },
  "/api/ftp/accounts/names": [{ id: 1, name: "FTP", color: "violet" }],
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const sockets = new Set();
await page.routeWebSocket(/\/api\/ws/, (ws) => {
  sockets.add(ws);
  ws.onClose(() => sockets.delete(ws));
});
/** What the backend tells every open view. */
const changed = () => {
  for (const ws of sockets) ws.send(JSON.stringify({ event: "household:changed", payload: {} }));
};
const posters = ["#5b4bd6", "#c8932a", "#3db07e", "#e05555", "#0ea5e9"];
await page.route("**/image.tmdb.org/**", (route) => {
  const n = Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${posters[(n - 1) % 5]}"/><stop offset="1" stop-color="#111"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/></svg>`;
  return route.fulfill({ body: svg, contentType: "image/svg+xml" });
});
await page.route(/\/api\//, (route) => {
  const r = route.request();
  const path = new URL(r.url()).pathname;
  const method = r.method();
  const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body), contentType: "application/json" });
  const none = () => route.fulfill({ status: 204, body: "" });
  if (path === "/api/auth/me") return json(me);
  if (path === "/api/notices") return json({ unread: notices.length, notices, off: [] });
  if (path === "/api/peticiones/accounts") return json([linkOf()]);
  if (path === "/api/peticiones/account") return json(linkOf());
  if (path === "/api/peticiones/permissions") {
    return json([
      { user_id: 1, mode: "off", granted_by: "", connected: false },
      { user_id: 2, mode: permission, granted_by: permission === "off" ? "" : ADMIN.email, connected: permission !== "off" },
    ]);
  }
  if (path === "/api/users/2/peticiones") {
    const { mode } = r.postDataJSON();
    puts.push(mode);
    permission = mode;
    return none();
  }
  if (path === "/api/peticiones/waiting") {
    return json(asks.filter((a) => a.state === "waiting").map((a) => ({
      id: a.id, account_id: 1, who: MARTA.email, media_type: "movie", tmdb_id: a.tmdb_id, season: null, title: a.title, year: 2024,
      poster_path: "/p4.jpg", quality: a.quality, note: a.note, created_at: t0,
    })));
  }
  const waiting = /^\/api\/peticiones\/waiting\/(\d+)$/.exec(path);
  if (waiting) {
    const a = asks.find((x) => x.id === Number(waiting[1]));
    const b = r.postDataJSON();
    answers.push(b);
    if (b.approve) {
      a.state = "sent";
      group = [...group, req(9, a.title, 2024, "pending", "pablo", 1, true, { tmdb_id: a.tmdb_id, poster_path: "/p4.jpg", forMarta: true })];
    } else {
      a.state = "rejected";
      a.reason = b.reason;
    }
    changed();
    return none();
  }
  if (path === "/api/peticiones" && method === "GET") return json(listOf());
  if (path === "/api/peticiones" && method === "POST") {
    const b = r.postDataJSON();
    const a = { id: asks.length + 1, tmdb_id: b.tmdb_id, title: b.tmdb_id === 77 ? "Wicked" : "Del revés 2", quality: b.quality, note: b.note, state: "waiting" };
    asks.push(a);
    changed();
    return json({ outcome: "waiting", request: listOf().find((x) => x.id === -a.id) });
  }
  if (path === "/api/tmdb/search") {
    const wicked = (r.url() + (r.postData() ?? "")).toLowerCase().includes("wicked");
    return json([{ id: wicked ? 77 : 1022789, title: wicked ? "Wicked" : "Del revés 2", release_date: "2024-06-12", poster_path: "/p4.jpg", vote_average: 7.6, media_type: "movie" }]);
  }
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
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 4).join("\n     ")}`);
    await shot(`fail-${name.slice(0, 20).replace(/\W+/g, "-")}`);
  }
};
const suffix = mobile ? "-mobile" : "";
const shot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}${suffix}.png`) });
};
const base = `http://localhost:${port}`;
const as = async (user, path) => {
  me = user;
  await page.goto(`${base}${path}`);
};
const card = (title) => page.locator("article.media-card", { hasText: title });
const dialog = page.getByRole("dialog");
const ask = async (query, title, note) => {
  await page.getByRole("button", { name: "Pedir", exact: true }).first().click();
  await page.getByPlaceholder("Título, enlace de TMDB o id de IMDb").fill(query);
  await page.keyboard.press("Enter");
  await dialog.getByText(title).first().click();
  await dialog.locator("textarea, input[type=text]").last().fill(note);
};

try {
  const noTelegram = async () => assert.equal(await page.getByText(/Telegram/).count(), 0);
  const setMode = async (mode, was) => {
    await as(ADMIN, "/usuarios");
    await page.getByText(MARTA.email).first().waitFor();
    await page.getByRole("button", { name: "Editar" }).nth(1).click();
    const field = page.getByLabel("Peticiones", { exact: true });
    assert.equal(await field.inputValue(), was);
    await field.selectOption(mode);
  };
  const save = async () => {
    await page.getByRole("button", { name: "Guardar" }).click();
    await page.getByRole("button", { name: "Guardar" }).waitFor({ state: "detached" });
  };

  await check("without an admin's account a user is told so, and Telegram is nowhere", async () => {
    lent = false;
    await as(MARTA, "/peticiones");
    await page.getByText("Aún no puedes pedir").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    await noTelegram();
    assert.equal(await page.getByText("Ya tengo usuario y contraseña").count(), 0);
    await shot("0-sin-cuenta");
    await as(MARTA, "/estadisticas");
    await page.getByText("Mías").first().waitFor();
    assert.equal(await page.getByText("Grupo", { exact: true }).count(), 0);
    await noTelegram();
    lent = true;
  });

  await check("a new user starts in the admin's name, and an admin with their own", async () => {
    await as(ADMIN, "/usuarios");
    await page.getByText("Pide con aprobación").waitFor();
    await page.getByRole("button", { name: /Crear usuario/ }).first().click();
    const field = page.getByLabel("Peticiones", { exact: true });
    assert.equal(await field.inputValue(), "approval");
    await shot("1-crear");
    await page.locator("select").first().selectOption("admin");
    assert.equal(await field.inputValue(), "off");
  });

  await check("only «Con su propio Telegram» sends a user to Telegram", async () => {
    await page.addInitScript(() => localStorage.setItem("boxteam.cuenta.telegramLater", "1"));
    await setMode("off", "approval");
    await page.getByText("Para pedir tiene que conectar su Telegram.").waitFor();
    await save();
    assert.equal(await page.getByText("Pide con aprobación").count(), 0);
    await as(MARTA, "/peticiones");
    await page.getByRole("button", { name: "Conectar Telegram" }).first().waitFor();
    await setMode("approval", "off");
    await save();
    await page.getByText("Pide con aprobación").waitFor();
    assert.deepEqual(puts, ["off", "approval"]);
    await shot("2-usuarios");
  });

  await check("the user asks without Telegram and sees it waits", async () => {
    await as(MARTA, "/peticiones");
    await page.getByText("Dune: Parte dos").first().waitFor();
    await page.waitForTimeout(500);
    await noTelegram();
    await shot("3-peticiones");
    await ask("del reves", "Del revés 2", "Para el sábado");
    await dialog.getByText("Se pide en nombre de pablo, cuando un administrador la apruebe.").waitFor();
    await shot("4-pedir");
    await dialog.getByRole("button", { name: "Pedir", exact: true }).click();
    await page.getByText("Enviada para que la aprueben").first().waitFor();
    await card("Del revés 2").getByText("Por aprobar").waitFor();
    await shot("5-por-aprobar-usuario");
    await card("Del revés 2").getByRole("button", { name: /Ver la petición/ }).click();
    await dialog.getByText("Falta que un administrador la apruebe", { exact: false }).waitFor();
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    assert.equal(await page.getByRole("region", { name: "Peticiones por aprobar" }).count(), 0);
  });

  await check("a second one, and the admin approves one and rejects the other", async () => {
    await ask("wicked", "Wicked", "");
    await dialog.getByRole("button", { name: "Pedir", exact: true }).click();
    await card("Wicked").waitFor();
    notices = [{ id: 1, kind: "household_waiting", title: "Del revés 2", data: { account_id: 1, poster: "/p4.jpg", who: MARTA.email }, created_at: t0, read: false }];
    await as(ADMIN, "/peticiones");
    const tray = page.getByRole("region", { name: "Peticiones por aprobar" });
    await tray.getByText("Por aprobar (2)").waitFor();
    await tray.getByText("Para el sábado").waitFor();
    await shot("6-bandeja");
    await tray.locator("li", { hasText: "Del revés 2" }).getByRole("button", { name: "Aprobar" }).click();
    await page.getByText("Aprobada y enviada").first().waitFor();
    await card("Del revés 2").waitFor();
    await tray.locator("li", { hasText: "Wicked" }).getByRole("button", { name: "Rechazar" }).click();
    await tray.getByLabel("Motivo del rechazo").fill("Ya la tenemos en el otro disco");
    await shot("7-rechazar");
    await tray.getByRole("button", { name: "Rechazar" }).click();
    await tray.waitFor({ state: "detached" });
    assert.deepEqual(answers, [{ approve: true, reason: null }, { approve: false, reason: "Ya la tenemos en el otro disco" }]);
    await card("Del revés 2").getByRole("button", { name: /Ver la petición/ }).click();
    await dialog.getByText("En tu nombre, para").waitFor();
    await dialog.getByText("marta", { exact: true }).waitFor();
    await shot("8-detalle-admin");
  });

  await check("the bell says who asks", async () => {
    await as(ADMIN, "/peticiones");
    await page.getByText("Dune: Parte dos").first().waitFor();
    await page.getByRole("button", { name: /Avisos/ }).first().click();
    await page.getByText("marta quiere pedir un título").first().waitFor();
    await shot("9-campana");
    await page.keyboard.press("Escape");
    // Closing goes back in the history: let it finish before navigating.
    await page.waitForTimeout(400);
  });

  await check("the user sees both answers, and an approved one can't be changed", async () => {
    notices = [];
    await as(MARTA, "/peticiones");
    await card("Del revés 2").getByText("Pendiente").waitFor();
    await card("Del revés 2").getByRole("button", { name: /Ver la petición/ }).click();
    assert.equal(await dialog.getByRole("button", { name: "Cambiar mi voto" }).count(), 0);
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await page.getByRole("button", { name: /^Mis votos/ }).first().click();
    await card("Wicked").getByText("Rechazada").waitFor();
    await card("Wicked").getByRole("button", { name: /Ver la petición/ }).click();
    await dialog.getByText("Ya la tenemos en el otro disco").waitFor();
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await shot("9b-respuestas");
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
