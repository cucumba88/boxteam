/**
 * Per-type destinations (Ajustes › Enrutamiento de carpetas). Settings fills
 * the empty ones with their default, a subfolder of the download folder, so
 * after the first save they are stored as full paths and have to be moved
 * along when the download folder changes.
 */
export const DEST_SUBFOLDERS = {
  movie_destination: "Movies",
  tv_destination: "TV Shows",
  documentary_destination: "Documentaries",
} as const;

export type DestField = keyof typeof DEST_SUBFOLDERS;
export const DEST_FIELDS = Object.keys(DEST_SUBFOLDERS) as DestField[];

type DownloadPaths = { download_folder: string } & Record<DestField, string>;

/** `D:\Media\` and `D:/Media` are the same folder. */
const comparable = (path: string) =>
  path.trim().replace(/\\/g, "/").replace(/\/+$/, "");

export function defaultDestination(base: string, field: DestField): string {
  if (!base.trim()) return "";
  return `${base.trim().replace(/[\\/]+$/, "")}/${DEST_SUBFOLDERS[field]}`;
}

const isDefault = (config: DownloadPaths, field: DestField) =>
  !config[field]?.trim() ||
  comparable(config[field]) ===
    comparable(defaultDestination(config.download_folder ?? "", field));

/** Fills the empty destinations with their default under the download folder. */
export function fillDestinations<T extends DownloadPaths>(config: T): T {
  const next = { ...config };
  for (const field of DEST_FIELDS) {
    if (!next[field]) {
      next[field] = defaultDestination(config.download_folder ?? "", field);
    }
  }
  return next;
}

/**
 * Changes the download folder. Destinations still at their default move with
 * it; the ones pointing somewhere else on purpose stay.
 */
export function withDownloadFolder<T extends DownloadPaths>(
  config: T,
  folder: string,
): T {
  const next = { ...config, download_folder: folder };
  for (const field of DEST_FIELDS) {
    if (isDefault(config, field)) {
      next[field] = defaultDestination(folder, field);
    }
  }
  return next;
}

/** Destinations that save outside the download folder. */
export function destinationsElsewhere(config: DownloadPaths): DestField[] {
  const base = comparable(config.download_folder ?? "");
  if (!base) return [];
  return DEST_FIELDS.filter((field) => {
    const dest = comparable(config[field] ?? "");
    return dest !== "" && dest !== base && !dest.startsWith(`${base}/`);
  });
}

/** Puts `fields` back at their default under the download folder. */
export function resetDestinations<T extends DownloadPaths>(
  config: T,
  fields: DestField[],
): T {
  const next = { ...config };
  for (const field of fields) {
    next[field] = defaultDestination(config.download_folder, field);
  }
  return next;
}
