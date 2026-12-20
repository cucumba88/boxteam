import { useState } from "react";
import { Plus } from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import Button from "../../components/ui/Button";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import PeticionesLogin from "../peticiones/PeticionesLogin";
import AccountEditor from "./AccountEditor";
import AccountRow, { accountMuted } from "./AccountRow";
import { MAIN_ACCOUNT, type FtpAccount } from "./types";
import { emptyAccount, nextColor, useAccountsAdmin } from "./useAccountsAdmin";

function Flag({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        padding: "1px 8px",
        borderRadius: 999,
        background: "color-mix(in srgb, var(--color-primary) 14%, transparent)",
        color: "var(--color-primary)",
        fontSize: 11,
        fontWeight: 700,
      }}
    >
      {children}
    </span>
  );
}

/** Settings → Connection: the FTP accounts, the main one included. */
export default function AccountsSettings({
  language,
  onMainSaved,
}: {
  language: AppLanguage;
  onMainSaved: () => Promise<void>;
}) {
  const { accounts, error, save, remove } = useAccountsAdmin(onMainSaved);
  const [editing, setEditing] = useState<FtpAccount | null>(null);
  const [removing, setRemoving] = useState<FtpAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState("");

  const addAccount = () =>
    setEditing(emptyAccount(nextColor(accounts?.map((a) => a.color) ?? [])));

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    setRemoveError("");
    try {
      await remove(removing.id);
      setRemoving(null);
    } catch (e: unknown) {
      setRemoveError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const indexedAt = (a: FtpAccount) => {
    if (!a.last_indexed_at) return t(language, "accounts.neverIndexed");
    const date = new Date(a.last_indexed_at);
    if (Number.isNaN(date.getTime())) return "";
    return t(language, "accounts.indexedAt", {
      date: date.toLocaleString(language === "es" ? "es-ES" : "en-US", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
  };

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {error && <div role="alert" style={{ ...accountMuted, color: "var(--color-danger)" }}>{error}</div>}
      {accounts?.map((a) => (
        <AccountRow
          key={a.id}
          account={a}
          language={language}
          badge={a.is_default && accounts.length > 1 && <Flag>{t(language, "accounts.defaultFlag")}</Flag>}
          status={
            <div style={{ ...accountMuted, color: a.last_error ? "var(--color-danger)" : accountMuted.color, overflowWrap: "anywhere" }}>
              {a.last_error ? t(language, "accounts.lastError", { error: a.last_error }) : indexedAt(a)}
            </div>
          }
          onEdit={() => setEditing(a)}
          onRemove={
            a.id === MAIN_ACCOUNT
              ? undefined
              : () => {
                  setRemoveError("");
                  setRemoving(a);
                }
          }
        >
          <PeticionesLogin language={language} accountId={a.id} serverUrl={a.peticiones_url} />
        </AccountRow>
      ))}

      <div>
        <Button variant="secondary" icon={Plus} onClick={addAccount} disabled={!accounts}>
          {t(language, "accounts.add")}
        </Button>
      </div>

      {editing && (
        <AccountEditor
          key={editing.id}
          account={editing}
          language={language}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={removing != null}
        title={t(language, "accounts.removeTitle", { name: removing?.name ?? "" })}
        description={t(language, "accounts.removeText")}
        removes={[t(language, "accounts.removesTitles"), t(language, "accounts.removesTransfers")]}
        keeps={[t(language, "accounts.keepsServer"), t(language, "accounts.keepsDownloads")]}
        confirmLabel={t(language, "accounts.remove")}
        cancelLabel={t(language, "common.cancel")}
        busyLabel={t(language, "accounts.removing")}
        busy={busy}
        error={removeError || null}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
