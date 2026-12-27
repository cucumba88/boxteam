import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import { FTP_CONFIG_SAVED_EVENT } from "../../components/FtpPermissionsPanel";
import { ACCOUNT_REMOVED_EVENT, refreshFtpAccounts } from "./accountsStore";
import { checkBoxteamUrl } from "./BoxteamUrlField";
import { withInferredTypes } from "./folderTypes";
import { ACCOUNT_COLORS, MAIN_ACCOUNT, type AccountColor, type FtpAccount } from "./types";

const CONNECTION = ["host", "port", "user", "pass", "root", "tls", "tls_accept_invalid_certs"] as const;

export function emptyAccount(color: FtpAccount["color"]): FtpAccount {
  return {
    id: 0,
    name: "",
    color,
    host: "",
    port: 21,
    user: "",
    pass: "",
    root: "/",
    tls: false,
    tls_accept_invalid_certs: false,
    folder_types: "{}",
    count_peticiones: false,
    notify_telegram: false,
    peticiones_url: "",
    telegram_bot_token: "",
    telegram_chat_id: "",
    allow_uploads: true,
    is_default: false,
    last_indexed_at: null,
    last_error: null,
  };
}

/** The server refused or didn't answer, as opposed to a bad form. */
export class FtpConnectError extends Error {}

/** The folders in the account's root; also proves that the login works. */
export function listRootFolders(a: FtpAccount): Promise<string[]> {
  return call<string[]>("ftp_list_root_dirs_preview", {
    host: a.host.trim(),
    port: a.port,
    user: a.user,
    pass: a.pass,
    root: a.root.trim() || "/",
    tls: a.tls,
    tlsAcceptInvalidCerts: a.tls_accept_invalid_certs,
    // On the web the stored password comes back redacted; the server finds it
    // by account, so changing only the port keeps it. New accounts have none.
    accountId: a.id || null,
  }).catch((e: unknown) => {
    throw new FtpConnectError(e instanceof Error ? e.message : String(e));
  });
}

/** Connects before saving, so a wrong password shows in the form, and fills in
 *  the folders whose name says what they hold. */
export async function connectAccount(a: FtpAccount): Promise<FtpAccount> {
  const dirs = await listRootFolders(a);
  return { ...a, folder_types: withInferredTypes(a.folder_types, dirs) };
}

/** A colour no other account uses, while there is one left. */
export function nextColor(used: string[]): AccountColor {
  const colors = Object.keys(ACCOUNT_COLORS) as AccountColor[];
  return colors.find((c) => !used.includes(c)) ?? "teal";
}

/** Settings → FTP accounts: list, save and remove (admins only on the web).
 *  `onMainSaved`: the main account shares its connection with the app config. */
export function useAccountsAdmin(onMainSaved: () => Promise<void>) {
  const [accounts, setAccounts] = useState<FtpAccount[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setAccounts(await call<FtpAccount[]>("get_ftp_accounts"));
      setError("");
    } catch (e: unknown) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(FTP_CONFIG_SAVED_EVENT, load);
    return () => window.removeEventListener(FTP_CONFIG_SAVED_EVENT, load);
  }, [load]);

  const save = async (account: FtpAccount) => {
    const previous = accounts?.find((a) => a.id === account.id);
    let next = account;
    await checkBoxteamUrl(account.peticiones_url, previous?.peticiones_url);
    const reconnect =
      !previous || CONNECTION.some((key) => previous[key] !== account[key]);
    if (reconnect) next = await connectAccount(account);
    await call<number>("save_ftp_account", { account: next });
    if (account.id === MAIN_ACCOUNT) await onMainSaved();
    // Reloads this list and the shared one, and tries uploads again.
    window.dispatchEvent(new Event(FTP_CONFIG_SAVED_EVENT));
    await refreshFtpAccounts();
    if (reconnect || previous?.folder_types !== next.folder_types) {
      call("start_indexing").catch(console.error);
    }
  };

  const remove = async (id: number) => {
    await call<number>("delete_ftp_account", { id });
    window.dispatchEvent(new CustomEvent<number>(ACCOUNT_REMOVED_EVENT, { detail: id }));
    window.dispatchEvent(new Event(FTP_CONFIG_SAVED_EVENT));
    await refreshFtpAccounts();
  };

  return { accounts, error, save, remove };
}
