#!/usr/bin/env node
// End-to-end check of the upload queue in web mode against a mocked API
// (same harness as redownload.mjs). The mock keeps a queue with the same
// rules as the desktop app (src-tauri/src/uploads.rs) in queue mode: one
// upload at a time, first waiting item starts next, a show's episodes move
// as one block, pause / resume / hold and start the queue / reorder /
// cancel / remove. It also checks that with queue mode off (the default)
// Subidas stays as it was: no queue on desktop and no Subidas on the web.
//
// Usage:
//   npm run build
//   node scripts/e2e/upload-queue.mjs [--dist dist] [--port 4431] [--width 1440] [--shots <dir>]
//
// Playwright is not a project dependency: it is resolved from NODE_PATH or a
// local install. BOXTEAM_E2E_BROWSER=<path> runs it with another Chromium
// (e.g. Brave) when Playwright's own isn't installed. Exits non-zero if any
// check failed.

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

// ── Mocked queue (made-up titles) ───────────────────────────────────────
const GB = 1024 ** 3;
const now = Date.now();
const mk = (id, title, status, extra = {}) => ({
  id,
  local_path: `/Users/e2e/Subidas/${title}.mkv`,
  ftp_dest_path: "/media/Peliculas",
  filename: `${title} (2025) (WEB-DL.1080P.HEVC.SPA).mkv`,
  media_title: title,
  status,
  bytes_total: 8 * GB,
  bytes_done: 0,
  added_at_ms: now - 600_000 + id,
  resolution: "1080p",
  ...extra,
});
const ep = (id, n, extra = {}) =>
  mk(id, "La Serie", "queued", {
    filename: `La Serie S01E0${n} (WEB-DL.1080P.HEVC.SPA).mkv`,
    ftp_dest_path: "/media/Series/La Serie/Temporada 1",
    series_key: "tmdb:77",
    season: 1,
    episode: n,
    ...extra,
  });
const queue = {
  paused: false,
  queue_mode: true,
  items: [
    mk(1, "Película Uno", "done", { bytes_done: 8 * GB, started_at_ms: now - 900_000, completed_at_ms: now - 700_000 }),
    mk(2, "Película Dos", "uploading", { bytes_done: 3 * GB, started_at_ms: now - 60_000 }),
    mk(3, "Película Tres", "queued"),
    mk(4, "Película Cuatro", "queued"),
    mk(5, "Película Cinco", "paused", { bytes_done: 2 * GB }),
    mk(6, "Película Seis", "error", { bytes_done: GB, error: "Conexión perdida (3/3 intentos)" }),
  ],
};
const finished = (s) => s === "done" || s === "error" || s === "cancelled";
const find = (id) => queue.items.find((i) => i.id === id);
const claim = () => {
  if (queue.paused) return;
  if (queue.items.some((i) => i.status === "uploading")) return;
  const next = queue.items.find((i) => i.status === "queued");
  if (next) {
    next.status = "uploading";
    next.started_at_ms = Date.now();
  }
};
const reorder = (ids) => {
  const slots = queue.items.map((it, n) => [it, n]).filter(([it]) => !finished(it.status)).map(([, n]) => n);
  const current = slots.map((n) => queue.items[n].id).sort();
  if ([...ids].sort().join() !== current.join() || new Set(ids).size !== ids.length) return false;
  const moved = ids.map(find);
  slots.forEach((slot, k) => (queue.items[slot] = moved[k]));
  return true;
};

const STATIC = {
  "/api/server-info": { bootstrap_required: false, has_config: true },
  "/api/notices": { unread: 0, notices: [], off: [] },
  "/api/plex": { connected: false, ended: false, username: null, mode: "ask", account_id: null, quality: "hd" },
  "/api/settings/has-config": true,
  "/api/settings": { ftp_host: "ftp.example.invalid", ftp_root: "/media", tmdb_api_key: "x", default_language: "es" },
  "/api/indexing/status": { running: false },
};

const executablePath = process.env.BOXTEAM_E2E_BROWSER || undefined;
const browser = await chromium.launch(executablePath ? { executablePath } : {});

