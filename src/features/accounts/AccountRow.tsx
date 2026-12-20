import { Pencil, Trash2 } from "lucide-react";
import IconButton from "../../components/ui/IconButton";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { AccountDot } from "./AccountTag";
import type { FtpAccount } from "./types";

export const accountMuted: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

export const accountCard: React.CSSProperties = {
  display: "grid",
  gap: 12,
  padding: "0.8rem 0.9rem",
  borderRadius: "var(--radius)",
  border: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
  background: "color-mix(in srgb, var(--color-surface-2) 70%, transparent)",
};

/** One FTP account in a list: name, server and its edit/remove buttons. */
export default function AccountRow({
  account: a,
  language,
  badge,
  status,
  onEdit,
  onRemove,
  children,
}: {
  account: FtpAccount;
  language: AppLanguage;
  badge?: React.ReactNode;
  status?: React.ReactNode;
  onEdit: () => void;
  onRemove?: () => void;
  /** Below, at full width. */
  children?: React.ReactNode;
}) {
  return (
    <div data-ftp-account={a.id} style={accountCard}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <AccountDot color={a.color} size={12} />
        <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 3 }}>
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text)", overflowWrap: "anywhere" }}>
              {a.name}
            </span>
            {badge}
          </div>
          <div style={{ ...accountMuted, overflowWrap: "anywhere" }}>
            {a.host ? `${a.user}@${a.host}${a.root && a.root !== "/" ? ` · ${a.root}` : ""}` : t(language, "accounts.noServer")}
          </div>
          {status}
        </div>
        <IconButton
          icon={Pencil}
          size="sm"
          variant="ghost"
          label={t(language, "accounts.editNamed", { name: a.name })}
          onClick={onEdit}
        />
        {onRemove && (
          <IconButton
            icon={Trash2}
            size="sm"
            variant="ghost"
            label={t(language, "accounts.removeNamed", { name: a.name })}
            onClick={onRemove}
          />
        )}
      </div>
      {children}
    </div>
  );
}
