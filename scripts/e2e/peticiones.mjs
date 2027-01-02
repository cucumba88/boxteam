#!/usr/bin/env node
// Peticiones tab and its number in the menu, in web mode against a mocked API (same harness as
// redownload.mjs): tabs (Abiertas / Futuras / Resueltas) and «Míos», order, rank, the card and what it
// drops when small, the details (notes, votes, automatic download, staff), the calendar of future ones.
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
  req(13, "movie", "Tiburón 5", 1999, null, "rejected", "marta", 40, 1, false, { reject_reason: "No existe en ningún sitio" }),
];
let autodl = [];
const puts = [];
const unvotes = [];
const profiles = [
  { id: 1, name: "Cualquiera", prefer_hdr: false, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]" },
  { id: 2, name: "4K HDR", preferred_resolution: "2160P", prefer_hdr: true, preferred_codecs: "[]", preferred_audio_codecs: "[]", preferred_release_types: "[]" },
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
  if (path === "/api/peticiones/autodl") return json(autodl);
  const a = /^\/api\/peticiones\/(\d+)\/autodl$/.exec(path);
  if (a && r.method() === "PUT") {
    const id = Number(a[1]);
    const b = r.postDataJSON();
    puts.push({ id, enabled: b.enabled, profile_id: b.profile_id });
    autodl = autodl.filter((x) => x.peticion_id !== id);
    if (b.enabled) autodl.push({ account_id: 1, peticion_id: id, profile_id: b.profile_id ?? 1 });
    return json({ ok: true });
  }
  if (path === "/api/quality-profiles") return json(profiles);
  const v = /^\/api\/peticiones\/(\d+)\/vote$/.exec(path);
  if (v && r.method() === "DELETE") {
    const id = Number(v[1]);
    unvotes.push(id);
    const old = requests.find((x) => x.id === id);
    // The last vote of a pending one withdraws it.
    const gone = old.status === "pending" && old.votes <= 1;
    requests = gone ? requests.filter((x) => x !== old) : requests.map((x) => (x === old ? { ...x, voted_by_me: false, votes: x.votes - 1, my_quality: null, my_note: null } : x));
    return json(gone ? "deleted" : "unvoted");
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
    console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, process.env.E2E_VERBOSE ? 14 : 1).join("\n     ")}`);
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
const pane = page.locator("[data-peticiones-pane]");
/** What is wrong with the cards' lines: a piece that shows must show whole, and the ones that may never go must be there. */
const cardFaults = () =>
  page.locator("article.media-card").evaluateAll((cards) => {
    const faults = [];
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      const name = card.querySelector(".peticion-title").getAttribute("title");
      const inside = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top && r.bottom <= box.bottom + 0.5;
      };
      const shown = (el) => el.getClientRects().length > 0;
      for (const fit of card.querySelectorAll(".peticion-fit")) {
        if (!shown(fit)) continue;
        const top = fit.getBoundingClientRect().top;
        const right = fit.getBoundingClientRect().right;
        // Pieces of the first row are the ones seen; the others went whole.
        const seen = [...fit.querySelectorAll(":scope > :not(.peticion-platforms), .peticion-platforms > *")].filter((el) => shown(el) && el.getBoundingClientRect().top < top + 9);
        for (const el of seen) if (el.getBoundingClientRect().right > right + 0.5 || el.scrollWidth > el.clientWidth) faults.push(`${name}: «${el.textContent || el.alt}» is cut`);
        if (fit.matches(".peticion-wide") && seen.length === 0) faults.push(`${name}: no date`);
      }
      for (const el of card.querySelectorAll(".peticion-narrow, .peticion-season, .peticion-state, .peticion-vote, .peticion-release")) {
        // The vote's own overflow is its 44px touch area.
        if (shown(el) && (!inside(el) || (el.scrollWidth > el.clientWidth + 1 && !el.matches(".peticion-vote")))) faults.push(`${name}: ${el.className} out of the card`);
      }
      const foot = card.querySelector(".peticion-foot").getBoundingClientRect();
      const vote = card.querySelector(".peticion-vote").getBoundingClientRect();
      if (foot.top < vote.bottom) faults.push(`${name}: the foot reaches the votes`);
      if (vote.height < 32) faults.push(`${name}: vote button ${vote.height}px high`);
      const state = card.querySelector(".peticion-state");
      const status = card.dataset.status;
      // Accepted (and the other states that say something) never go: as a word, or as their icon.
      if (status !== "pending" && !(shown(state) && state.getBoundingClientRect().top < state.parentElement.getBoundingClientRect().top + 9)) faults.push(`${name}: state ${status} not seen`);
      const rent = [...card.querySelectorAll(".peticion-platforms > span")].find((x) => /Alquiler/.test(x.textContent));
      if (rent && rent.getBoundingClientRect().top > rent.parentElement.parentElement.getBoundingClientRect().top + 9) faults.push(`${name}: «Alquiler» dropped`);
    }
    return faults;
  });
const overflow = async () => [await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), await pane.evaluate((el) => el.scrollWidth - el.clientWidth)];

try {
  // Desktop: the sidebar item. Phone: the same item in the bar at the foot.
  const menuItem = () => page.getByRole("button", { name: /^Peticiones/ });
  await page.goto(`http://localhost:${port}/`);
  await page.waitForTimeout(1500);
  // A phone's bar at the foot only counts transfers: there the number is seen on a desktop.
  const menuCount = async (n) => assert.equal((await menuItem().first().innerText()).replace(/\D/g, ""), mobile ? "" : n);
  await check(mobile ? "the tab is in the menu, and nothing is loaded before opening it" : "the menu shows the open requests before opening the tab", async () => {
    assert.equal(lists.length, 0);
    await menuCount("4");
  });
  await shot("00-menu");

  await page.goto(`http://localhost:${port}/peticiones`);
  await page.getByText("Dune: Parte dos").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot("01-votadas");

  const chip = (name) => page.getByRole("button", { name: new RegExp(`^${name}\\s*\\d*$`) });
  const mine = chip("Míos");
  const counts = async () =>
    Promise.all(["Abiertas", "Resueltas"].map(async (n) => (await chip(n).innerText()).replace(/\D/g, "")));
  // A phone has one button, named after the view it leads to: none when already there.
  const toView = async (name) => {
    const one = page.locator(".peticiones-view");
    if ((await one.count()) && (await one.innerText()).trim() !== name) return;
    await page.getByRole("button", { name, exact: true }).click();
  };
  await check("every tab shows its count before opening it, and each request is in one", async () => {
    assert.deepEqual(await counts(), ["4", "2"]);
    const all = [];
    for (const [name, n] of [["Resueltas", 2], ["Abiertas", 4]]) {
      await chip(name).click();
      assert.equal((await titles()).length, n);
      all.push(...(await titles()));
    }
    // What «Todas» used to show.
    assert.deepEqual(all.sort(), [...known].sort());
    assert.deepEqual(await counts(), ["4", "2"]);
  });
  await check("«Míos» narrows whichever tab is open, and the counts follow", async () => {
    await mine.click();
    assert.equal(await mine.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await counts(), ["2", "1"]);
    // Its own count shows only while it is on.
    assert.equal((await mine.innerText()).replace(/\D/g, ""), "3");
    assert.deepEqual(await titles(), ["La casa del dragón", "Dune: Parte dos"]);
    await chip("Resueltas").click();
    assert.deepEqual(await titles(), ["Del revés 2"]);
    await page.waitForTimeout(300);
    await shot("16-mios-resueltas");
    await mine.click();
    assert.deepEqual(await counts(), ["4", "2"]);
    assert.equal((await mine.innerText()).trim(), "Míos");
  });
  await check("the bar: one style of tool, the search opens in place, and nothing moves between tabs", async () => {
    await chip("Abiertas").click();
    const bar = page.locator(".peticiones-bar");
    const box = async () => bar.evaluate((el) => [Math.round(el.getBoundingClientRect().top), Math.round(el.getBoundingClientRect().height)]);
    const at = await box();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(250);
    // Every tool alike: one height, no outline, and a fill only on what is on.
    const tools = await page.locator(".peticiones-tools .peticiones-tool").evaluateAll((l) =>
      l.map((e) => ({ h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width), border: getComputedStyle(e).borderTopWidth, bg: getComputedStyle(e).backgroundColor, on: e.getAttribute("aria-pressed") === "true", name: e.getAttribute("aria-label") ?? e.querySelector("select")?.getAttribute("aria-label") ?? e.textContent.trim() })));
    assert.deepEqual(tools.map((t) => t.name), ["Míos", "Ordenar por", "Buscar peticiones", "Actualizar la lista"]);
    for (const t of tools) {
      assert.equal(t.h, mobile ? 44 : 36, t.name);
      assert.ok(t.w >= (mobile ? 44 : 36), t.name);
      assert.equal(t.border, "0px", t.name);
      if (!t.on) assert.equal(t.bg, "rgba(0, 0, 0, 0)", t.name);
    }
    await mine.click();
    assert.notEqual(await mine.evaluate((e) => getComputedStyle(e).backgroundColor), "rgba(0, 0, 0, 0)");
    assert.equal(await mine.locator("svg").getAttribute("fill"), "currentColor");
    await mine.click();
    await page.mouse.move(5, 5);
    // The tabs are plain text on the bar's line: no pill around them.
    assert.equal(await page.locator(".peticiones-tabs").evaluate((e) => getComputedStyle(e).backgroundColor), "rgba(0, 0, 0, 0)");
    const tabs = await page.locator(".peticiones-tabs button").evaluateAll((l) => l.map((e) => ({ w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height), line: getComputedStyle(e).borderBottomColor, on: e.getAttribute("aria-pressed") === "true" })));
    assert.equal(tabs.filter((t) => t.on).length, 1);
    assert.notEqual(tabs.find((t) => t.on).line, tabs.find((t) => !t.on).line);
    if (mobile) {
      assert.ok(Math.max(...tabs.map((t) => t.w)) - Math.min(...tabs.map((t) => t.w)) <= 1, `equal columns: ${tabs.map((t) => t.w)}`);
      assert.ok(tabs.every((t) => t.h >= 44), `tabs ${tabs.map((t) => t.h)}`);
    }
    // The menu a phone opens for the order has its title.
    assert.equal(await page.getByLabel("Ordenar por", { exact: true }).locator("optgroup").getAttribute("label"), "Ordenar por");
    // «Pedir» is by the title, not among the tools.
    assert.equal(await bar.getByRole("button", { name: /^Pedir/ }).count(), 0);
    await page.getByRole("button", { name: /^Pedir/ }).first().waitFor();
    // The search: an icon that opens the field where it was, with the focus.
    const open = page.getByRole("button", { name: "Buscar peticiones" });
    const field = page.getByRole("searchbox", { name: "Buscar peticiones" });
    assert.equal(await field.count(), 0);
    await open.click();
    assert.equal(await field.evaluate((e) => e === document.activeElement), true);
    assert.deepEqual(await box(), at);
    await field.fill("dune");
    assert.deepEqual(await titles(), ["Dune: Parte dos"]);
    await shot("22-barra-buscando");
    // It stays open while it has text, in whichever tab.
    await chip("Resueltas").click();
    assert.equal(await field.inputValue(), "dune");
    await page.getByText("Nada coincide con el filtro").waitFor();
    await chip("Abiertas").click();
    await field.press("Escape");
    assert.equal(await field.count(), 0);
    assert.equal((await titles()).length, 4);
    await page.waitForTimeout(100);
    assert.equal(await open.evaluate((e) => e === document.activeElement), true);
    await open.click();
    await field.fill("oppen");
    await page.getByRole("button", { name: "Cerrar la búsqueda" }).click();
    assert.equal(await field.count(), 0);
    assert.equal((await titles()).length, 4);
    // Same place and height in every tab.
    await chip("Resueltas").click();
    assert.deepEqual(await box(), at);
    await chip("Abiertas").click();
    assert.deepEqual(await box(), at);
    assert.deepEqual(await overflow(), [0, 0]);
  });
  const tip = page.locator(".ui-tip");
  /** The tooltip says it, whole on the screen and over everything. */
  const whole = async (text) => {
    await tip.waitFor();
    assert.equal(await tip.innerText(), text);
    const b = await tip.boundingBox();
    const screen = page.viewportSize();
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= screen.width && b.y + b.height <= screen.height, `${text}: ${JSON.stringify(b)}`);
    // Not under the bar nor cut by it: every corner is its own.
    assert.equal(await tip.evaluate((el) => {
      el.style.pointerEvents = "auto";
      const r = el.getBoundingClientRect();
      const own = [[r.left + 2, r.top + r.height / 2], [r.right - 2, r.top + r.height / 2], [r.left + r.width / 2, r.top + 2], [r.left + r.width / 2, r.bottom - 2]].every(([x, y]) => document.elementFromPoint(x, y) === el);
      el.style.pointerEvents = "";
      return own;
    }), true, `${text}: covered`);
  };
  await check(mobile ? "by touch nothing depends on a tooltip" : "an icon alone says what it does: a tooltip on hover and on keyboard focus, whole on the screen", async () => {
    await chip("Abiertas").click();
    const search = page.getByRole("button", { name: "Buscar peticiones" });
    const refresh = page.getByRole("button", { name: "Actualizar la lista" });
    if (mobile) {
      await search.tap();
      await page.waitForTimeout(500);
      assert.equal(await tip.count(), 0);
      await page.getByRole("button", { name: "Cerrar la búsqueda" }).click();
      return;
    }
    // Not the browser's own, which is slow and small.
    for (const b of [search, refresh, mine]) assert.equal(await b.getAttribute("title"), null);
    await search.hover();
    assert.equal(await tip.count(), 0); // not at once
    await whole("Buscar peticiones");
    await shot("23-tooltip");
    await refresh.hover();
    await whole("Actualizar la lista");
    await page.mouse.move(400, 500);
    await tip.waitFor({ state: "detached" });
    // By keyboard.
    await mine.focus();
    for (let i = 0; i < 6 && !(await search.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
    await whole("Buscar peticiones");
    await page.keyboard.press("Tab");
    await whole("Actualizar la lista");
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "detached" });
    // On a card: the vote and, with a pointer, the bolt.
    const card = page.locator("article.media-card", { hasText: "Dune: Parte dos" });
    await card.locator(".peticion-vote").hover();
    await tip.waitFor();
    assert.match(await tip.innerText(), /vot/i);
    await card.locator(".peticion-auto").hover();
    await whole("Descargar automáticamente cuando esté en el FTP");
    await page.mouse.move(400, 5);
    await tip.waitFor({ state: "detached" });
  });
  const cardOf = (title) => page.locator("article.media-card", { hasText: title });
  const dialog = page.getByRole("dialog");
  const openDetails = (title) => cardOf(title).getByRole("button", { name: /^Ver la petición/ }).click();
  const closeDetails = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  };
  await check("«Resueltas»: uploaded and rejected, the latest first, with the reason", async () => {
    await chip("Resueltas").click();
    assert.deepEqual(await titles(), ["Tiburón 5", "Del revés 2"]);
    await cardOf("Tiburón 5").getByText("Rechazada", { exact: true }).waitFor();
    await cardOf("Del revés 2").getByText("Subida", { exact: true }).waitFor();
    assert.equal(await cardOf("Tiburón 5").locator(".peticion-vote").isDisabled(), true);
    // Nothing to wait for on a rejected one; the order is fixed here.
    assert.equal(await cardOf("Tiburón 5").locator(".peticion-auto").count(), 0);
    assert.equal(await page.getByLabel("Ordenar por", { exact: true }).count(), 0);
    await page.waitForTimeout(300);
    await shot("17-resueltas");
    await openDetails("Tiburón 5");
    await dialog.getByText("Motivo del rechazo").waitFor();
    await dialog.getByText("No existe en ningún sitio").waitFor();
    await dialog.getByRole("button", { name: "Reabrir" }).waitFor();
    assert.equal(await dialog.locator("[data-peticion-autodl]").count(), 0);
    await closeDetails();
    await chip("Abiertas").click();
  });

  await check("most voted first, ranked", async () => {
    assert.deepEqual(await titles(), ["La casa del dragón", "Dune: Parte dos", "Juego de tronos", "Oppenheimer"]);
    await page.getByTitle("Puesto 1").first().waitFor();
  });
  await check("no «Futuras» while there are none", async () => assert.equal(await chip("Futuras").count(), 0));
  await check("every card is the same size, whatever it has", async () => {
    const sizes = await page.locator("article.media-card").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    assert.equal(new Set(sizes).size, 1, `heights ${sizes}`);
  });
  await check("the grid lines up with the library's: same columns, edge to edge", async () => {
    const { first, width, pane, side } = await page.locator("article.media-card").first().evaluate((el) => {
      const card = el.getBoundingClientRect();
      const grid = el.parentElement.getBoundingClientRect();
      const pane = el.closest("[data-peticiones-pane]");
      // The page's own margin: 24px on a desktop, 14px on a phone.
      return { first: card.width, width: grid.width, pane: pane.clientWidth, side: parseFloat(getComputedStyle(el.closest(".peticiones-grid").parentElement.parentElement).paddingLeft) };
    });
    assert.equal(side, mobile ? 14 : 24);
    assert.equal(Math.round(width), pane - 2 * side);
    const cols = Math.floor((width + 16) / (160 + 16));
    assert.ok(Math.abs(first - (width - 16 * (cols - 1)) / cols) < 1, `card ${first} in ${width}`);
  });
  await check("the details show who asked, the staff note, the votes and the members' notes", async () => {
    await openDetails("Dune: Parte dos");
    await dialog.getByText("2024 · Película").waitFor();
    await dialog.getByText(/^Pedida por laura el /).waitFor();
    await dialog.getByText("3 votos").waitFor();
    await dialog.getByText("UHD 2", { exact: true }).waitFor();
    await dialog.getByText("HD 1", { exact: true }).waitFor();
    await dialog.getByText("No hay versión en 4K todavía", { exact: false }).waitFor();
    await dialog.getByText("En castellano, por favor").waitFor();
    await page.waitForTimeout(300);
    await shot("08-ficha");
    await closeDetails();
  });

  await check("order: oldest, and it is remembered", async () => {
    await page.getByLabel("Ordenar por", { exact: true }).selectOption("oldest");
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

  const nameOf = (title) => cardOf(title).getByRole("button", { name: /^Ver la petición/ }).getAttribute("aria-label");
  await check("a card says the quality, split when people differ: drawn when it fits, and always in its name", async () => {
    assert.match(await nameOf("Dune: Parte dos"), /Pendiente · 3 votos · UHD 2, HD 1$/);
    assert.match(await nameOf("Juego de tronos"), /^Ver la petición de Juego de tronos · T04\. Aceptada · 2 votos · HD$/);
    await cardOf("Dune: Parte dos").getByText("UHD 2", { exact: true }).waitFor({ state: "attached" });
    await cardOf("Dune: Parte dos").getByText("HD 1", { exact: true }).waitFor({ state: "attached" });
    await cardOf("Juego de tronos").getByText("HD", { exact: true }).waitFor();
    assert.deepEqual(await cardFaults(), []);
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
    assert.match(await nameOf("Juego de tronos"), /3 votos · UHD 1, HD 1$/);
    assert.equal(await cardOf("Juego de tronos").locator(".peticion-vote").getAttribute("aria-pressed"), "true");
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
  await check("the details take my vote back, and vote again", async () => {
    await openDetails("Juego de tronos");
    await dialog.getByRole("button", { name: "Quitar mi voto" }).click();
    await dialog.getByRole("button", { name: "Votar", exact: true }).waitFor();
    assert.equal(unvotes.at(-1), 2);
    await dialog.getByText("2 votos").waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Quitar mi voto" }).count(), 0);
    await dialog.getByRole("button", { name: "Votar", exact: true }).click();
    await dialog.getByRole("radio", { name: /1080p/ }).click();
    await dialog.getByRole("button", { name: "Votar", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(asks.at(-1).tmdb_id, 1002);
    assert.equal(await cardOf("Juego de tronos").locator(".peticion-vote").getAttribute("aria-pressed"), "true");
  });
  await check("the details turn the automatic download on, with its profile, and off", async () => {
    const auto = dialog.getByRole("switch", { name: "Descargar automáticamente cuando esté en el FTP" });
    assert.equal(await cardOf("Dune: Parte dos").locator(".peticion-bolt").count(), 0);
    await openDetails("Dune: Parte dos");
    assert.equal(await auto.getAttribute("aria-checked"), "false");
    // In sight as the details open, before the votes: nobody has to look for it.
    await page.waitForTimeout(350);
    const seen = await dialog.locator("[data-peticion-autodl]").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const votes = [...el.parentElement.children].find((c) => c !== el && /voto/i.test(c.textContent) && (el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING));
      return { whole: r.top >= 0 && r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[data-peticion-autodl]") === el, afterVotes: !!votes };
    });
    assert.deepEqual(seen, { whole: true, afterVotes: false });
    await auto.click();
    // Turning it on asks for the profile, as on the card.
    await dialog.getByLabel("Perfil de calidad", { exact: true }).selectOption("2");
    await dialog.getByRole("button", { name: "Activar" }).click();
    assert.deepEqual(puts.at(-1), { id: 1, enabled: true, profile_id: 2 });
    // Back in the details, on and with its profile.
    await dialog.getByText("Perfil: 4K HDR").waitFor();
    assert.equal(await auto.getAttribute("aria-checked"), "true");
    await page.waitForTimeout(300);
    await shot("18-ficha-auto");
    await dialog.getByRole("button", { name: "Cambiar perfil" }).click();
    assert.equal(await dialog.getByLabel("Perfil de calidad", { exact: true }).inputValue(), "2");
    // Leaving it as it was goes back to the details too.
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await auto.waitFor();
    await closeDetails();
    // The card says it: the green bolt, and its name.
    await cardOf("Dune: Parte dos").locator(".peticion-bolt").waitFor();
    assert.match(await nameOf("Dune: Parte dos"), /Descarga automática activada$/);
    await openDetails("Dune: Parte dos");
    await auto.click();
    await page.getByText("Descarga automática desactivada").first().waitFor();
    assert.deepEqual(puts.at(-1), { id: 1, enabled: false, profile_id: null });
    assert.equal(await auto.getAttribute("aria-checked"), "false");
    await closeDetails();
    await cardOf("Dune: Parte dos").locator(".peticion-bolt").waitFor({ state: "detached" });
  });
  await check(mobile ? "by touch the card has no bolt button: it is in the details" : "with a pointer the card offers the bolt, and the keyboard reaches it", async () => {
    const bolt = cardOf("Dune: Parte dos").locator(".peticion-auto");
    if (mobile) return assert.equal(await bolt.isVisible(), false);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    assert.equal(await bolt.evaluate((el) => getComputedStyle(el).opacity), "0");
    await cardOf("Dune: Parte dos").getByRole("button", { name: /^Ver la petición/ }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert.equal(await bolt.evaluate((el) => el === document.activeElement), true);
    await page.waitForTimeout(250);
    assert.equal(await bolt.evaluate((el) => getComputedStyle(el).opacity), "1");
    await page.keyboard.press("Enter");
    await dialog.getByLabel("Perfil de calidad", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await dialog.waitFor({ state: "detached" });
  });
  // Without the toasts on top.
  await page.mouse.move(5, 5);
  await page.locator(".ui-toast-subject").first().waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
  // A toast under the last tap stays while it is «hovered»: close what is left.
  for (const close of await page.locator(".ui-toast-subject").locator("xpath=ancestor::*[.//button][1]//button").all()) await close.click().catch(() => undefined);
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
    assert.deepEqual(await counts(), ["3", "3"]);
    await mine.click();
    assert.equal((await mine.innerText()).replace(/\D/g, ""), "5");
    await mine.click();
    await menuCount("3");
  });

  // ── Titles no platform has yet ──
  const place = (name, countries, total = countries.length) => ({ name, countries, total });
  const future = (id, type, title, year, season, status, by, release_date, premiere) =>
    req(id, type, title, year, season, status, by, 3, 1, false, { release_state: "future", release_date, ...(premiere && { premiere }) });
  requests.push(
    future(6, "movie", "La odisea del faro", 2099, null, "pending", "marta", "2099-03-12", ["cinema"]),
    future(15, "tv", "Mar de fondo", 2099, 3, "accepted", "javi", "2099-05-02", ["Netflix"]),
    // An older server says nothing about where.
    future(16, "movie", "Niebla", 2099, null, "accepted", "javi", "2099-07-01"),
    { ...future(17, "movie", "Cabo Frío", 2099, null, "pending", "marta", "2099-08-09", ["Hulu"]), premiere_at: [place("Hulu", ["US"])] },
    future(7, "tv", "Puerto Norte", 2026, 2, "accepted", "javi", "2026-10-22", ["cinema"]),
    future(12, "movie", "Costa de hielo", 2028, null, "accepted", "laura", null, []),
    req(8, "movie", "El último tren", 2026, null, "pending", "laura", 6, 1, false, { release_state: "stream", release_date: "2026-10-02", platforms: ["Netflix", "Filmin"], platforms_at: [place("Netflix", ["ES", "US", "GB"], 34), place("Filmin", ["ES"])] }),
    req(18, "movie", "Línea de costa", 2026, null, "pending", "laura", 6, 1, false, { release_state: "stream", release_date: "2026-11-20", platforms: ["Hulu", "Crave"], platforms_at: [place("Hulu", ["US"]), place("Crave", ["CA"])] }),
    req(9, "movie", "Ciudad de sal", 2026, null, "pending", "laura", 5, 1, false, { release_state: "rent", release_date: "2026-11-02", platforms: ["Rakuten TV", "Apple TV"] }),
    req(10, "movie", "Tierra quemada", 2025, null, "pending", "javi", 4, 1, false, { release_state: "stream", release_date: "2025-11-02", platforms: ["Tele Barrio"] }),
    req(11, "movie", "Humo blanco", 1998, null, "pending", "javi", 4, 1, false, { release_state: "none", release_date: "1998-11-02", platforms: [] }),
    req(14, "movie", "Solo la pido yo", 2020, null, "pending", "pablo", 1, 1, true),
  );
  for (const r of requests.slice(-12)) known.add(r.title);
  await page.goto(`http://localhost:${port}/peticiones`);
  await cardOf("El último tren").waitFor();
  const mark = (title) => cardOf(title).locator("[data-peticion-future]");
  await check("«Futuras» shows only what is not out yet, when and where it comes out, and its state", async () => {
    assert.equal((await chip("Futuras").innerText()).replace(/\D/g, ""), "6");
    await chip("Futuras").click();
    // The calendar comes first; the posters are one click away.
    await page.locator("[data-agenda-group]").first().waitFor();
    await toView("Carteles");
    // By release: not out yet (no date last), then the ones already out.
    assert.deepEqual(await titles(), ["La odisea del faro", "Mar de fondo", "Niebla", "Cabo Frío", "Costa de hielo", "Puerto Norte"]);
    assert.equal(await page.getByLabel("Ordenar por", { exact: true }).inputValue(), "release");
    // One list, drawn as in «Resueltas».
    assert.equal(await page.locator(".peticiones-grid").count(), 1);
    assert.equal(await page.getByRole("heading", { name: /Por estrenar|Aún sin plataforma/ }).count(), 0);
    const text = async (title) => (await mark(title).innerText()).replace(/\s+/g, " ").trim();
    assert.equal(await text("La odisea del faro"), "En cines 12 mar 2099");
    // A platform is its logo; its name is in the card's.
    assert.equal(await text("Mar de fondo"), "2 may 2099");
    assert.deepEqual(await mark("Mar de fondo").locator("img").evaluateAll((l) => l.map((i) => i.alt)), ["Netflix"]);
    assert.match(await nameOf("Mar de fondo"), /^Ver la petición de Mar de fondo · T03\. En Netflix 2 may 2099 · Aceptada · 1 voto$/);
    assert.equal(await text("Niebla"), "Estreno 1 jul 2099");
    // In another country, its code goes by the logo.
    assert.equal(await text("Cabo Frío"), "Hu US 9 ago 2099");
    assert.match(await nameOf("Cabo Frío"), /En Hulu \(Estados Unidos\) 9 ago 2099/);
    assert.equal(await text("Costa de hielo"), "Sin fecha de estreno");
    // Out is not on a platform: it only says what is still missing.
    assert.equal(await text("Puerto Norte"), "Aún sin plataforma");
    assert.equal(await page.getByText(/estrenada/i).count(), 0);
    // Accepting it doesn't take away that it is future, nor the other way round.
    await cardOf("Puerto Norte").getByText("Aceptada", { exact: true }).waitFor();
    await cardOf("La odisea del faro").getByText("Pendiente", { exact: true }).waitFor();
    assert.deepEqual(await cardFaults(), []);
    assert.deepEqual(await overflow(), [0, 0]);
    await page.waitForTimeout(400);
    await shot("10-futuras");
  });
  await check("«Futuras» as a calendar: by month, undated and out at the end, with where each comes out", async () => {
    await toView("Calendario");
    const groups = page.locator("[data-agenda-group]");
    assert.deepEqual(await groups.evaluateAll((l) => l.map((g) => g.getAttribute("aria-label"))), ["Marzo 2099", "Mayo 2099", "Julio 2099", "Agosto 2099", "Sin fecha de estreno", "Aún sin plataforma"]);
    assert.equal(await page.getByLabel("Ordenar por", { exact: true }).count(), 0);
    assert.deepEqual(await overflow(), [0, 0]);
    await page.waitForTimeout(400);
    await shot("15-calendario");
    // The one not out yet is the next release, with its date and place; the one already out is in its box.
    const next = page.locator('[data-agenda-group="2099-03"] button', { hasText: "La odisea del faro" });
    await next.getByText("Próximo estreno").waitFor();
    await next.getByText("12 de marzo de 2099").first().waitFor();
    assert.match((await next.locator(".agenda-count").innerText()).replace(/\s+/g, " "), /^\d+ días para el estreno en cines$/);
    const onNetflix = page.locator('[data-agenda-group="2099-05"] button', { hasText: "Mar de fondo · T03" });
    await onNetflix.getByText("En Netflix").waitFor();
    assert.equal(await onNetflix.locator(".agenda-where img").getAttribute("alt"), "Netflix");
    assert.equal(await page.locator('[data-agenda-group="2099-07"] .agenda-where').count(), 0);
    await page.locator('[data-agenda-group="2099-08"]').getByText("En Hulu (Estados Unidos)").waitFor();
    await page.locator('[data-agenda-group="released"]').getByText("Ya se estrenaron, pero todavía no están en ninguna plataforma.").waitFor();
    const out = page.locator('[data-agenda-group="released"] button', { hasText: "Puerto Norte · T02" });
    await out.getByText(/^Se estrenó en cines el 22 oct( 2026)? · aún sin plataforma$/).waitFor();
    await out.click();
    await dialog.getByText("Futura", { exact: true }).waitFor();
    await dialog.getByText("Se estrenó en cines el 22 de octubre de 2026 y aún no está en ninguna plataforma.").waitFor();
    await closeDetails();
    // Reloading stays in the tab and the view it was in.
    // Closing them takes a step back in the history: not in the middle of it.
    await page.waitForFunction(() => !history.state?.overlay);
    await page.reload();
    await groups.first().waitFor();
    assert.equal(await chip("Futuras").getAttribute("aria-pressed"), "true");
    await toView("Carteles");
    await cardOf("Puerto Norte").waitFor();
    await page.reload();
    await cardOf("Puerto Norte").waitFor();
    assert.equal(await chip("Futuras").getAttribute("aria-pressed"), "true");
  });
  await check("«Abiertas» never has them, nor a switch to bring them", async () => {
    await chip("Abiertas").click();
    const open = await titles();
    for (const title of ["Puerto Norte", "La odisea del faro", "Mar de fondo", "Niebla", "Costa de hielo"]) assert.ok(!open.includes(title), title);
    assert.equal((await chip("Abiertas").innerText()).replace(/\D/g, ""), String(open.length));
    assert.equal(await page.locator("[data-peticion-future]").count(), 0);
    assert.equal(await pane.getByRole("switch").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("boxteam.peticiones.showFuture")), null);
    await page.waitForTimeout(400);
    await shot("09-abiertas-sin-futuras");
  });
  await check("each open card shows where it is now", async () => {
    await chip("Abiertas").click();
    const at = (title) => cardOf(title).locator("[data-peticion-platforms]");
    assert.deepEqual(await at("El último tren").locator("img").evaluateAll((l) => l.map((i) => i.alt)), ["Netflix", "Filmin"]);
    assert.equal((await at("El último tren").innerText()).trim(), "ES");
    assert.match(await nameOf("El último tren"), /En Netflix \(España y 33 países más\) y Filmin \(España\)$/);
    assert.match(await nameOf("Línea de costa"), /En Hulu \(Estados Unidos\) y Crave \(Canadá\)$/);
    assert.equal(await at("Línea de costa").locator("[data-peticion-country=US]").count(), 1);
    assert.equal((await at("Ciudad de sal").locator("span").innerText()).trim(), "Alquiler");
    assert.equal(await at("Ciudad de sal").locator("img").count(), 2);
    assert.equal((await at("Tierra quemada").innerText()).trim(), "Tele Barrio");
    assert.equal(await at("Humo blanco").count(), 0);
    assert.equal(await at("Puerto Norte").count(), 0);
    assert.match(await nameOf("Ciudad de sal"), /Para alquilar o comprar en Rakuten TV y Apple TV$/);
    assert.deepEqual(await cardFaults(), []);
    await at("Ciudad de sal").locator("span").scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot("12-plataformas");
  });
  await check("the details say when and where it comes out, or where it is", async () => {
    await chip("Futuras").click();
    for (const [title, text] of [
      ["La odisea del faro", "Se estrena en cines el 12 de marzo de 2099. Todavía no se sabe a qué plataforma llegará después."],
      ["Mar de fondo", "Se estrena en Netflix el 2 de mayo de 2099."],
      ["Niebla", "Se estrena el 1 de julio de 2099. Todavía no se sabe cuándo llegará a una plataforma."],
      ["Costa de hielo", "Aún no está en ninguna plataforma. Sin fecha de estreno."],
    ]) {
      await openDetails(title);
      await dialog.getByText("Futura", { exact: true }).waitFor();
      await dialog.getByText(text).waitFor();
      if (title === "La odisea del faro") {
        await page.waitForTimeout(300);
        await shot("11-ficha-futura");
      }
      await closeDetails();
    }
    await chip("Abiertas").click();
    await openDetails("El último tren");
    await dialog.getByText("En Netflix (España y 33 países más) y Filmin (España).").waitFor();
    await page.waitForTimeout(300);
    await shot("13-ficha-plataformas");
    await closeDetails();
    await openDetails("Humo blanco");
    await dialog.getByText("Ahora mismo no está en ninguna plataforma.").waitFor();
    await closeDetails();
  });
  await check("my only vote: the details ask before withdrawing the request", async () => {
    await openDetails("Solo la pido yo");
    await dialog.getByRole("button", { name: "Retirar la petición" }).click();
    // The details close: the request would vanish under them.
    await page.getByText("Tu voto es el único de «Solo la pido yo»", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Mantener" }).click();
    assert.equal(unvotes.includes(14), false);
    await openDetails("Solo la pido yo");
    await dialog.getByRole("button", { name: "Retirar la petición" }).click();
    await page.getByRole("button", { name: "Retirar", exact: true }).click();
    await cardOf("Solo la pido yo").waitFor({ state: "detached" });
    assert.equal(unvotes.at(-1), 14);
  });
  // The narrowest phone, and this one: nothing cut, nothing dropped that must stay, no sideways scroll.
  for (const w of mobile ? [390, 320] : [1440, 1200, 1024, 768, 320]) {
    await check(`${w}px: no line of a card is cut, the season shows, nothing scrolls sideways`, async () => {
      await page.setViewportSize({ width: w, height: 844 });
      await chip("Abiertas").click();
      await cardOf("Ciudad de sal").waitFor();
      await page.waitForTimeout(300);
      assert.deepEqual(await cardFaults(), []);
      assert.deepEqual(await overflow(), [0, 0]);
      const widths = await page.locator("article.media-card").evaluateAll((l) => [...new Set(l.map((c) => Math.round(c.getBoundingClientRect().width)))]);
      assert.equal(widths.length, 1, `card widths ${widths}`);
      if (w === 320) assert.ok(widths[0] >= 130 && widths[0] < 160, `two a row: ${widths[0]}px`);
      // Renting is not a subscription: the word stays before any logo.
      assert.equal(await cardOf("Ciudad de sal").getByText("Alquiler", { exact: true }).isVisible(), true);
      assert.equal(await cardOf("La casa del dragón").locator(".peticion-season").isVisible(), true);
      const barBox = () => page.locator(".peticiones-bar").evaluate((el) => [Math.round(el.getBoundingClientRect().top), Math.round(el.getBoundingClientRect().height)]);
      const barAt = await barBox();
      // Pulling down refreshes too: the button goes only where there is no room.
      assert.equal(await page.getByRole("button", { name: "Actualizar la lista" }).isVisible(), w >= 360);
      await chip("Futuras").click();
      await toView("Carteles");
      await page.waitForTimeout(300);
      if (w < 768) {
        // One button, with the word of the view it leads to.
        const to = page.locator(".peticiones-view");
        assert.equal((await to.innerText()).trim(), "Calendario");
        // The ring is the keyboard's: a tap leaves none.
        await to.click();
        assert.equal(await to.evaluate((e) => getComputedStyle(e).outlineStyle), "none");
        await to.click();
        assert.equal((await to.innerText()).trim(), "Calendario");
        assert.equal(await to.locator("span").isVisible(), true);
      } else {
        // 1200px is the smallest the app's window gets (tauri.conf.json), with the side menu open:
        // there, icon and word. Below that the icon, with its tooltip.
        const words = w >= 1200;
        assert.equal(await page.locator("aside, nav").first().isVisible(), true);
        const calendar = page.getByRole("button", { name: "Calendario", exact: true });
        assert.equal(await calendar.locator("[data-tip-word]").isVisible(), words, `view words at ${w}`);
        assert.equal(await page.locator(".peticiones-order [data-tip-word]").isVisible(), words, `order in words at ${w}`);
        await calendar.hover();
        if (words) {
          await page.waitForTimeout(500);
          assert.equal(await tip.count(), 0, `the word is there at ${w}: no tooltip`);
        } else await whole("Calendario");
        for (const [name, text] of [["Buscar peticiones", "Buscar peticiones"], ["Actualizar la lista", "Actualizar la lista"]]) {
          await page.getByRole("button", { name }).hover();
          await whole(text);
        }
        await shot(`25-barra-${w}-tooltip`);
        await page.mouse.move(5, 5);
        await tip.waitFor({ state: "detached" });
        // The ring is the keyboard's: a click leaves none.
        await page.getByRole("button", { name: "Carteles", exact: true }).click();
        assert.equal(await page.getByRole("button", { name: "Carteles", exact: true }).evaluate((e) => getComputedStyle(e).outlineStyle), "none");
        // «Pedir» stays on the title's row, however small the window.
        const [title, ask] = await Promise.all([page.locator(".page-toolbar h1").boundingBox(), page.getByRole("button", { name: /^Pedir/ }).first().boundingBox()]);
        assert.ok(Math.abs(title.y + title.height / 2 - (ask.y + ask.height / 2)) < 4 && ask.x > title.x + title.width, `«Pedir» off the title's row at ${w}`);
        // Nothing of the bar over anything else of it.
        const boxes = await page.locator(".peticiones-tabs button, .peticiones-tools > *, .peticiones-views > *").evaluateAll((l) => l.filter((e) => e.getClientRects().length && !e.matches(".peticiones-views")).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
        const hit = boxes.some((a, i) => boxes.some((b, j) => j > i && a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5));
        assert.equal(hit, false, `the bar overlaps at ${w}`);
      }
      // Never part of a title that is cut: its own piece.
      for (const [title, code] of [["Puerto Norte", "T02"], ["Mar de fondo", "T03"]]) {
        const season = cardOf(title).locator(".peticion-season");
        assert.equal(await season.innerText(), code);
        assert.equal(await season.isVisible(), true);
      }
      if (w === 320) {
        // Small: the date short by its calendar, and accepted as its check.
        assert.equal((await mark("La odisea del faro").innerText()).trim(), "Cines · 12 mar");
        assert.equal((await mark("Puerto Norte").innerText()).trim(), "Sin plataforma");
        assert.equal(await cardOf("Puerto Norte").locator(".peticion-state svg").isVisible(), true);
        assert.equal(await cardOf("Puerto Norte").locator(".peticion-state").getAttribute("title"), "Aceptada");
        assert.equal(await cardOf("Puerto Norte").getByText("Aceptada", { exact: true }).isVisible(), false);
        await cardOf("Puerto Norte").scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await shot(`19-tarjetas-320${mobile ? "" : "-desde-escritorio"}`);
      }
      for (const [tab, view] of [["Futuras", "Carteles"], ["Futuras", "Calendario"], ["Resueltas"]]) {
        await chip(tab).click();
        if (view) await toView(view);
        await page.waitForTimeout(250);
        assert.deepEqual(await overflow(), [0, 0], `${tab} ${view ?? ""}`);
        if (view !== "Calendario") assert.deepEqual(await cardFaults(), [], `${tab} ${view ?? ""}`);
        // The bar stays where it was, as tall as it was, and all of it inside.
        assert.deepEqual(await barBox(), barAt, `${tab} ${view ?? ""}`);
        const out = await page.locator(".peticiones-bar button, .peticiones-bar select").evaluateAll((l) => l.filter((e) => e.getClientRects().length && (e.getBoundingClientRect().right > innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).length);
        assert.equal(out, 0, `${tab} ${view ?? ""}: tools out of the screen`);
        if (w < 1440) await shot(`24-barra-${w}-${(view ?? tab).toLowerCase()}`);
      }
      // The top of the page: tabs on one row, the tools on another, no more.
      assert.ok(barAt[1] <= (w < 900 ? 100 : 50), `bar ${barAt[1]}px tall`);
      await openDetails("Tiburón 5");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await closeDetails();
      await chip("Futuras").click();
      await toView("Carteles");
      await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    });
  }
  await check("a card as small as 112px still shows it all whole, and 128px too", async () => {
    for (const w of [128, 112]) {
      const style = await page.addStyleTag({ content: `.peticiones-grid { grid-template-columns: repeat(auto-fill, ${w}px) !important; }` });
      await page.waitForTimeout(250);
      assert.deepEqual(await cardFaults(), [], `${w}px`);
      assert.equal((await mark("Puerto Norte").innerText()).trim(), "Sin plataforma");
      assert.equal(await cardOf("Puerto Norte").locator(".peticion-state svg").isVisible(), true);
      assert.equal(await cardOf("Puerto Norte").locator(".peticion-season").isVisible(), true);
      await cardOf("Puerto Norte").scrollIntoViewIfNeeded();
      await shot(`20-tarjetas-${w}`);
      await chip("Abiertas").click();
      assert.deepEqual(await cardFaults(), [], `${w}px, open`);
      await chip("Futuras").click();
      await style.evaluate((el) => el.remove());
    }
  });
  await check("the longest «Cines» lines fit in the smallest cards, accepted ones too", async () => {
    const before = requests;
    const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const soon = { "La odisea del faro": 28, "Mar de fondo": 1, "Niebla": 0 };
    requests = requests.map((r) => (r.title in soon ? { ...r, status: "accepted", premiere: ["cinema"], release_date: inDays(soon[r.title]) } : r));
    await page.getByRole("button", { name: "Actualizar" }).click();
    await mark("Niebla").getByText("hoy").first().waitFor({ state: "attached" });
    for (const w of [158, 145, 144, 128, 112]) {
      const style = await page.addStyleTag({ content: `.peticiones-grid { grid-template-columns: repeat(auto-fill, ${w}px) !important; }` });
      await page.waitForTimeout(250);
      assert.deepEqual(await cardFaults(), [], `${w}px`);
      const said = await Promise.all(Object.keys(soon).map(async (t) => (await mark(t).innerText()).trim()));
      assert.deepEqual(said, ["Cines · 28 días", "Cines · mañana", "Cines · hoy"], `${w}px`);
      await shot(`23-cines-${w}`);
      await style.evaluate((el) => el.remove());
    }
    requests = before;
    await page.getByRole("button", { name: "Actualizar" }).click();
    await mark("La odisea del faro").getByText("12 mar").first().waitFor({ state: "attached" });
  });
  await check("once the last one is out, back to «Abiertas»", async () => {
    await chip("Futuras").click();
    await toView("Carteles");
    requests = requests.map((r) => (r.release_state === "future" ? { ...r, release_state: "stream", platforms: ["Netflix"] } : r));
    await page.getByRole("button", { name: "Actualizar" }).click();
    await chip("Futuras").waitFor({ state: "detached" });
    assert.ok((await titles()).includes("El último tren"));
  });
  await check("«Abiertas» empty with future ones left: it says so and leads to them", async () => {
    requests = requests.filter((r) => r.status !== "pending" && r.status !== "accepted");
    requests.push({ ...requests[0], id: 20, title: "La última ola", status: "pending", release_state: "future", release_date: "2099-09-09", platforms: [], voted_by_me: false, waiting: false });
    await page.getByRole("button", { name: "Actualizar" }).click();
    await page.getByText("Solo quedan peticiones futuras").waitFor();
    assert.equal(await page.locator("article.media-card").count(), 0);
    await shot("21-solo-futuras");
    await page.getByRole("button", { name: "Ver las futuras (1)" }).click();
    assert.equal(await chip("Futuras").getAttribute("aria-pressed"), "true");
    await page.getByText("La última ola").first().waitFor();
  });
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message.split("\n")[0]}`);
  await shot("99-error").catch(() => undefined);
} finally {
  if (pageErrors.length) {
    failed = true;
    console.log(`page errors: ${pageErrors.join(" | ")}`);
  }
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