/** A page logged in as `role`. Records every queue request. */
async function openPage(role) {
  const page = await browser.newPage({
    viewport: { width, height: mobile ? 844 : 900 },
    deviceScaleFactor: 2,
    isMobile: mobile,
    hasTouch: mobile,
  });
  const calls = [];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, () => {});
  await page.route(/\/api\//, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, body: JSON.stringify(body), contentType: "application/json" });
    if (path === "/api/auth/me") return json({ id: 1, email: "e2e@example.invalid", role, disabled: false });
    if (path === "/api/media") return json([]);
    if (path.startsWith("/api/uploads")) {
      if (role !== "admin") return json({ error: "Admin required" }, 403);
      const method = req.method();
      if (method !== "GET") calls.push({ method, path: path + url.search, body: req.postDataJSON?.() ?? null });
      if (path === "/api/uploads") {
        for (const it of queue.items) if (it.status === "uploading") it.bytes_done = Math.min(it.bytes_total - GB, it.bytes_done + 50_000_000);
        return json(queue);
      }
      let m;
      if ((m = path.match(/^\/api\/uploads\/(\d+)\/pause$/))) {
        const it = find(Number(m[1]));
        if (it.status === "queued" || it.status === "uploading") it.status = "paused";
        claim();
        return json({ ok: true });
      }
      if ((m = path.match(/^\/api\/uploads\/(\d+)\/resume$/))) {
        const it = find(Number(m[1]));
        if (it.status === "paused") it.status = "queued";
        claim();
        return json({ ok: true });
      }
      if ((m = path.match(/^\/api\/uploads\/(\d+)\/cancel$/))) {
        const it = find(Number(m[1]));
        if (!finished(it.status)) Object.assign(it, { status: "cancelled", bytes_done: 0, completed_at_ms: Date.now() });
        claim();
        return json({ ok: true });
      }
      if ((m = path.match(/^\/api\/uploads\/(\d+)\/retry$/))) {
        const it = find(Number(m[1]));
        queue.items = queue.items.filter((i) => i !== it);
        queue.items.push(Object.assign(it, { status: "queued", error: undefined }));
        claim();
        return json(1);
      }
      if ((m = path.match(/^\/api\/uploads\/(\d+)$/)) && method === "DELETE") {
        queue.items = queue.items.filter((i) => i.id !== Number(m[1]));
        return json({ ok: true });
      }
      if (path === "/api/uploads/order") {
        return reorder(req.postDataJSON().ids) ? json({ ok: true }) : json({ error: "La cola ha cambiado; vuelve a intentarlo" }, 400);
      }
      if (path === "/api/uploads/queue-mode") {
        const on = req.postDataJSON().enabled;
        if (on && !queue.queue_mode) queue.paused = true;
        if (!on) {
          queue.paused = false;
          for (const it of queue.items) if (it.status === "paused") it.status = "queued";
          claim();
        }
        queue.queue_mode = on;
        return json({ ok: true });
      }
      if (path === "/api/uploads/pause-all") {
        queue.paused = true;
        for (const it of queue.items) if (it.status === "uploading") it.status = "queued";
        return json({ ok: true });
      }
      if (path === "/api/uploads/resume-all") {
        queue.paused = false;
        for (const it of queue.items) if (it.status === "paused") it.status = "queued";
        claim();
        return json({ ok: true });
      }
      return json({ ok: true });
    }
    return json(STATIC[path] ?? []);
  });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => (localStorage.setItem("boxteam_web_token", "e2e"), localStorage.setItem("boxteam.welcome.v1", "1")));
  return { page, calls, errors };
}

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
    await page?.keyboard.press("Escape").catch(() => {});
  }
};
const suffix = mobile ? "-mobile" : "";

