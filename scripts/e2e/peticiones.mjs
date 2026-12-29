#!/usr/bin/env node
// Peticiones tab and its number in the menu, in web mode against a mocked API (same harness as
// redownload.mjs): tab counts, order (votes / oldest / newest), rank, staff notes, HD/UHD and the members' notes.
//
// Usage:
//   npm run build
//   node scripts/e2e/peticiones.mjs [--dist dist] [--port 4424] [--width 1440] [--shots <dir>] [--before]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install (playwright or playwright-core; PW_CHROME = browser binary). Exits non-zero if any check failed. `--before` only takes
// screenshots (for a build without the feature).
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
const port = Number(args.port ?? 4424);
const width = Number(args.width ?? 1440);
const mobile = width < 768;
const before = args.before === true;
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
const DAY = 86400;
const t0 = Math.floor(Date.now() / 1000);
const req = (id, media_type, title, year, season, status, by, daysAgo, votes, voted, extra = {}) => ({
  id, account_id: 1, media_type, tmdb_id: 1000 + id, season, title, year, poster_path: `/p${id}.jpg`, status,
  reject_reason: null, created_by: by, created_at: t0 - daysAgo * DAY, updated_at: t0, votes, voted_by_me: voted,
  admin_note: null, admin_note_at: null, uploaded_at: null,
  votes_hd: 0, votes_uhd: 0, my_quality: null, my_note: null, voters: [], ...extra,
});
let requests = [
  req(1, "movie", "Dune: Parte dos", 2024, null, "pending", "laura", 12, 3, true, { admin_note: "No hay versión en 4K todavía; la subimos en 1080p si nadie dice nada.", admin_note_at: t0,
    votes_hd: 1, votes_uhd: 2, my_quality: "uhd", voters: [
      { username: "laura", quality: "uhd", note: "En castellano, por favor" },
      { username: "pablo", quality: "uhd", note: null },
      { username: "javi", quality: "hd", note: null },
    ] }),
  req(2, "tv", "Juego de tronos", 2011, 4, "accepted", "javi", 30, 2, false, { admin_note: "Esperando al pack completo.", votes_hd: 1 }),
  req(3, "movie", "Oppenheimer", 2023, null, "pending", "marta", 2, 1, false, { votes_uhd: 1 }),
  req(4, "tv", "La casa del dragón", 2022, 2, "pending", "laura", 5, 4, true),
  req(5, "movie", "Del revés 2", 2024, null, "uploaded", "javi", 20, 1, true, { uploaded_at: t0 - 17 * DAY }),
];
const isOpen = (r) => r.status === "pending" || r.status === "accepted";
const listFor = (filter, sort) => {
  let rows = requests.filter((r) => (filter === "open" ? isOpen(r) : filter === "mine" ? r.voted_by_me : true));
  const cmp = {
    votes: (a, b) => b.votes - a.votes || a.created_at - b.created_at,
    oldest: (a, b) => a.created_at - b.created_at,
    newest: (a, b) => b.created_at - a.created_at,
  }[sort ?? "votes"];
  return rows.sort((a, b) => Number(!isOpen(a)) - Number(!isOpen(b)) || cmp(a, b));
};
const lists = [];
const notes = [];
const asks = [];
const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "e2e@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", peticiones_url: "https://peticiones.example.invalid" },
  "/api/indexing/status": { running: false },
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/peticiones/account": { server_url: "https://peticiones.example.invalid", connected: true, username: "pablo", role: before ? "user" : "admin" },
  "/api/peticiones/accounts": [{ account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "pablo", role: before ? "user" : "admin" }],
};

