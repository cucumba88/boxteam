#!/usr/bin/env node
// Downloads TMDB's official logo for every platform in src/utils/providers.ts
// into src/assets/providers/<id>.png, so the app shows real platform logos
// without hitting the network. Re-run after adding a provider:
//
//   TMDB_API_KEY=xxxx node scripts/fetch-provider-logos.mjs
//
// Logos TMDB doesn't have are skipped (PlatformLogo falls back to its icon).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "src/assets/providers");
const key = process.env.TMDB_API_KEY;
if (!key) {
  console.error("Set TMDB_API_KEY to your TMDB v3 api key.");
  process.exit(1);
}

const src = await readFile(path.join(root, "src/utils/providers.ts"), "utf8");
const ids = [...src.matchAll(/\{\s*id:\s*(\d+),/g)].map((m) => Number(m[1]));

// Region list first (its logo is what Spanish users see), then the global
// list for providers not offered in ES.
const logos = new Map();
for (const region of ["ES", ""]) {
  for (const kind of ["movie", "tv"]) {
    const q = region ? `?watch_region=${region}&` : "?";
    const res = await fetch(`https://api.themoviedb.org/3/watch/providers/${kind}${q}api_key=${key}`);
    if (!res.ok) throw new Error(`TMDB ${kind} ${region}: HTTP ${res.status}`);
    for (const p of (await res.json()).results ?? []) {
      if (p.logo_path && !logos.has(p.provider_id)) logos.set(p.provider_id, p);
    }
  }
}

await mkdir(outDir, { recursive: true });
for (const id of ids) {
  const p = logos.get(id);
  if (!p) {
    console.log(`- ${id}: TMDB has no logo, skipped`);
    continue;
  }
  const res = await fetch(`https://image.tmdb.org/t/p/w92${p.logo_path}`);
  if (!res.ok) throw new Error(`logo ${id}: HTTP ${res.status}`);
  await writeFile(path.join(outDir, `${id}.png`), Buffer.from(await res.arrayBuffer()));
  console.log(`✓ ${id}: ${p.provider_name}`);
}
