// Round-trip guarantee for the standard upload name.
//
// Builds names for every value the upload form can pick (each dropdown value
// is combined with values of the other fields in rotation) and checks that
// the committed fixture is up to date. The Rust side
// (`parser::tests::upload_name_fixture_round_trips`) parses every name in the
// fixture and checks it reads back the same values, so a format the form can
// write but indexing can't read fails CI.
//
// Regenerate after changing the name format or the form's option lists:
//   npx vitest run -u src/features/uploads/uploadNames.fixture.test.ts

import { describe, expect, it } from "vitest";
import {
  AUDIO_CODECS,
  BIT_DEPTH_OPTIONS,
  CODECS,
  ENCODERS,
  HDR_OPTIONS,
  RESOLUTIONS,
  SOURCE_OPTIONS,
  releaseName,
} from "./quality";

// Relative to this file; vitest's file snapshot writes it with `-u`.
const FIXTURE = "../../../src-tauri/tests/fixtures/upload_names.json";

const TITLES: { title: string; year: string }[] = [
  { title: "Tulsa King", year: "2022" },
  { title: "Dune: Parte dos", year: "2024" },
  { title: "1992", year: "2024" },
  { title: "Blade Runner 2049", year: "2017" },
  { title: "La Casa de Papel", year: "2017" },
  { title: "9-1-1", year: "2018" },
  { title: "Alien - Romulus", year: "2024" },
  { title: "Mínimo contacto", year: "2026" },
  { title: "Spider-Man Cruzando el Multiverso", year: "2023" },
  { title: "El Niño", year: "2026" },
  { title: "Fallout", year: "2024" },
];
const LANGS = [["SPA"], ["SPA", "ENG"], ["ENG", "SPA", "FRE"], ["SPA", "CAT", "ENG"], ["JPN", "SPA"]];
const CHANNELS = ["2.0", "5.1", "7.1", ""];

const nonEmpty = (xs: string[]) => xs.filter(Boolean);
const sources = nonEmpty(SOURCE_OPTIONS);
const resolutions = nonEmpty(RESOLUTIONS);
const codecs = nonEmpty(CODECS);
const encoders = ENCODERS; // "" included: no encoder known
const bitDepths = BIT_DEPTH_OPTIONS.map((b) => b.value);
const hdrs = HDR_OPTIONS.map((h) => h.value);
const audios = nonEmpty(AUDIO_CODECS);

export interface FixtureRow {
  filename: string;
  /** Folder the file sits in (episodes inherit the season folder's id tag). */
  dir: string;
  title: string;
  year: number;
  season: number | null;
  episode: number | null;
  source: string;
  resolution: string;
  codec: string;
  encoder: string | null;
  bit_depth: number | null;
  hdr: string | null;
  audio: string;
  channels: string | null;
  languages: string[];
  tmdb_id: number;
}

function buildRows(): FixtureRow[] {
  const rows: FixtureRow[] = [];
  // Enough rows that every value of every list meets several values of the
  // others (lengths are mostly co-prime, so the rotation keeps mixing).
  const n = 2 * Math.max(sources.length, resolutions.length, codecs.length, hdrs.length, audios.length) * TITLES.length;
  for (let i = 0; i < n; i++) {
    const t = TITLES[i % TITLES.length];
    const episodeMode = i % 2 === 1;
    const source = sources[i % sources.length];
    const resolution = resolutions[i % resolutions.length];
    const codec = codecs[(i * 7) % codecs.length];
    const encoder = encoders[(i * 5) % encoders.length];
    const bitDepth = bitDepths[(i * 3) % bitDepths.length];
    const hdr = hdrs[(i * 13) % hdrs.length];
    const audio = audios[i % audios.length];
    const channels = CHANNELS[(i * 11) % CHANNELS.length];
    const langs = LANGS[i % LANGS.length];
    const subs = i % 3 === 0;
    const tmdbId = 1000 + i;
    const season = 1 + (i % 9);
    const episode = 1 + ((i * 7) % 24);
    const tags = {
      source,
      resolution,
      codec,
      encoder,
      bitDepth,
      hdr,
      languages: langs,
      audioTracks: [{ codec: audio, channels }],
      subs,
    };
    const name = episodeMode
      ? releaseName({
          title: t.title,
          year: t.year,
          episodeTag: `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`,
          tags,
          tmdbId,
        })
      : releaseName({ title: t.title, year: t.year, tags, tmdbId });
    const bits = Number(bitDepth) || 0;
    rows.push({
      filename: `${name}.mkv`,
      dir: episodeMode
        ? `/Series/${t.title.replace(/[:]/g, "")} (${t.year}) S${String(season).padStart(2, "0")} ${source} ${resolution}`
        : "/Peliculas",
      title: t.title.replace(/[:]/g, " ").replace(/\s+-\s+/g, " ").replace(/\s{2,}/g, " ").trim(),
      year: Number(t.year),
      season: episodeMode ? season : null,
      episode: episodeMode ? episode : null,
      // Indexing reads the form's "REMUX" as BDREMUX (same thing).
      source: source === "REMUX" ? "BDREMUX" : source,
      resolution,
      codec,
      encoder: encoder || null,
      bit_depth: bits > 8 ? bits : null,
      hdr: hdr || null,
      audio,
      channels: channels || null,
      languages: langs,
      tmdb_id: tmdbId,
    });
  }
  return rows;
}

describe("upload name fixture", () => {
  it("is up to date with the name builder and the form's options", async () => {
    const json = JSON.stringify(buildRows(), null, 1) + "\n";
    await expect(json).toMatchFileSnapshot(FIXTURE);
  });
});
