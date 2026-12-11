import { withTmdbIdTag } from "./quality";

/**
 * The standard season folder name, with the show's TMDB id tag:
 * "Percy Jackson y los dioses del Olimpo (2023) S03 WEB-DL 1080p {tmdb-103540}".
 * Episodes inside inherit the tag when they are indexed (parser.rs), and
 * carry it in their own names too.
 */
export function buildSeasonFolderName(
  showName: string,
  year: string | undefined,
  season: number,
  source: string,
  resolution: string,
  tmdbId?: number | null,
): string {
  let name = showName.trim() || "Serie";
  if (year) name += ` (${year})`;
  name += ` S${String(season).padStart(2, "0")}`;
  if (source.trim()) name += ` ${source.trim()}`;
  if (resolution.trim()) name += ` ${resolution.trim()}`;
  return withTmdbIdTag(name, tmdbId);
}

/** A season folder already on the server, inside `parent`. */
export interface ExistingSeasonFolder {
  parent: string;
  name: string;
}

/** Rename to do on the server before the upload: `parent/from` → `parent/to`. */
export interface SeasonFolderRename {
  parent: string;
  from: string;
  to: string;
}

/**
 * Where a season goes, given the category folder, the standard folder name
 * and the folder the season may already have there.
 * - No existing folder (or it already has the standard name): the standard one.
 * - Existing folder, renaming on: the standard one, after renaming the old.
 * - Existing folder, renaming off: the old folder as it is.
 */
export function planSeasonFolder(opts: {
  tvBase: string;
  standardName: string;
  existing: ExistingSeasonFolder | null;
  renameExisting: boolean;
}): { dest: string; rename: SeasonFolderRename | null } {
  const join = (base: string, name: string) => {
    const b = base.replace(/\/+$/, "");
    return b ? `${b}/${name}` : name;
  };
  const { existing } = opts;
  if (!existing || existing.name === opts.standardName) {
    return { dest: join(opts.tvBase, opts.standardName), rename: null };
  }
  if (!opts.renameExisting) {
    return { dest: join(existing.parent, existing.name), rename: null };
  }
  return {
    dest: join(existing.parent, opts.standardName),
    rename: {
      parent: existing.parent.replace(/\/+$/, ""),
      from: existing.name,
      to: opts.standardName,
    },
  };
}