// PW_CHROME: a local Chromium-based browser when Playwright's own isn't installed.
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
const posters = ["#5b4bd6", "#c8932a", "#3db07e", "#e05555", "#0ea5e9"];
await page.route("**/image.tmdb.org/**", (route) => {
  const n = Number(/p(\d+)\.jpg/.exec(route.request().url())?.[1] ?? 1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${posters[(n - 1) % 5]}"/><stop offset="1" stop-color="#111"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/></svg>`;
  return route.fulfill({ body: svg, contentType: "image/svg+xml" });
});
await page.route(/\/api\//, (route) => {
  const r = route.request();
  const url = new URL(r.url());
  const path = url.pathname;
  const json = (body) => route.fulfill({ body: JSON.stringify(body), contentType: "application/json" });
  if (path === "/api/peticiones" && r.method() === "GET") {
    // The menu's own count asks for the open ones; the tab loads them all.
    if (url.searchParams.get("filter") === "all") lists.push(url.searchParams.get("sort"));
    return json(listFor(url.searchParams.get("filter"), url.searchParams.get("sort")));
  }
  if (path === "/api/peticiones" && r.method() === "POST") {
    const body = r.postDataJSON();
    asks.push(body);
    const old = requests.find((x) => x.tmdb_id === body.tmdb_id);
    const outcome = old.voted_by_me ? "updated" : "voted";
    const key = (q) => (q === "uhd" ? "votes_uhd" : "votes_hd");
    const next = { ...old, voted_by_me: true, votes: old.votes + (old.voted_by_me ? 0 : 1), my_quality: body.quality, my_note: body.note.trim() || null };
    if (old.my_quality) next[key(old.my_quality)] -= 1;
    next[key(body.quality)] += 1;
    next.voters = [...old.voters.filter((v) => v.username !== "pablo"), { username: "pablo", quality: body.quality, note: next.my_note }];
    requests = requests.map((x) => (x === old ? next : x));
    return json({ outcome, request: next });
  }
  if (path === "/api/tmdb/search") {
    return json([{ id: 1003, media_type: "movie", title: "Oppenheimer", title_en: "Oppenheimer", release_date: "2023-07-19", poster_path: "/p3.jpg" }]);
  }
  const m = /^\/api\/peticiones\/(\d+)\/note$/.exec(path);
  if (m && r.method() === "POST") {
    const id = Number(m[1]);
    const note = (r.postDataJSON()?.note ?? "").trim();
    notes.push({ id, note });
    requests = requests.map((x) => (x.id === id ? { ...x, admin_note: note || null, admin_note_at: note ? t0 : null } : x));
    return json(requests.find((x) => x.id === id));
  }
  const s = /^\/api\/peticiones\/(\d+)\/status$/.exec(path);
  if (s && r.method() === "POST") {
    const id = Number(s[1]);
    requests = requests.map((x) => (x.id === id ? { ...x, status: r.postDataJSON().status } : x));
    return json(requests.find((x) => x.id === id));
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
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`), ...opts });
};
const known = new Set(requests.map((r) => r.title));
const titles = () =>
  page.locator("article.media-card").evaluateAll(
    (els, names) => els.map((e) => [...e.querySelectorAll("[title]")].map((n) => n.getAttribute("title")).find((t) => names.includes(t))),
    [...known],
  );

try {
  // Desktop: the sidebar item. Phone: the same item inside the top menu.
  const menuItem = () => page.getByRole("button", { name: /^Peticiones/ });
  const openMenu = async () => {
    if (mobile) await page.locator("button:has(svg.lucide-menu)").first().click();
  };
  await page.goto(`http://localhost:${port}/`);
  await page.waitForTimeout(1500);
  await check("the menu shows the open requests before opening the tab", async () => {
    assert.equal(lists.length, 0);
    await openMenu();
    assert.equal((await menuItem().first().innerText()).replace(/\D/g, ""), "4");
  });
  await shot("00-menu");

  await page.goto(`http://localhost:${port}/peticiones`);
  await page.getByText("Dune: Parte dos").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot("01-votadas");

  const chip = (name) => page.getByRole("button", { name: new RegExp(`^${name}\\s*\\d*$`) });
  const counts = async () =>
    Promise.all(["Abiertas", "Mis votos", "Todas"].map(async (n) => (await chip(n).innerText()).replace(/\D/g, "")));
  await check("every tab shows its count before opening it", async () => {
    assert.deepEqual(await counts(), ["4", "3", "5"]);
    for (const [name, n] of [["Mis votos", 3], ["Todas", 5], ["Abiertas", 4]]) {
      await chip(name).click();
      assert.equal((await titles()).length, n);
    }
    assert.deepEqual(await counts(), ["4", "3", "5"]);
  });

  await check("most voted first, ranked", async () => {
    assert.deepEqual(await titles(), ["La casa del dragón", "Dune: Parte dos", "Juego de tronos", "Oppenheimer"]);
    await page.getByTitle("Puesto 1").first().waitFor();
  });
  await check("no «Futuras» while there are none", async () => assert.equal(await chip("Futuras").count(), 0));
  const cardOf = (title) => page.locator("article.media-card", { hasText: title });
  const dialog = page.getByRole("dialog");
  const openDetails = (title) => cardOf(title).getByRole("button", { name: /^Ver la petición/ }).click();
  const closeDetails = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  };
  await check("every card is the same size, whatever it has", async () => {
    const sizes = await page.locator("article.media-card").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    assert.equal(new Set(sizes).size, 1, `heights ${sizes}`);
  });
  await check("the grid lines up with the library's: same columns, edge to edge", async () => {
    const { first, width, pane } = await page.locator("article.media-card").first().evaluate((el) => {
      const card = el.getBoundingClientRect();
      const grid = el.parentElement.getBoundingClientRect();
      return { first: card.width, width: grid.width, pane: el.closest("[data-peticiones-pane]").clientWidth };
    });
    assert.equal(Math.round(width), pane - 48);
    const cols = Math.floor((width + 16) / (160 + 16));
    assert.ok(Math.abs(first - (width - 16 * (cols - 1)) / cols) < 1, `card ${first} in ${width}`);
  });
  await check("the details show the staff note, the votes and the members' notes", async () => {
    await openDetails("Dune: Parte dos");
    await dialog.getByText("No hay versión en 4K todavía", { exact: false }).waitFor();
    await dialog.getByText("En castellano, por favor").waitFor();
    await page.waitForTimeout(300);
    await shot("08-ficha");
    await closeDetails();
  });

  await check("order: oldest, and it is remembered", async () => {
    await page.getByLabel("Orden").selectOption("oldest");
    await page.waitForTimeout(400);
    assert.deepEqual(await titles(), ["Juego de tronos", "Dune: Parte dos", "La casa del dragón", "Oppenheimer"]);
    assert.equal(lists.at(-1), "oldest");
    assert.equal(await page.evaluate(() => localStorage.getItem("boxteam.peticiones.sort")), "oldest");
  });
  await shot("02-antiguas");

  await check("staff add a note", async () => {
    await openDetails("Oppenheimer");
    await dialog.getByRole("button", { name: "Añadir nota" }).click();
    await dialog.getByLabel("Nota de la petición").fill("  Sale en Blu-ray el mes que viene ");
    await shot("03-editar-nota");
    await dialog.getByRole("button", { name: "Guardar nota" }).click();
    await dialog.getByRole("button", { name: "Editar nota" }).waitFor();
    await dialog.getByText("Sale en Blu-ray el mes que viene").waitFor();
    await closeDetails();
    assert.deepEqual(notes.at(-1), { id: 3, note: "Sale en Blu-ray el mes que viene" });
  });
  await page.waitForTimeout(300);
  await shot("04-nota-guardada");

  await check("a card says the quality, split when people differ", async () => {
    await cardOf("Dune: Parte dos").getByText("UHD 2", { exact: true }).waitFor();
    await cardOf("Dune: Parte dos").getByText("HD 1", { exact: true }).waitFor();
    await cardOf("Juego de tronos").getByText("HD", { exact: true }).waitFor();
  });
  await check("voting asks for the quality and a note", async () => {
    await cardOf("Juego de tronos").getByRole("button", { name: /^Votar/ }).click();
    await dialog.getByRole("radio", { name: /UHD/ }).click();
    await dialog.getByLabel("Nota (opcional)").fill(" Con extras ");
    await page.waitForTimeout(300);
    await shot("05-votar");
    await dialog.getByRole("button", { name: "Votar", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(asks.at(-1).quality, "uhd");
    assert.equal(asks.at(-1).note.trim(), "Con extras");
    await cardOf("Juego de tronos").getByText("UHD 1", { exact: true }).waitFor();
  });
  await check("changing my vote starts from what I chose", async () => {
    await openDetails("Juego de tronos");
    await dialog.getByRole("button", { name: "Cambiar mi voto" }).click();
    assert.equal(await dialog.getByRole("radio", { name: /UHD/ }).getAttribute("aria-checked"), "true");
    assert.equal(await dialog.getByLabel("Nota (opcional)").inputValue(), "Con extras");
    assert.equal(await dialog.getByRole("button", { name: "Guardar" }).isDisabled(), true);
    await dialog.getByRole("radio", { name: /1080p/ }).click();
    await dialog.getByLabel("Nota (opcional)").fill("");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual([asks.at(-1).quality, asks.at(-1).note], ["hd", ""]);
    await page.getByText("Cambios guardados").first().waitFor();
  });
  // Without the toasts on top.
  await page.locator(".ui-toast-subject").first().waitFor({ state: "detached", timeout: 10_000 });
  await shot("06-tarjetas");
  await check("asking for a title has the quality and the note too", async () => {
    await page.getByRole("button", { name: /^Pedir/ }).first().click();
    await dialog.getByRole("textbox").first().fill("oppen");
    await page.keyboard.press("Enter");
    await dialog.getByText("Oppenheimer").first().click();
    // The last quality chosen comes selected.
    assert.equal(await dialog.getByRole("radio", { name: /1080p/ }).getAttribute("aria-checked"), "true");
    await dialog.getByRole("radio", { name: /2160p/ }).click();
    await dialog.getByLabel("Nota (opcional)").fill("Si hay versión IMAX, mejor esa");
    await page.waitForTimeout(400);
    await shot("07-pedir");
    await dialog.getByRole("button", { name: /^(Sumar|Votar|Pedir|Añadir)/ }).last().click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual([asks.at(-1).tmdb_id, asks.at(-1).quality, asks.at(-1).note], [1003, "uhd", "Si hay versión IMAX, mejor esa"]);
  });

  await check("marking one uploaded updates the tabs and the menu", async () => {
    await openDetails("Oppenheimer");
    await dialog.getByRole("button", { name: "Marcar subida" }).click();
    await cardOf("Oppenheimer").waitFor({ state: "detached" });
    // Two more of mine: voted and asked for above.
    assert.deepEqual(await counts(), ["3", "5", "5"]);
    await openMenu();
    assert.equal((await menuItem().first().innerText()).replace(/\D/g, ""), "3");
  });

  // ── Titles no platform has yet ──
  requests.push(
    req(6, "movie", "La odisea del faro", 2027, null, "pending", "marta", 3, 2, false, { release_state: "future", release_date: "2099-03-12" }),
    req(7, "tv", "Puerto Norte", 2026, 2, "accepted", "javi", 8, 1, false, { release_state: "future", release_date: "2026-10-22" }),
    req(12, "movie", "Costa de hielo", 2028, null, "accepted", "laura", 2, 1, false, { release_state: "future", release_date: null }),
    req(8, "movie", "El último tren", 2026, null, "pending", "laura", 6, 1, false, { release_state: "stream", release_date: "2026-10-02", platforms: ["Netflix", "Filmin"] }),
    req(9, "movie", "Ciudad de sal", 2026, null, "pending", "laura", 5, 1, false, { release_state: "rent", release_date: "2026-11-02", platforms: ["Rakuten TV", "Apple TV"] }),
    req(10, "movie", "Tierra quemada", 2025, null, "pending", "javi", 4, 1, false, { release_state: "stream", release_date: "2025-11-02", platforms: ["Tele Barrio"] }),
    req(11, "movie", "Humo blanco", 1998, null, "pending", "javi", 4, 1, false, { release_state: "none", release_date: "1998-11-02", platforms: [] }),
  );
  for (const r of requests.slice(-7)) known.add(r.title);
  await page.goto(`http://localhost:${port}/peticiones`);
  await cardOf("El último tren").waitFor();
  await check("«Futuras» shows only what is not out yet", async () => {
    assert.equal((await chip("Futuras").innerText()).replace(/\D/g, ""), "3");
    await chip("Futuras").click();
    // By release in each part: not out yet (no date last), then the released.
    assert.deepEqual(await titles(), ["La odisea del faro", "Costa de hielo", "Puerto Norte"]);
    assert.equal(await page.getByLabel("Orden", { exact: true }).inputValue(), "release");
    // Accepting one doesn't take the mark away.
    await cardOf("Puerto Norte").getByText("Aceptada", { exact: true }).waitFor();
    await cardOf("Puerto Norte").getByText("Futura", { exact: true }).waitFor();
    await cardOf("Puerto Norte").getByText("Estrenada, sin plataforma").waitFor();
    await cardOf("La odisea del faro").getByText("Estreno: 12 mar 2099").waitFor();
    for (const el of await page.locator("[data-peticion-future] > span:last-child").all())
      assert.equal(await el.evaluate((n) => n.scrollWidth - n.clientWidth), 0, "the date fits");
    const over = await page.locator("[data-peticiones-pane]").evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(over, 0);
    await page.waitForTimeout(400);
    await shot("10-futuras");
  });
  await check("«Futuras» as a calendar: by month, undated and released at the end", async () => {
    await page.getByRole("button", { name: "Calendario" }).click();
    const groups = page.locator("[data-agenda-group]");
    assert.deepEqual(await groups.evaluateAll((l) => l.map((g) => g.getAttribute("aria-label"))), ["Marzo 2099", "Sin fecha de estreno", "Ya estrenadas, sin plataforma"]);
    assert.equal(await page.getByLabel("Orden", { exact: true }).count(), 0);
    const over = await page.locator("[data-peticiones-pane]").evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(over, 0);
    await page.waitForTimeout(400);
    await shot("15-calendario");
    await page.locator(".agenda-row", { hasText: "Puerto Norte · T02" }).click();
    await dialog.getByText("Futura", { exact: true }).waitFor();
    await closeDetails();
    await page.reload();
    await chip("Futuras").click();
    await groups.first().waitFor();
    await page.getByRole("button", { name: "Carteles" }).click();
    await cardOf("Puerto Norte").waitFor();
  });
  await check("«Abiertas» leaves them out, and shows them apart if asked", async () => {
    await chip("Abiertas").click();
    const open = await titles();
    assert.ok(!open.includes("Puerto Norte") && !open.includes("La odisea del faro"));
    assert.equal((await chip("Abiertas").innerText()).replace(/\D/g, ""), String(open.length));
    await page.waitForTimeout(400);
    await shot("09-abiertas-sin-futuras");
    const sw = page.locator("[data-peticiones-show-future]");
    await sw.getByRole("switch").click();
    assert.deepEqual(await titles(), [...open, "Puerto Norte", "La odisea del faro", "Costa de hielo"]);
    const over = await page.locator("[data-peticiones-pane]").evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(over, 0);
    await page.locator('[data-peticiones-group="future"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot("14-abiertas-con-futuras");
    await page.reload();
    await cardOf("Puerto Norte").waitFor();
    await sw.getByRole("switch").click();
    await cardOf("Puerto Norte").waitFor({ state: "detached" });
  });
  await check("each open card shows where it is now", async () => {
    await chip("Abiertas").click();
    const at = (title) => cardOf(title).locator("[data-peticion-platforms]");
    assert.deepEqual(await at("El último tren").locator("img").evaluateAll((l) => l.map((i) => i.alt)), ["Netflix", "Filmin"]);
    assert.equal(await at("Ciudad de sal").innerText(), "Alquiler");
    assert.equal(await at("Ciudad de sal").locator("img").count(), 2);
    assert.equal(await at("Tierra quemada").innerText(), "Tele Barrio");
    assert.equal(await at("Humo blanco").count(), 0);
    assert.equal(await at("Puerto Norte").count(), 0);
    const over = await at("Ciudad de sal").evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(over, 0);
    await at("Ciudad de sal").scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot("12-plataformas");
  });
  await check("the details say when it comes out, or where it is", async () => {
    await chip("Futuras").click();
    await openDetails("La odisea del faro");
    await dialog.getByText("Futura", { exact: true }).waitFor();
    await dialog.getByText("Se estrena el 12 de marzo de 2099.").waitFor();
    await page.waitForTimeout(300);
    await shot("11-ficha-futura");
    await closeDetails();
    await chip("Abiertas").click();
    await openDetails("El último tren");
    await dialog.getByText("En Netflix y Filmin.").waitFor();
    await page.waitForTimeout(300);
    await shot("13-ficha-plataformas");
    await closeDetails();
    await openDetails("Humo blanco");
    await dialog.getByText("Ahora mismo no está en ninguna plataforma.").waitFor();
    await closeDetails();
  });
  await check("once the last one is out, back to «Abiertas»", async () => {
    await chip("Futuras").click();
    requests = requests.map((r) => (r.release_state === "future" ? { ...r, release_state: "stream", platforms: ["Netflix"] } : r));
    await page.getByRole("button", { name: "Actualizar" }).click();
    await chip("Futuras").waitFor({ state: "detached" });
    assert.ok((await titles()).includes("El último tren"));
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
