import { foldForSearch } from "./textSearch";

export type FolderTypeValue = "movie" | "classic" | "tv" | "classic_tv" | "documentary" | "mixed";

export const DEFAULT_FOLDER_TYPES: Record<string, FolderTypeValue> = {
  "Documentales 4K 2160p - HD 1080p": "documentary",
  "P-Peticiones": "mixed",
  "Peliculas BDRemux 1080p": "movie",
  "Peliculas BDrip 1080p X264": "movie",
  "Peliculas BDrip 1080p X265": "movie",
  "Peliculas UHDRemux 2160p": "movie",
  "Peliculas WEB DL Micro 1080p": "movie",
  "Peliculas WEB DL-UHDRip 2160p": "movie",
  "Peliculas y Series mas antiguas": "mixed",
  "Series 4K 2160p": "tv",
  "Series HD 1080p": "tv",
};

export const DEFAULT_FOLDER_TYPES_STRING = JSON.stringify(DEFAULT_FOLDER_TYPES);

const REMOVED_FOLDER_TYPE_KEYS = new Set([
  "Peliculas",
  "Series",
  "Documentales",
  "Movies",
  "Documentaries",
  "TV Shows",
  "Series HD 1080p X265",
]);

const LEGACY_DEFAULT_FOLDER_TYPES = JSON.stringify({
  Peliculas: "movie",
  Series: "tv",
  Documentales: "documentary",
  Movies: "movie",
  Documentaries: "documentary",
});

function sanitizeFolderTypes(
  value: Record<string, FolderTypeValue>,
): Record<string, FolderTypeValue> {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !REMOVED_FOLDER_TYPE_KEYS.has(key)),
  ) as Record<string, FolderTypeValue>;
}

export function parseFolderTypes(
  raw: string | null | undefined,
): Record<string, FolderTypeValue> {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || trimmed === "{}" || trimmed === LEGACY_DEFAULT_FOLDER_TYPES) {
    return { ...DEFAULT_FOLDER_TYPES };
  }

  try {
    // The saved config is authoritative once it exists — do NOT merge
    // DEFAULT_FOLDER_TYPES on top, or folders the user intentionally left
    // unmapped would be resurrected and re-persisted on the next save.
    // Defaults are only used as the fresh-install fallback above.
    const parsed = JSON.parse(trimmed) as Record<string, FolderTypeValue>;
    return sanitizeFolderTypes(parsed);
  } catch {
    return { ...DEFAULT_FOLDER_TYPES };
  }
}

/** Whether two words are equal or one typo apart: a letter missing, extra,
 *  changed, or two neighbours swapped. */
function oneTypoApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < long.length && short[i] === long[i]) i++;
  if (i === long.length) return true;
  if (short.length + 1 === long.length) return short.slice(i) === long.slice(i + 1);
  if (short.length !== long.length) return false;
  return (
    short.slice(i + 1) === long.slice(i + 1) ||
    (short[i] === long[i + 1] && short[i + 1] === long[i] && short.slice(i + 2) === long.slice(i + 2))
  );
}

/** Words of a folder name. "\uFFFD" is the "á" of servers that list in Latin-1. */
const wordsOf = (dir: string) =>
  foldForSearch(dir).replace(/\uFFFD/g, "a").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const like = (word: string, ...targets: string[]) => targets.some((target) => oneTypoApart(word, target));

/** Type of a folder of classics, from its name. Same rule as
 *  `classic_folder_type` in parser.rs, which types the folder while indexing;
 *  both are tested with folderNames.fixture.json. */
export function classicFolderType(dir: string): "classic" | "classic_tv" | "" {
  const words = wordsOf(dir);
  if (!words.some((w) => /class?ic/.test(w) || like(w, "clasica", "clasico", "clasicas", "clasicos"))) return "";
  if (words.some((w) => /^(docu|musi)/.test(w) || like(w, "documental", "documentales"))) return "";
  const series = words.some((w) => /serie|^tv|^show/.test(w) || like(w, "serie", "series"));
  const films = words.some((w) => /^(peli|movie|film)|^cine$/.test(w) || like(w, "pelicula", "peliculas"));
  return series && !films ? "classic_tv" : "classic";
}

export function inferFolderType(dir: string): FolderTypeValue | "" {
  const classic = classicFolderType(dir);
  if (classic) return classic;

  const normalized = foldForSearch(dir);
  const words = wordsOf(dir);

  const isDocumentary =
    /(documental|documentary|documentaries|docs?)(\b|$)/.test(normalized) ||
    words.some((w) => like(w, "documental", "documentales"));
  const isTv =
    /(series|tv|shows?)(\b|$)/.test(normalized) || words.some((w) => like(w, "series"));
  const isMovie =
    /(peliculas|pelicula|movies?|films?)(\b|$)/.test(normalized) ||
    words.some((w) => like(w, "pelicula", "peliculas"));
  const isMixed =
    /(peticiones|peticion|request|requests|mixto|mixed|varios|older|antiguas|antiguos)/.test(
      normalized,
    ) ||
    (isMovie && isTv);

  if (isMixed) return "mixed";
  if (isDocumentary) return "documentary";
  if (isTv) return "tv";
  if (isMovie) return "movie";
  return "";
}

export function mergeInferredFolderTypes(
  existingRaw: string | null | undefined,
  dirs: string[],
): string {
  const existing = parseFolderTypes(existingRaw);
  const next: Record<string, FolderTypeValue> = { ...existing };

  for (const dir of dirs) {
    if (next[dir]) {
      continue;
    }
    const inferred = inferFolderType(dir);
    if (inferred) {
      next[dir] = inferred;
    }
  }

  return JSON.stringify(next);
}
