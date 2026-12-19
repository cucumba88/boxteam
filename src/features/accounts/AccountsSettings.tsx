import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import AccountEditor from "./AccountEditor";
import { AccountDot } from "./AccountTag";
import { ACCOUNT_COLORS, MAIN_ACCOUNT, type AccountColor, type FtpAccount } from "./types";
import { emptyAccount, useAccountsAdmin } from "./useAccountsAdmin";

const muted: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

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

  const addAccount = () => {
    const used = new Set(accounts?.map((a) => a.color));
    const colors = Object.keys(ACCOUNT_COLORS) as AccountColor[];
    setEditing(emptyAccount(colors.find((c) => !used.has(c)) ?? "teal"));
  };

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
      {error && <div role="alert" style={{ ...muted, color: "var(--color-danger)" }}>{error}</div>}
      {accounts?.map((a) => (
        <div
          key={a.id}
          data-ftp-account={a.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "0.8rem 0.9rem",
            borderRadius: "var(--radius)",
            border: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
            background: "color-mix(in srgb, var(--color-surface-2) 70%, transparent)",
          }}
        >
          <AccountDot color={a.color} size={12} />
          <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 3 }}>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text)", overflowWrap: "anywhere" }}>
                {a.name}
              </span>
              {a.is_default && accounts.length > 1 && <Flag>{t(language, "accounts.defaultFlag")}</Flag>}
            </div>
            <div style={{ ...muted, overflowWrap: "anywhere" }}>
              {a.host ? `${a.user}@${a.host}${a.root && a.root !== "/" ? ` · ${a.root}` : ""}` : t(language, "accounts.noServer")}
            </div>
            <div style={{ ...muted, color: a.last_error ? "var(--color-danger)" : muted.color, overflowWrap: "anywhere" }}>
              {a.last_error ? t(language, "accounts.lastError", { error: a.last_error }) : indexedAt(a)}
            </div>
          </div>
          <IconButton
            icon={Pencil}
            size="sm"
            variant="ghost"
            label={t(language, "accounts.editNamed", { name: a.name })}
            onClick={() => setEditing(a)}
          />
          {a.id !== MAIN_ACCOUNT && (
            <IconButton
              icon={Trash2}
              size="sm"
              variant="ghost"
              label={t(language, "accounts.removeNamed", { name: a.name })}
              onClick={() => {
                setRemoveError("");
                setRemoving(a);
              }}
            />
          )}
        </div>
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
