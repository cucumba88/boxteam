#!/usr/bin/env node
// End-to-end checks of the scroll position when going back, in web mode
// against a mocked API, on a phone and on a computer.
//
// Usage: npm run build && node scripts/e2e/scroll-back.mjs [--dist dist] [--port 4447]
// Playwright is resolved from NODE_PATH or a local install; set
// BOXTEAM_E2E_BROWSER to use an installed Chromium browser.
//
// Checks:
//   1. Back from a title, Ajustes or another section leaves the list on the
//      same pixel, also when the list takes a while to load again.
//   2. A section opened by its button, and a new filter, start at the top.
//   3. Scrolling while the list loads wins over the remembered position.
//   4. Back from a title opened in Descubrir returns to Descubrir, by gesture
//      or by the title's own button, with its rows where they were.
//   5. Two visits to a section keep two places.
//   6. The menu leads to a section's main page, whatever was open in it.

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const args = Object.fromEntries(
  process.argv.slice(2).flatMap((cur, i, arr) => (cur.startsWith("--") ? [[cur.slice(2), arr[i + 1]]] : [])),
);
const port = Number(args.port ?? 4447);
const dist = resolve(args.dist ?? "dist");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  let file = join(dist, path);
  if (!existsSync(file) || path.endsWith("/")) file = join(dist, "index.html");
  res.setHeader("Content-Type", MIME[extname(file)] ?? "text/html");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, r));

const KINDS = ["movie", "tv", "movie", "documentary"];
const media = Array.from({ length: 900 }, (_, i) => {
  const kind = KINDS[i % 4];
  const tv = kind === "tv";
  return {
    id: i + 1, account_id: 1, ftp_path: `/media/${i}.mkv`, filename: `Titulo.${i}.mkv`, size_bytes: 5e9,
    title: `Título ${i}`, year: 1990 + (i % 30), resolution: i % 3 ? "1080p" : "2160p", release_type: "WEB-DL", media_type: kind,
    tmdb_id: 1000 + i, tmdb_type: tv ? "tv" : "movie", tmdb_title: `Título ${i}`, tmdb_poster: `/p${i}.jpg`,
    season: tv ? 1 : null, episode: tv ? 1 : null, indexed_at: "2026-01-01",
  };
});
const followed = Array.from({ length: 80 }, (_, i) => ({
  id: i + 1, user_id: 1, tmdb_id: 5000 + i, tmdb_type: i % 2 ? "movie" : "tv", title: `Seguido ${i}`, poster: `/p${i}.jpg`, overview: "", status: "x",
  release_date: "2026-01-01", year: 2026, latest_season: 2, next_episode_date: null, scope: "all", auto_download: 0, profile_id: 1, added_at: "2026-12-01", library_count: 0, library_status: "pending",
}));
const requests = Array.from({ length: 80 }, (_, i) => ({
  id: i + 1, account_id: 1, media_type: "movie", tmdb_id: 500 + i, season: null, title: `Pedido ${i}`, year: 2025, poster_path: null, status: "pending", reject_reason: null,
  created_by: "ana", created_at: 90000 - i, updated_at: 1, votes: 1, voted_by_me: false, admin_note: null, admin_note_at: null, uploaded_at: null, votes_hd: 1, votes_uhd: 0, my_quality: null, my_note: null, voters: [],
}));
const announced = Array.from({ length: 14 }, (_, i) => ({
  id: 1000 + i * 4, media_type: "movie", title: `Título ${i * 4}`, release_date: "2026-01-10", event_date: "2026-01-10", poster_path: "/p1.jpg", backdrop_path: "/p1.jpg",
  vote_average: 7, overview: "", popularity: 9, providers: [], season: null, episode: null,
}));
const peticiones = { account_id: 1, server_url: "https://peticiones.example.invalid", connected: true, username: "ana", role: "user" };
const group = { id: 7, name: "Para ver", until: null, closed: false, created_by: "ana", created_at: 1, shared: false, can_manage: true, titles: 0, votes: 0, posters: [], people: ["ana"] };
// Some documentaries were never matched with a title.
const untitled = media.map((m) => (m.media_type === "documentary" && m.id % 8 === 0 ? { ...m, tmdb_id: null, title: `Suelto ${m.id}`, tmdb_title: null } : m));
const API = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/auth/me": { id: 1, email: "ana@example.invalid", role: "admin", disabled: false },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es", folder_types: "{}" },
  "/api/indexing/status": { running: false },
  "/api/media": media,
  "/api/media/badges": {},
  "/api/uploads": { paused: false, queue_mode: false, items: [] },
  "/api/watchlist": followed,
  "/api/peticiones": requests,
  "/api/peticiones/account": peticiones,
  "/api/peticiones/accounts": [peticiones],
  "/api/peticiones/login": { telegram: false },
  "/api/lists": { lists: [group], telegram: true },
  "/api/lists/7": { ...group, items: [] },
  "/api/discover": announced,
};

