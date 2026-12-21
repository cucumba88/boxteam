import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { Peticion } from "../peticiones/types";
import type { WatchlistItem } from "../watchlist/types";
import { mediaKey } from "./discoverState";
import type { Recommendation } from "./types";

/** The backend refuses more. */
const MAX_EXTRA = 20;

/** A title they asked for or follow, to fill in when they have downloaded little. */
export interface ExtraSeed {
  title: string;
  poster: string | null;
  why: "asked" | "followed";
}

/** What they asked for (newest first), then what they follow. */
export function extraSeeds(requests: Peticion[], watchlist: WatchlistItem[]): Map<string, ExtraSeed> {
  const seeds = new Map<string, ExtraSeed>();
  const add = (key: string, seed: ExtraSeed) => {
    if (seeds.size < MAX_EXTRA && !seeds.has(key)) seeds.set(key, seed);
  };
  const mine = requests.filter((r) => r.voted_by_me).sort((a, b) => b.created_at - a.created_at);
  for (const r of mine) add(mediaKey(r.media_type, r.tmdb_id), { title: r.title, poster: r.poster_path, why: "asked" });
  for (const w of watchlist) add(mediaKey(w.tmdb_type, w.tmdb_id), { title: w.title, poster: w.poster ?? null, why: "followed" });
  return seeds;
}

/** "Porque descargaste Cuenta atrás". */
export function recommendationTitle(row: Recommendation, extra: Map<string, ExtraSeed>, es: boolean): string {
  const known = extra.get(row.seed.key);
  const title = row.seed.title || known?.title || "";
  if (row.seed.downloaded) return es ? `Porque descargaste ${title}` : `Because you downloaded ${title}`;
  if (known?.why === "asked") return es ? `Porque pediste ${title}` : `Because you asked for ${title}`;
  return es ? `Porque sigues ${title}` : `Because you follow ${title}`;
}

export function genreNames(ids: number[] | undefined, language: AppLanguage, max = 2): string[] {
  return (ids ?? [])
    .filter((id) => id in GENRE_MAP)
    .slice(0, max)
    .map((id) => t(language, GENRE_MAP[id] as never));
}

/** "Acción y crimen que ya están en el FTP". */
export function recommendationHint(row: Recommendation, language: AppLanguage): string {
  const es = language === "es";
  const [first, second] = genreNames(row.genres, language);
  if (!first) return es ? "Títulos parecidos que ya están en el FTP" : "Similar titles already on the FTP";
  // "e" before an i sound: "Acción e historia".
  const and = es ? (/^h?i/i.test(second ?? "") ? " e " : " y ") : " and ";
  const what = second ? first + and + second.toLowerCase() : first;
  return es ? `${what}, ya en el FTP` : `${what}, already on the FTP`;
}
