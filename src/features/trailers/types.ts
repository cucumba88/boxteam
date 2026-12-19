import type { AppLanguage } from "../../utils/mediaLanguage";

export type TrailerMediaType = "movie" | "tv";

export interface Trailer {
  /** YouTube video id. */
  key: string;
  name: string;
  language: AppLanguage;
}
