/** Why the library shows nothing. An empty section must not read as a wrong
 *  filter, so "filters" is only for filters the person has really set. */
export type EmptyReason = "library" | "search" | "filters" | "account" | "section";

export function emptyReason(now: {
  libraryEmpty: boolean;
  /** What the section holds before searching or filtering. */
  sectionCount: number;
  searching: boolean;
  filtering: boolean;
  oneAccount: boolean;
}): EmptyReason {
  if (now.libraryEmpty) return "library";
  if (now.sectionCount === 0) return now.oneAccount ? "account" : "section";
  if (now.filtering) return "filters";
  if (now.searching) return "search";
  return now.oneAccount ? "account" : "section";
}