const { page, calls, errors } = await openPage("admin");
const shot = async (name, opts = {}) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}${suffix}.png`), ...opts });
};
/** Titles of the queue rows, top to bottom. */
const queueTitles = () =>
  page.locator('[data-testid="queue-row"] article').evaluateAll((els) =>
    els.map((el) => el.querySelector("div[title]")?.getAttribute("title") ?? ""),
  );
const card = (title) => page.locator("article", { has: page.getByText(title, { exact: true }) }).first();
const lastCall = () => calls.at(-1);
const waitForCalls = async (n) => {
  for (let i = 0; i < 50 && calls.length < n; i++) await page.waitForTimeout(50);
  assert.ok(calls.length >= n, `expected ${n} calls, got ${calls.length}`);
};

try {
  await page.goto(`http://localhost:${port}/subidas`);
  await page.getByText("Película Dos", { exact: true }).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(400);
  await shot("01-queue", { fullPage: true });

  await check("admins see the queue in order, with places in line", async () => {
    assert.deepEqual(await queueTitles(), ["Película Dos", "Película Tres", "Película Cuatro", "Película Cinco"]);
    assert.match(await card("Película Tres").innerText(), /la siguiente/);
    assert.match(await card("Película Cuatro").innerText(), /nº 2/);
    assert.match(await card("Película Cinco").innerText(), /Pausada en 2[.,]00 GB/);
  });

  await check("the web GUI doesn't offer to add uploads (they need local files)", async () => {
    assert.equal(await page.getByRole("button", { name: "Subir archivos" }).count(), 0);
  });

  await check("move to the front sends the new order and the list follows", async () => {
    const before = calls.length;
    await page.getByRole("button", { name: "Poner «Película Cuatro» la primera" }).click();
    await waitForCalls(before + 1);
    assert.deepEqual(lastCall(), { method: "PUT", path: "/api/uploads/order", body: { ids: [4, 2, 3, 5] } });
    await page.waitForTimeout(300);
    assert.deepEqual(await queueTitles(), ["Película Cuatro", "Película Dos", "Película Tres", "Película Cinco"]);
  });

  await check("move down one place", async () => {
    await page.getByRole("button", { name: "Bajar «Película Cuatro» un puesto" }).click();
    await waitForCalls(2);
    assert.deepEqual(lastCall().body, { ids: [2, 4, 3, 5] });
    await page.waitForTimeout(300);
    assert.deepEqual(await queueTitles(), ["Película Dos", "Película Cuatro", "Película Tres", "Película Cinco"]);
    assert.equal(await page.getByRole("button", { name: "Subir «Película Dos» un puesto" }).isDisabled(), true);
  });

  if (!mobile) {
    await check("drag and drop reorders on desktop", async () => {
      const n = calls.length;
      const rows = page.locator('[data-testid="queue-row"]');
      await rows.nth(2).locator("[draggable=true]").dragTo(rows.nth(1));
      await waitForCalls(n + 1);
      assert.deepEqual(lastCall().body, { ids: [2, 3, 4, 5] });
    });
  } else {
    await check("phones get buttons, not drag handles", async () => {
      assert.equal(await page.locator('[data-testid="queue-row"] [draggable=true]').count(), 0);
      await reorderBack();
    });
  }

  async function reorderBack() {
    const n = calls.length;
    await page.getByRole("button", { name: "Subir «Película Tres» un puesto" }).click();
    await waitForCalls(n + 1);
  }

  await check("pause and resume one waiting upload", async () => {
    await page.waitForTimeout(300);
    const n = calls.length;
    await card("Película Tres").getByRole("button", { name: "Pausar" }).click();
    await waitForCalls(n + 1);
    assert.equal(lastCall().path, "/api/uploads/3/pause");
    await card("Película Tres").getByText("Pausada · no empezará hasta que la reanudes").waitFor();
    await shot("02-paused-one", { fullPage: true });
    await card("Película Tres").getByRole("button", { name: "Reanudar" }).click();
    await waitForCalls(n + 2);
    assert.equal(lastCall().path, "/api/uploads/3/resume");
    await card("Película Tres").getByText(/^En cola ·/).waitFor();
  });

  await check("pause the queue holds it and «Iniciar cola» starts it again", async () => {
    const n = calls.length;
    await page.getByRole("button", { name: "Pausar cola" }).click();
    await waitForCalls(n + 1);
    assert.equal(lastCall().path, "/api/uploads/pause-all");
    await page.getByText("Cola en espera").first().waitFor();
    await page.getByText(/La cola está en espera/).waitFor();
    await page.waitForTimeout(1500);
    assert.match(await card("Película Dos").innerText(), /esperando a «Iniciar cola»/);
    await shot("03-paused-all", { fullPage: true });
    await page.getByRole("button", { name: "Iniciar cola" }).click();
    await waitForCalls(n + 2);
    assert.equal(lastCall().path, "/api/uploads/resume-all");
    await page.getByRole("button", { name: "Pausar cola" }).waitFor();
    await card("Película Dos").getByText("Subiendo").first().waitFor({ timeout: 4000 });
  });

  await check("cancel asks first; going back sends nothing", async () => {
    const n = calls.length;
    await card("Película Cuatro").getByRole("button", { name: "Cancelar" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText("Cancelar la subida").waitFor();
    await shot("04-confirm-cancel");
    await dialog.getByRole("button", { name: "Volver" }).click();
    await page.waitForTimeout(300);
    assert.equal(calls.length, n, "nothing sent");
    await card("Película Cuatro").getByRole("button", { name: "Cancelar" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar subida" }).click();
    await waitForCalls(n + 1);
    assert.equal(lastCall().path, "/api/uploads/4/cancel");
  });

  await check("cancelling a paused upload warns that the partial file is deleted", async () => {
    await page.getByRole("button", { name: "Pausar cola" }).waitFor();
    await card("Película Cinco").getByRole("button", { name: "Cancelar" }).click();
    const text = await page.getByRole("alertdialog").innerText();
    assert.match(text, /se borra del servidor la parte ya subida \(2[.,]00 GB\)/);
    assert.match(text, /mejor páusala/);
    await page.getByRole("alertdialog").getByRole("button", { name: "Volver" }).click();
  });

  await check("removing from the list asks first and keeps the server file", async () => {
    const n = calls.length;
    await card("Película Uno").getByRole("button", { name: "Quitar de la lista" }).click();
    const dialog = page.getByRole("alertdialog");
    assert.match(await dialog.innerText(), /En el servidor FTP no se borra nada/);
    assert.equal(calls.length, n);
    await dialog.getByRole("button", { name: "Quitar" }).click();
    await waitForCalls(n + 1);
    assert.deepEqual(lastCall(), { method: "DELETE", path: "/api/uploads/1?delete_remote=false", body: null });
  });

  await check("discarding a failed upload warns about the partial file", async () => {
    await card("Película Seis").getByRole("button", { name: "Descartar (borra el archivo a medias)" }).click();
    assert.match(await page.getByRole("alertdialog").innerText(), /Se borra del servidor el archivo a medias/);
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
  });

  await check("a show's episodes move as one block", async () => {
    queue.items.push(ep(10, 1), ep(11, 2));
    await page.getByText("La Serie · 2 episodios, por orden de capítulo").waitFor({ timeout: 4000 });
    const n = calls.length;
    await page.getByRole("button", { name: "Poner «La Serie» la primera" }).click();
    await waitForCalls(n + 1);
    const ids = lastCall().body.ids;
    assert.deepEqual(ids.slice(0, 2), [10, 11], "both episodes go first, in episode order");
    await page.waitForTimeout(400);
    const titles = await queueTitles();
    assert.deepEqual(titles.slice(0, 2), ["La Serie", "La Serie"]);
    assert.equal(await page.getByRole("button", { name: /Poner «La Serie» la primera/ }).isDisabled(), true);
    await shot("08-series-block", { fullPage: true });
  });

  await check("a stale order is refused without breaking the page", async () => {
    queue.items.push(mk(9, "Película Nueve", "queued"));
    // The page hasn't seen item 9 yet: its order misses it, the server says no.
    const n = calls.length;
    await page.getByRole("button", { name: "Poner «Película Tres» la primera" }).click();
    await waitForCalls(n + 1);
    await page.getByText("No se pudo cambiar la cola de subidas").waitFor();
    await page.getByText("La cola ha cambiado; vuelve a intentarlo").first().waitFor();
    await shot("06-stale-order");
    await page.getByText("Película Nueve", { exact: true }).waitFor({ timeout: 4000 });
    // Episodes share their show's title; every other row must appear once.
    const titles = (await queueTitles()).filter((t) => t !== "La Serie");
    assert.equal(titles.length, new Set(titles).size, "no duplicates after resync");
    assert.ok(titles.includes("Película Nueve"));
  });

  await shot("05-final", { fullPage: true });
  await check("no page errors (admin)", async () => assert.deepEqual(errors, [], errors.join(" | ")));
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message.split("\n")[0]}`);
}

// ── Queue mode off on the web: no Subidas, as before ───────────────────
try {
  queue.queue_mode = false;
  const { page: offPage, errors: offErrors } = await openPage("admin");
  await offPage.goto(`http://localhost:${port}/subidas`);
  await offPage.waitForURL((u) => !u.pathname.startsWith("/subidas"), { timeout: 15_000 });
  await check("queue mode off: web admins have no Subidas, like before", async () => {
    await offPage.waitForTimeout(800);
    assert.equal(await offPage.getByRole("button", { name: /^(Subidas|Transferencias)/ }).count(), 0);
    assert.equal(await offPage.getByRole("link", { name: /^(Subidas|Transferencias)/ }).count(), 0);
  });
  await check("no page errors (web, queue mode off)", async () => assert.deepEqual(offErrors, [], offErrors.join(" | ")));
  await offPage.close();
} catch (e) {
  failed = true;
  console.log(`FAIL web queue mode off ${e.message.split("\n")[0]}`);
} finally {
  queue.queue_mode = true;
}

// ── Desktop app (Tauri IPC mocked onto the same fake queue) ─────────────
// Same page as the app's window: the queue commands go through invoke()
// with the desktop argument names, and the "Subir archivos" button is there.
if (!mobile) {
  try {
    queue.paused = false;
    const { page: desk, errors: deskErrors } = await openPage("admin");
    await desk.addInitScript(() => {
      const calls = [];
      window.__tauriCalls = calls;
      const routes = {
        get_uploads: () => ["GET", "/api/uploads"],
        pause_upload: (a) => ["POST", `/api/uploads/${a.id}/pause`],
        resume_upload: (a) => ["POST", `/api/uploads/${a.id}/resume`],
        cancel_upload: (a) => ["POST", `/api/uploads/${a.id}/cancel`],
        delete_upload: (a) => ["DELETE", `/api/uploads/${a.id}?delete_remote=${a.deleteRemote}`],
        pause_all_uploads: () => ["POST", "/api/uploads/pause-all"],
        resume_all_uploads: () => ["POST", "/api/uploads/resume-all"],
        reorder_uploads: (a) => ["PUT", "/api/uploads/order", { ids: a.ids }],
        set_upload_queue_mode: (a) => ["PUT", "/api/uploads/queue-mode", { enabled: a.enabled }],
        get_config: () => ["GET", "/api/settings"],
        get_indexing_status: () => ["GET", "/api/indexing/status"],
      };
      const answers = { list_peticiones_accounts: [], get_plex_account: { connected: false }, list_plex_titles: [], get_notices: { unread: 0, notices: [], off: [] }, has_config: true, check_ftp_write_permission: true, get_all_media: [], get_downloads: [], get_watchlist: [], get_quality_profiles: [], is_portable_mode: false, get_db_path: "/tmp/e2e/library.db", "plugin:app|version": "0.0.0-e2e" };
      let cb = 0;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
        transformCallback: (fn) => {
          const id = ++cb;
          window[`_${id}`] = fn;
          return id;
        },
        convertFileSrc: (p) => p,
        invoke: async (cmd, args = {}) => {
          calls.push([cmd, args]);
          if (routes[cmd]) {
            const [method, url, body] = routes[cmd](args);
            const r = await fetch(url, { method, body: body ? JSON.stringify(body) : undefined });
            const data = await r.json();
            if (!r.ok) throw data.error;
            return data;
          }
          if (cmd.startsWith("plugin:event|")) return cb++;
          return cmd in answers ? answers[cmd] : null;
        },
      };
    });
    await desk.goto(`http://localhost:${port}/`);
    // The desktop app keeps its own section state: open Subidas from the sidebar.
    await desk.getByRole("button", { name: /^Transferencias/ }).first().click({ timeout: 15_000 });
    await desk.locator(".section-tab", { hasText: "Subidas" }).click();
    await desk.getByText("Película Tres", { exact: true }).first().waitFor({ timeout: 15_000 });
    await desk.waitForTimeout(600);
    if (shots) await desk.screenshot({ path: join(shots, "07-desktop-app.png"), fullPage: true });
    const tauriCalls = () => desk.evaluate(() => window.__tauriCalls.filter(([c]) => !c.startsWith("plugin:") && c !== "get_uploads"));
    await check("desktop: offers «Subir archivos» and reorders through invoke", async () => {
      await desk.getByRole("button", { name: "Subir archivos" }).first().waitFor();
      await desk.getByRole("button", { name: "Poner «Película Tres» la primera" }).click();
      await desk.waitForTimeout(300);
      const last = (await tauriCalls()).filter(([c]) => c === "reorder_uploads").at(-1);
      assert.ok(last, "reorder_uploads invoked");
      assert.equal(last[1].ids[0], 3);
    });
    await check("desktop: pause goes through invoke with the id", async () => {
      const c = desk.locator("article", { has: desk.getByText("Película Tres", { exact: true }) }).first();
      await c.getByRole("button", { name: "Pausar" }).click();
      await desk.waitForTimeout(300);
      const last = (await tauriCalls()).filter(([c]) => c === "pause_upload").at(-1);
      assert.deepEqual(last, ["pause_upload", { id: 3 }]);
    });
    await check("desktop, queue mode off: Subidas looks and works as before", async () => {
      queue.queue_mode = false;
      queue.paused = false;
      for (const it of queue.items) if (it.status === "paused") it.status = "queued";
      await desk.waitForTimeout(1500);
      await desk.getByRole("heading", { name: /^En curso/ }).waitFor();
      assert.equal(await desk.locator('[data-testid="queue-row"]').count(), 0, "no queue rows");
      assert.equal(await desk.getByRole("button", { name: /^Pausar/ }).count(), 0, "no pause buttons");
      assert.equal(await desk.getByRole("button", { name: "Iniciar cola" }).count(), 0);
      assert.equal(await desk.getByRole("heading", { name: /^Cola/ }).count(), 0);
      if (shots) await desk.screenshot({ path: join(shots, "09-desktop-queue-mode-off.png"), fullPage: true });
    });
    await check("desktop: the Settings switch turns queue mode on and holds the queue", async () => {
      await desk.getByRole("button", { name: "Ajustes" }).first().click();
      await desk.waitForTimeout(800);
      await desk.getByText("Subidas", { exact: true }).last().click();
      const sw = desk.getByRole("switch", { name: "Modo cola" });
      assert.equal(await sw.getAttribute("aria-checked"), "false", "off by default");
      if (shots) await desk.screenshot({ path: join(shots, "10-settings-queue-mode.png") });
      await sw.click();
      await desk.waitForTimeout(300);
      const last = (await tauriCalls()).filter(([c]) => c === "set_upload_queue_mode").at(-1);
      assert.deepEqual(last, ["set_upload_queue_mode", { enabled: true }]);
      assert.equal(queue.queue_mode, true);
      assert.equal(queue.paused, true, "turning it on holds the queue");
    });
    await check("desktop: in queue mode new uploads wait for «Iniciar cola»", async () => {
      await desk.getByRole("button", { name: "Cerrar" }).first().click().catch(() => desk.keyboard.press("Escape"));
      await desk.getByRole("button", { name: /^Transferencias/ }).first().click();
      await desk.locator(".section-tab", { hasText: "Subidas" }).click();
      await desk.getByRole("button", { name: "Iniciar cola" }).waitFor();
      await desk.getByText(/La cola está en espera/).waitFor();
      if (shots) await desk.screenshot({ path: join(shots, "11-desktop-queue-held.png"), fullPage: true });
    });
    await check("no page errors (desktop)", async () => assert.deepEqual(deskErrors, [], deskErrors.join(" | ")));
  } catch (e) {
    failed = true;
    console.log(`FAIL desktop ${e.message.split("\n")[0]}`);
  }
}

// ── A non-admin web user never sees or polls the queue ──────────────────
try {
  const { page: userPage, errors: userErrors } = await openPage("user");
  const uploadRequests = [];
  userPage.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/uploads")) uploadRequests.push(r.url());
  });
  await userPage.goto(`http://localhost:${port}/subidas`);
  await userPage.waitForTimeout(2500);
  await check("non-admins: no Subidas tab, no queue requests, sent back to the library", async () => {
    assert.equal(await userPage.getByRole("button", { name: /^(Subidas|Transferencias)/ }).count(), 0);
    assert.equal(await userPage.getByRole("link", { name: /^(Subidas|Transferencias)/ }).count(), 0);
    assert.deepEqual(uploadRequests, []);
    assert.notEqual(new URL(userPage.url()).pathname, "/subidas");
  });
  await check("no page errors (user)", async () => assert.deepEqual(userErrors, []));
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message.split("\n")[0]}`);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
