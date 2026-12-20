import { useState } from "react";
import { Plus } from "lucide-react";
import Button from "../../components/ui/Button";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import AccountEditor from "./AccountEditor";
import AccountRow, { accountMuted } from "./AccountRow";
import { checkBoxteamUrl } from "./BoxteamUrlField";
import { draftConflict, MAX_EXTRA_ACCOUNTS } from "./draftAccounts";
import type { FtpAccount } from "./types";
import { connectAccount, emptyAccount, nextColor } from "./useAccountsAdmin";

/** Setup wizard: optional FTP accounts besides the first one. They stay in the
 *  wizard until it ends; each one connects before it joins the list. */
export default function WizardAccounts({
  language,
  main,
  mainReady,
  accounts,
  onChange,
}: {
  language: AppLanguage;
  main: Pick<FtpAccount, "host" | "port" | "user" | "root">;
  /** The first server has been tested: more can be added. */
  mainReady: boolean;
  accounts: FtpAccount[];
  onChange: (accounts: FtpAccount[]) => void;
}) {
  /** Position in `accounts`; one past the end = a new account. */
  const [editing, setEditing] = useState<number | null>(null);

  const save = async (account: FtpAccount) => {
    const others = accounts.filter((_, i) => i !== editing);
    const conflict = draftConflict(language, account, main, others);
    if (conflict) throw conflict;
    await checkBoxteamUrl(account.peticiones_url, editing != null ? accounts[editing]?.peticiones_url : "");
    const connected = await connectAccount(account);
    onChange(
      editing != null && editing < accounts.length
        ? accounts.map((a, i) => (i === editing ? connected : a))
        : [...accounts, connected],
    );
  };

  return (
    <section data-wizard-accounts style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gap: 2 }}>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: "var(--color-text)" }}>
          {t(language, "accounts.moreTitle")}{" "}
          <span style={{ ...accountMuted, fontWeight: 600 }}>({t(language, "accounts.optional")})</span>
        </h3>
        <span style={accountMuted}>
          {t(language, mainReady ? "accounts.moreHint" : "accounts.moreLocked")}
        </span>
      </div>
      {accounts.map((a, i) => (
        <AccountRow
          key={a.name}
          account={a}
          language={language}
          onEdit={() => setEditing(i)}
          onRemove={() => onChange(accounts.filter((_, other) => other !== i))}
        />
      ))}
      <div>
        <Button
          variant="secondary"
          icon={Plus}
          disabled={!mainReady || accounts.length >= MAX_EXTRA_ACCOUNTS}
          onClick={() => setEditing(accounts.length)}
        >
          {t(language, "accounts.addAnother")}
        </Button>
      </div>
      {editing != null && (
        <AccountEditor
          key={editing}
          draft
          account={accounts[editing] ?? emptyAccount(nextColor(["violet", ...accounts.map((a) => a.color)]))}
          language={language}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