const browser = await chromium.launch({ executablePath: process.env.BOXTEAM_E2E_BROWSER || undefined });
const pageErrors = [];
async function open(mobile, path = "", over = {}) {
  const page = await browser.newPage({ locale: "es-ES", viewport: mobile ? { width: 393, height: 852 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.wait = { ms: 0 };
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route(/image\.tmdb\.org/, (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.route(/\/api\//, async (r) => {
    if (page.wait.ms) await new Promise((k) => setTimeout(k, page.wait.ms));
    await r.fulfill({ contentType: "application/json", body: JSON.stringify({ ...API, ...over }[new URL(r.request().url()).pathname] ?? []) }).catch(() => {});
  });
  await page.addInitScript(() => {
    (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1"));
    localStorage.setItem("boxteam.cuenta.telegramLater", "1");
  });
  await page.goto(`http://localhost:${port}/${path}`);
  return page;
}

/** Runs in the page: the box that scrolls the section. */
const FIND = `(() => [...document.querySelectorAll("main *")]
  .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight > 200 && e.scrollHeight > e.clientHeight + 4)
  .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0])()`;
const top = (page) => page.evaluate(`${FIND}?.scrollTop ?? -1`);
const scrollTo = async (page, y) => {
  await page.waitForFunction(`(${FIND}?.scrollHeight ?? 0) > ${y + 1000}`);
  await page.evaluate(`${FIND}.scrollTop = ${y}`);
  await page.waitForTimeout(250);
  return top(page);
};
/** Waits until it is there, and then that it stays there. */
const expectTop = async (page, y) => {
  await page.waitForFunction(`Math.abs((${FIND}?.scrollTop ?? -1) - ${y}) <= 1`, undefined, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  const now = await top(page);
  assert.ok(Math.abs(now - y) <= 1, `at ${now}, expected ${y}`);
};
const ready = (page) => page.waitForSelector("[data-alpha] img");
const openCard = async (page) => {
  await page.evaluate(() => {
    const card = [...document.querySelectorAll("[data-alpha]")].find((e) => {
      const r = e.getBoundingClientRect();
      return r.top > 120 && r.top < innerHeight - 200;
    });
    card.firstElementChild.click();
  });
  await page.waitForURL(/\/\d+(\?.*)?$/);
  await page.waitForTimeout(200);
};
const go = async (page, mobile, name) => {
  if (!mobile) return page.getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
  const tab = page.locator(".mobile-tabbar button", { hasText: name });
  if (await tab.count()) return tab.click();
  await page.locator(".mobile-tabbar button", { hasText: "Más" }).click();
  await page.locator(".more-sheet-row", { hasText: name }).click();
};
const chip = (page, name) => page.getByRole("button", { name: new RegExp(`^${name}(\\s*\\d+)?$`) }).or(page.getByRole("tab", { name: new RegExp(`^${name}(\\s*\\d+)?$`) })).first().click();

const jobs = [];
const check = (name, fn) => {
  for (const mobile of [true, false]) {
    jobs.push(async () => {
      let page;
      try {
        page = await fn(mobile);
        console.log(`ok   ${mobile ? "phone" : "computer"}: ${name}`);
      } catch (e) {
        process.exitCode = 1;
        console.log(`FAIL ${mobile ? "phone" : "computer"}: ${name}\n     ${e.message.split("\n").slice(0, 4).join(" ")}`);
      } finally {
        await page?.close();
      }
    });
  }
};

check("a title, twice, and back", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const at = await scrollTo(page, 5137);
  for (let i = 0; i < 2; i += 1) {
    await openCard(page);
    await page.goBack();
    await expectTop(page, at);
  }
  return page;
});
check("a title after pressing the section's own button", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  await scrollTo(page, 5137);
  await go(page, mobile, "Biblioteca");
  await page.waitForTimeout(300);
  const at = await top(page);
  await openCard(page);
  await page.goBack();
  await expectTop(page, at);
  return page;
});
check("a title closed by its own button", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const at = await scrollTo(page, 140);
  await openCard(page);
  await page.getByRole("button", { name: /^(Volver|Atrás|Todo|Biblioteca)/ }).last().click();
  await expectTop(page, at);
  return page;
});
check("a filtered section seen by files", async (mobile) => {
  const page = await open(mobile, "peliculas?res=1080P");
  await ready(page);
  await page.getByText("Archivos", { exact: true }).first().click();
  await page.waitForTimeout(200);
  const at = await scrollTo(page, 2137);
  await openCard(page);
  await page.goBack();
  await expectTop(page, at);
  assert.match(page.url(), /res=1080P/);
  await openCard(page);
  await page.getByRole("button", { name: /^(Volver|Atrás|Películas|Biblioteca)/ }).last().click();
  await expectTop(page, at);
  assert.match(page.url(), /peliculas\?.*res=1080P/);
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await page.goBack();
  await expectTop(page, at);
  return page;
});
check("Ajustes and other sections", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const at = await scrollTo(page, 5137);
  for (const name of ["Ajustes", "Descargas", "Descubrir"]) {
    await go(page, mobile, name);
    await page.waitForTimeout(300);
    await page.goBack();
    await expectTop(page, at);
  }
  return page;
});
for (const [name, path, y] of [["Peticiones", "peticiones", 1537], ["Seguimiento", "watchlist", 1237], ["Descubrir", "descubrir", 437]]) {
  check(`${name}, slow to load again`, async (mobile) => {
    const page = await open(mobile, path);
    const at = await scrollTo(page, y);
    page.wait.ms = 700;
    await go(page, mobile, "Descargas");
    await page.waitForTimeout(200);
    await page.goBack();
    await expectTop(page, at);
    return page;
  });
}
// Forty titles in a list, and enough lists to scroll.
const LISTS = (() => {
  const list = (id) => ({ ...group, id, name: `Lista ${id}` });
  const items = Array.from({ length: 40 }, (_, i) => ({
    id: 700 + i, media_type: "movie", tmdb_id: 1000 + i * 4, title: `Título ${i * 4}`, year: 2020, poster_path: "/p1.jpg", genres: [], added_by: "ana", voters: ["ana"], votes: 1, voted_by_me: false, can_remove: false,
  }));
  const all = Array.from({ length: 24 }, (_, i) => list(i + 1));
  return { "/api/lists": { lists: all, telegram: true }, ...Object.fromEntries(all.map((l) => [`/api/lists/${l.id}`, { ...l, items }])) };
})();
const pressSeen = (page, selector) =>
  page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => e.getBoundingClientRect().top > 150).click(), selector);
