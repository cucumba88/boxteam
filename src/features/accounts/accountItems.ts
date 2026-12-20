import type { MediaItem } from "../../hooks/useIndexing";
import { compareVersionQuality } from "../../utils/versionQuality";
import { MAIN_ACCOUNT } from "./types";

/** Anything that points at one file of one account. Rows saved before there
 *  were accounts carry no id: they are the main one's. */
export interface AccountFile {
  account_id?: number;
  ftp_path: string;
}

export function accountOf(file: { account_id?: number }): number {
  return file.account_id ?? MAIN_ACCOUNT;
}

/** Identity of a file: two accounts can hold the very same path. */
export function fileKey(file: AccountFile): string {
  return `${accountOf(file)}:${file.ftp_path}`;
}

/** What the grouped views take as "the same title". */
export function titleGroupKey(item: MediaItem): string {
  return item.tmdb_id != null
    ? `tmdb:${item.tmdb_id}`
    : `title:${item.title ?? item.filename}`;
}

/** Best quality first; between equals, the default account's file. */
export function compareVersions(
  a: MediaItem,
  b: MediaItem,
  defaultAccount: number,
): number {
  return (
    compareVersionQuality(a, b) ||
    Number(accountOf(b) === defaultAccount) - Number(accountOf(a) === defaultAccount)
  );
}

/** Accounts that hold each title, in the order of `accountIds`. */
export function accountsByTitle(
  items: MediaItem[],
  accountIds: number[],
): Map<string, number[]> {
  const found = new Map<string, Set<number>>();
  for (const item of items) {
    const key = titleGroupKey(item);
    const set = found.get(key);
    if (set) set.add(accountOf(item));
    else found.set(key, new Set([accountOf(item)]));
  }
  // Titles with the same accounts share one array, so cards stay memoised.
  const shared = new Map<string, number[]>();
  const result = new Map<string, number[]>();
  for (const [key, set] of found) {
    const ids = accountIds.filter((id) => set.has(id));
    const signature = ids.join();
    if (!shared.has(signature)) shared.set(signature, ids);
    result.set(key, shared.get(signature) ?? ids);
  }
  return result;
}
