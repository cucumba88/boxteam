import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { MAIN_ACCOUNT, type FtpAccount } from "./types";

/** Mirrors `accounts::MAX_ACCOUNTS`, less the main one. */
export const MAX_EXTRA_ACCOUNTS = 9;

type Server = Pick<FtpAccount, "host" | "port" | "user" | "root">;

const serverKey = (s: Server) =>
  JSON.stringify([s.host.trim(), s.port, s.user, s.root.trim().replace(/\/+$/, "")]);
const nameKey = (name: string) => name.trim().toLowerCase();

/** Why this account can't join the others in the setup wizard, or "". The
 *  server checks the same when saving; here it shows in the form. */
export function draftConflict(
  language: AppLanguage,
  account: FtpAccount,
  main: Server,
  others: FtpAccount[],
): string {
  const names = ["principal", ...others.map((o) => nameKey(o.name))];
  if (names.includes(nameKey(account.name))) return t(language, "accounts.nameTaken");
  if ([main, ...others].some((o) => serverKey(o) === serverKey(account))) {
    return t(language, "accounts.serverTaken");
  }
  return "";
}

/** Saves the wizard's extra accounts, after the main one. When a previous try
 *  stopped halfway, the ones already saved are updated, not added again. */
export async function saveDraftAccounts(drafts: FtpAccount[]): Promise<void> {
  if (drafts.length === 0) return;
  const stored = await call<FtpAccount[]>("get_ftp_accounts");
  for (const draft of drafts) {
    const saved = stored.find(
      (a) => a.id !== MAIN_ACCOUNT && nameKey(a.name) === nameKey(draft.name),
    );
    await call<number>("save_ftp_account", { account: { ...draft, id: saved?.id ?? 0 } });
  }
}