for (const slow of [0, 900]) {
  for (const how of ["gesture", "button"]) {
    check(`lists: a list and back by ${how}, answers in ${slow} ms`, async (mobile) => {
      const page = await open(mobile, "listas", LISTS);
      await page.waitForSelector(".lists-cards button");
      await scrollTo(page, 900);
      page.wait.ms = slow;
      await pressSeen(page, ".lists-cards button");
      await page.waitForSelector(".lists-title");
      await page.waitForTimeout(200);
      if (how === "gesture") await page.goBack();
      else await page.click(".lists-back");
      await page.waitForSelector(".lists-cards button");
      await expectTop(page, 900);
      return page;
    });
    check(`lists: a title of a list and back by ${how}, answers in ${slow} ms`, async (mobile) => {
      const page = await open(mobile, "listas", LISTS);
      await page.click(".lists-cards button");
      await page.waitForSelector(".lists-title");
      await scrollTo(page, 700);
      page.wait.ms = slow;
      await pressSeen(page, ".lists-title");
      await page.waitForFunction(() => !document.querySelector(".lists-title"));
      await page.waitForTimeout(300);
      if (how === "gesture") await page.goBack();
      else await page.getByRole("button", { name: /^(Volver|Atrás|Listas|Biblioteca)/ }).last().click();
      // At once, with what it had: not after asking for it again.
      await page.waitForSelector(".lists-title", { timeout: 700 });
      await expectTop(page, 700);
      return page;
    });
  }
}
check("touching the screen while it loads doesn't lose the place", async (mobile) => {
  const page = await open(mobile, "peticiones");
  await scrollTo(page, 1537);
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await page.reload();
  page.wait.ms = 900;
  await page.goBack();
  await page.waitForSelector("[data-peticiones-pane]");
  await page.evaluate(() => document.querySelector("[data-peticiones-pane]").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
  await expectTop(page, 1537);
  return page;
});
check("scrolling while it loads wins", async (mobile) => {
  const page = await open(mobile, "peticiones");
  await scrollTo(page, 1537);
  page.wait.ms = 900;
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await page.goBack();
  await page.waitForSelector("[data-peticiones-pane]");
  await page.evaluate(() => document.querySelector("[data-peticiones-pane]").dispatchEvent(new WheelEvent("wheel", { bubbles: true })));
  await page.waitForFunction(`(${FIND}?.scrollHeight ?? 0) > 3000`);
  await expectTop(page, 0);
  return page;
});
check("a section by its button and a new view start at the top", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  await scrollTo(page, 5137);
  await page.getByText("Archivos", { exact: true }).first().click();
  await expectTop(page, 0);
  await scrollTo(page, 3137);
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await go(page, mobile, "Biblioteca");
  await expectTop(page, 0);
  return page;
});
check("two visits to a section are two places", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const first = await scrollTo(page, 5137);
  await go(page, mobile, "Biblioteca");
  await expectTop(page, 0);
  const second = await scrollTo(page, 2137);
  await openCard(page);
  await page.goBack();
  await expectTop(page, second);
  await page.goBack();
  await expectTop(page, first);
  return page;
});
check("the menu leads to the section's main page", async (mobile) => {
  const page = await open(mobile, "listas");
  const inside = page.getByText("Todavía no hay títulos");
  const openList = async () => {
    await page.locator(".lists-cards button").first().click();
    await inside.waitFor();
  };
  await openList();
  await go(page, mobile, "Listas");
  await page.locator(".lists-cards button").first().waitFor();
  await openList();
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await go(page, mobile, "Listas");
  await page.locator(".lists-cards button").first().waitFor();
  assert.equal(await inside.count(), 0);
  // Seguimiento: from the page of one title.
  await go(page, mobile, "Seguimiento");
  await page.getByText("Seguido 1", { exact: true }).first().click();
  await page.waitForURL(/watchlist\/\d+/);
  await go(page, mobile, "Seguimiento");
  await page.getByText("Seguido 3", { exact: true }).first().waitFor();
  assert.match(page.url(), /watchlist$/);
  // Biblioteca: from one of its kinds.
  await page.goto(`http://localhost:${port}/series`);
  await ready(page);
  await go(page, mobile, "Descargas");
  await page.waitForTimeout(200);
  await go(page, mobile, "Biblioteca");
  await page.waitForURL(/:\d+\/$/);
  return page;
});
check("the phone reloading the app on a title keeps the place", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const at = await scrollTo(page, 4137);
  await openCard(page);
  await page.reload();
  await page.getByRole("button", { name: "Atrás" }).waitFor();
  await page.goBack();
  await expectTop(page, at);
  return page;
});
check("closing Ajustes undoes the step", async (mobile) => {
  const page = await open(mobile);
  await ready(page);
  const at = await scrollTo(page, 3137);
  await go(page, mobile, "Ajustes");
  await page.waitForURL(/ajustes/);
  await page.getByRole("button", { name: /^(Volver|Atrás|Cerrar)/ }).first().click();
  await expectTop(page, at);
  return page;
});
check("a title opened in Descubrir goes back to Descubrir", async (mobile) => {
  const page = await open(mobile, "descubrir");
  const at = await scrollTo(page, 437);
  await page.evaluate(`${FIND}.scrollTop = 0`);
  await page.getByRole("button", { name: "Ver en la biblioteca" }).first().click();
  await page.waitForURL(/peliculas\/\d+/);
  await page.goBack();
  await page.waitForURL(/descubrir/);
  assert.ok(at > 0);
  await expectTop(page, 0);
  return page;
});
check("the title's own button goes back to Descubrir too, rows and all", async (mobile) => {
  const page = await open(mobile, "descubrir");
  const at = await scrollTo(page, 337);
  const rowAt = () => page.evaluate(() => document.querySelectorAll("section .discover-row-scroller")[0]?.scrollLeft ?? -1);
  await page.evaluate(() => (document.querySelectorAll("section .discover-row-scroller")[0].scrollLeft = 400));
  await page.waitForTimeout(400);
  const row = await rowAt();
  assert.ok(row > 300, `row at ${row}`);
  const steps = await page.evaluate(() => history.length);
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(() => [...document.querySelectorAll("main button")].find((b) => /Ver en la biblioteca/.test(b.getAttribute("aria-label") ?? b.textContent)).click());
    await page.waitForURL(/peliculas\/\d+/);
    await page.getByRole("button", { name: "Atrás" }).click();
    await page.waitForURL(/descubrir/);
    await expectTop(page, at);
    assert.ok(Math.abs((await rowAt()) - row) <= 60, `row at ${await rowAt()}, expected ${row}`);
  }
  assert.equal(await page.evaluate(() => history.length), steps + 1, "no extra steps to undo");
  return page;
});
check("back from a file with no known title stays in the list", async (mobile) => {
  const page = await open(mobile, "documentales", { "/api/media": untitled });
  await ready(page);
  const at = await scrollTo(page, 1237);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll("[data-alpha]")].find((e) => /Suelto/.test(e.textContent) && e.getBoundingClientRect().top > 0);
    card.firstElementChild.click();
  });
  await page.getByRole("button", { name: "Atrás" }).waitFor();
  await page.waitForTimeout(200);
  await page.goBack();
  await expectTop(page, at);
  assert.match(page.url(), /documentales/);
  return page;
});

await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await jobs.shift()(); }));
if (pageErrors.length) {
  process.exitCode = 1;
  console.log(`FAIL page errors\n     ${pageErrors.join("\n     ")}`);
}
await browser.close();
server.close();
