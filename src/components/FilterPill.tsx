import { useState } from "react";

interface FilterPillProps {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
  /** Optional leading slot (e.g. a small platform SVG). Inherits chip text color. */
  icon?: React.ReactNode;
}

/** Compact pill-style chip, wraps horizontally with its siblings. */
export default function FilterPill({
  label,
  count,
  active,
  onClick,
  icon,
}: FilterPillProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "5px 10px",
        borderRadius: "var(--radius-full)",
        border: active
          ? "1px solid color-mix(in srgb, var(--color-primary) 55%, transparent)"
          : `1px solid color-mix(in srgb, var(--color-border) ${hovered ? "100%" : "75%"}, transparent)`,
        background: active
          ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
          : hovered
            ? "color-mix(in srgb, var(--color-surface-2) 100%, transparent)"
            : "color-mix(in srgb, var(--color-surface-2) 65%, transparent)",
        color: active
          ? "var(--color-primary)"
          : hovered
            ? "var(--color-text)"
            : "var(--color-text-muted)",
        fontSize: 12,
        fontWeight: active ? 700 : 500,
        cursor: "pointer",
        transition:
          "background 0.12s ease, border-color 0.12s ease, color 0.12s ease",
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      <span>{label}</span>
      {count != null && (
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            color: active ? "var(--color-primary)" : "var(--color-text-muted)",
            opacity: 0.8,
          }}
        >
          {count}
        </span>
      )}
    </button>
  );
}
