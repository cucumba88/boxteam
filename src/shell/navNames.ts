import { TABS } from "../utils/tabs";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";
import type { NavEntry } from "./navGroups";

const GROUPED = { all: "nav.library", library: "nav.library", transfers: "nav.transfers", more: "nav.more" } as const;

/** What a menu entry is called ("all" on its own is «Biblioteca» there). */
export function navName(language: AppLanguage, id: NavEntry["id"]): string {
  if (id in GROUPED) return t(language, GROUPED[id as keyof typeof GROUPED]);
  return t(language, TABS.find((tab) => tab.id === id)!.labelKey as "nav.all");
}
