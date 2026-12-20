import { useEffect, useSyncExternalStore } from "react";
import { call, isTauri } from "../../lib/transport";
import { MAIN_ACCOUNT, type FtpAccountSummary } from "./types";

/** Fired when an account is removed, so the library drops its titles. */
export const ACCOUNT_REMOVED_EVENT = "boxteam:ftp-account-removed";

let accounts: FtpAccountSummary[] = [];
/** Accounts uploads can really go to; null until checked. */
let writable: number[] | null = null;
let loading: Promise<FtpAccountSummary[]> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const notify = () => listeners.forEach((listener) => listener());

export function refreshFtpAccounts(): Promise<FtpAccountSummary[]> {
  loading = call<FtpAccountSummary[] | null>("list_ftp_accounts")
    .then((list) => {
      accounts = list ?? [];
      notify();
      return accounts;
    })
    .catch((error: unknown) => {
      // Without the list the library works as with a single account.
      console.error("[accounts] list failed:", error);
      loading = null;
      return accounts;
    });
  return loading;
}

/** Every account, loaded once and shared by all the cards and rows. */
export function useFtpAccounts(): FtpAccountSummary[] {
  useEffect(() => {
    if (!loading) void refreshFtpAccounts();
  }, []);
  return useSyncExternalStore(subscribe, () => accounts);
}

/** The account to show next to a file; undefined when there is only one. */
export function useFtpAccount(id: number | undefined): FtpAccountSummary | undefined {
  const list = useSyncExternalStore(subscribe, () => accounts);
  return list.length > 1 ? list.find((a) => a.id === (id ?? MAIN_ACCOUNT)) : undefined;
}

export function useWritableAccounts(): FtpAccountSummary[] {
  const list = useSyncExternalStore(subscribe, () => accounts);
  const ids = useSyncExternalStore(subscribe, () => writable);
  return list.filter((a) => a.allow_uploads && (ids?.includes(a.id) ?? false));
}

/** Tries a write on each account that takes uploads (desktop only). */
export async function checkWritableAccounts(): Promise<boolean> {
  if (!isTauri()) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  const list = await refreshFtpAccounts();
  const candidates = list.length
    ? list.filter((a) => a.allow_uploads).map((a) => a.id)
    : [MAIN_ACCOUNT];
  const results = await Promise.all(
    candidates.map((accountId) =>
      invoke<boolean>("check_ftp_write_permission", { accountId }).catch(() => false),
    ),
  );
  writable = candidates.filter((_, i) => results[i]);
  notify();
  return writable.length > 0;
}
