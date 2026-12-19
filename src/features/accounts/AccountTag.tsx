import { useFtpAccount, useFtpAccounts } from "./accountsStore";
import { accountColor } from "./types";

export function AccountDot({
  color,
  size = 8,
  onDark = false,
}: {
  color: string;
  size?: number;
  /** Lighter shade for the dark pill on a poster. */
  onDark?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: onDark ? `color-mix(in srgb, ${accountColor(color)} 78%, white)` : accountColor(color),
        flexShrink: 0,
      }}
    />
  );
}

/** Colour and name of the account a file is on. Nothing with one account. */
export default function AccountTag({ accountId }: { accountId: number | undefined }) {
  const account = useFtpAccount(accountId);
  if (!account) return null;
  const color = accountColor(account.color);
  return (
    <span
      title={`FTP · ${account.name}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        maxWidth: 180,
        padding: "2px 8px",
        borderRadius: 999,
        border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
        background: `color-mix(in srgb, ${color} 12%, transparent)`,
        color: "var(--color-text)",
        fontSize: 11.5,
        fontWeight: 700,
        lineHeight: 1.4,
      }}
    >
      <AccountDot color={account.color} size={7} />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {account.name}
      </span>
    </span>
  );
}

/** The dots on a poster: one per account that has the title. */
export function AccountDots({ accountIds }: { accountIds: number[] }) {
  const accounts = useFtpAccounts();
  if (accounts.length < 2) return null;
  const shown = accounts.filter((a) => accountIds.includes(a.id));
  if (shown.length === 0) return null;
  const label = shown.map((a) => a.name).join(", ");
  return (
    <span
      role="img"
      aria-label={`FTP: ${label}`}
      title={`FTP · ${label}`}
      data-account-dots
      style={{
        position: "absolute",
        right: "0.45rem",
        bottom: "0.45rem",
        zIndex: 4,
        display: "inline-flex",
        gap: 4,
        padding: 5,
        borderRadius: 999,
        background: "color-mix(in srgb, black 70%, transparent)",
      }}
    >
      {shown.map((a) => (
        <AccountDot key={a.id} color={a.color} size={8} onDark />
      ))}
    </span>
  );
}
