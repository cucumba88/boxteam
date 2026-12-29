import type { ReactNode } from "react";

interface SettingRowProps {
  title: string;
  text: string;
  /** The switch. */
  children: ReactNode;
}

/** A setting with its explanation on the left and its switch on the right. */
export default function SettingRow({ title, text, children }: SettingRowProps) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
      <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--color-text)" }}>{title}</span>
        <span style={{ fontSize: 12, lineHeight: 1.5, color: "var(--color-text-muted)" }}>{text}</span>
      </span>
      {children}
    </div>
  );
}
