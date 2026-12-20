import { useId, useState } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

/** One block of the account editor. Closed, its summary says what is set. */
export default function EditorBlock({
  icon: Icon,
  title,
  summary,
  warn = false,
  defaultOpen = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  summary: string;
  /** Something is missing inside. */
  warn?: boolean;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section style={{ border: "1px solid var(--color-border)", borderRadius: "var(--radius)", minWidth: 0 }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "12px 14px",
          border: "none",
          background: "transparent",
          font: "inherit",
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <Icon size={18} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, color: "var(--color-primary)" }} />
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 2 }}>
          <span style={{ fontSize: 14, fontWeight: 650, color: "var(--color-text)" }}>{title}</span>
          <span
            style={{
              fontSize: 12,
              lineHeight: 1.4,
              color: warn ? "var(--color-warning)" : "var(--color-text-muted)",
              overflowWrap: "anywhere",
            }}
          >
            {summary}
          </span>
        </span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          style={{ flexShrink: 0, color: "var(--color-text-muted)", transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }}
        />
      </button>
      {open && (
        <div id={bodyId} style={{ display: "grid", gap: 16, padding: "14px", borderTop: "1px solid var(--color-border)" }}>
          {children}
        </div>
      )}
    </section>
  );
}
