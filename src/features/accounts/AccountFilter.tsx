import { AccountDot } from "./AccountTag";
import { accountColor, type FtpAccountSummary } from "./types";

/** One chip per account: the «Cuenta» filter above the posters and the
 *  destination in the upload form. Hidden while there is one account. */
export default function AccountFilter({
  accounts,
  selected,
  onSelect,
  label,
  allLabel,
  mobile = false,
}: {
  accounts: FtpAccountSummary[];
  selected: number | null;
  onSelect: (id: number | null) => void;
  label: string;
  /** Text of the "every account" chip; without it one is always chosen. */
  allLabel?: string;
  mobile?: boolean;
}) {
  if (accounts.length < 2) return null;
  const options = [
    ...(allLabel ? [{ id: null, name: allLabel, color: null }] : []),
    ...accounts,
  ];
  return (
    <div
      role="group"
      aria-label={label}
      className="account-filter"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        minWidth: 0,
        // On a phone the chips scroll sideways instead of taking several rows.
        flexWrap: mobile ? "nowrap" : "wrap",
        overflowX: mobile ? "auto" : undefined,
        scrollbarWidth: "none",
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--color-text-muted)", marginRight: 2, flexShrink: 0 }}>
        {label}
      </span>
      {options.map((option) => {
        const active = option.id === selected;
        const accent = option.color ? accountColor(option.color) : "var(--color-primary)";
        return (
          <button
            key={option.id ?? "all"}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(option.id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              height: mobile ? 36 : 30,
              maxWidth: 200,
              flexShrink: 0,
              padding: "0 12px",
              borderRadius: 999,
              border: `1px solid ${
                active
                  ? `color-mix(in srgb, ${accent} 60%, transparent)`
                  : "color-mix(in srgb, var(--color-border) 80%, transparent)"
              }`,
              background: active
                ? `color-mix(in srgb, ${accent} 16%, transparent)`
                : "transparent",
              color: active ? "var(--color-text)" : "var(--color-text-muted)",
              fontSize: 12.5,
              fontWeight: 600,
              cursor: "pointer",
              transition: "background 0.15s ease, border-color 0.15s ease, color 0.15s ease",
            }}
          >
            {option.color && <AccountDot color={option.color} />}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {option.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
