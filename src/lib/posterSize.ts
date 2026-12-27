import type { PosterSize } from "../utils/userPrefs";

/** Ajustes › Apariencia › Tamaño de los pósters, in pixels and columns. */
export const POSTER_LAYOUT: Record<PosterSize, {
  /** Narrowest poster of a grid on the desktop. */
  min: number;
  /** Posters per row on a phone, whatever its width. */
  phoneColumns: number;
  /** Poster width in the rows of Descubrir: desktop and phone. */
  row: number;
  phoneRow: number;
}> = {
  small: { min: 120, phoneColumns: 4, row: 140, phoneRow: 100 },
  medium: { min: 160, phoneColumns: 3, row: 172, phoneRow: 124 },
  large: { min: 230, phoneColumns: 2, row: 230, phoneRow: 164 },
};
