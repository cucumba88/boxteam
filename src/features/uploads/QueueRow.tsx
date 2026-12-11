import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, GripVertical } from "lucide-react";
import IconButton from "../../components/ui/IconButton";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { AppLanguage } from "../../utils/mediaLanguage";

/**
 * One upload in the queue with its order controls: place number, move up /
 * down / to the front, and drag-and-drop on desktop. A phone gets the
 * buttons only (HTML drag-and-drop doesn't work with touch).
 */
export default function QueueRow({
  language,
  label,
  index,
  count,
  dragging,
  onMove,
  onDragStart,
  onDragEnd,
  onDropHere,
  children,
}: {
  language: AppLanguage;
  /** Title of the upload, for the buttons' accessible names. */
  label: string;
  index: number;
  count: number;
  dragging: boolean;
  onMove: (to: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropHere: () => void;
  children: ReactNode;
}) {
  const es = language === "es";
  const mobile = useIsMobile();
  const [over, setOver] = useState(false);
  const first = index === 0;
  const last = index === count - 1;

  return (
    <div
      data-testid="queue-row"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onDropHere();
      }}
      style={{
        display: "flex",
        alignItems: "stretch",
        gap: mobile ? 6 : 8,
        opacity: dragging ? 0.45 : 1,
        borderRadius: "var(--radius-lg)",
        outline: over && !dragging ? "2px dashed var(--color-primary)" : "none",
        outlineOffset: 2,
      }}
    >
      <div
        draggable={!mobile}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(index));
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        title={mobile ? undefined : es ? "Arrastra para cambiar el orden" : "Drag to reorder"}
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 4,
          paddingTop: 10,
          cursor: mobile ? "default" : "grab",
          flexShrink: 0,
        }}
      >
        <span
          aria-label={es ? `Posición ${index + 1}` : `Position ${index + 1}`}
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: "var(--color-text-muted)",
            fontVariantNumeric: "tabular-nums",
            minWidth: 18,
            textAlign: "center",
          }}
        >
          {index + 1}
        </span>
        {!mobile && (
          <GripVertical size={14} aria-hidden="true" style={{ color: "var(--color-text-muted)" }} />
        )}
        <IconButton
          size="sm"
          variant="ghost"
          icon={ArrowUp}
          disabled={first}
          label={es ? `Subir «${label}» un puesto` : `Move "${label}" up`}
          onClick={() => onMove(index - 1)}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={ArrowDown}
          disabled={last}
          label={es ? `Bajar «${label}» un puesto` : `Move "${label}" down`}
          onClick={() => onMove(index + 1)}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={ArrowUpToLine}
          disabled={first}
          label={es ? `Poner «${label}» la primera` : `Move "${label}" to the front`}
          onClick={() => onMove(0)}
        />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}
