import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, type LucideIcon } from "lucide-react";
import Toggle from "../../components/Toggle";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import "./menuEditor.css";

interface OrderRowProps {
  language: AppLanguage;
  id: string;
  icon: LucideIcon;
  name: string;
  note?: ReactNode;
  first: boolean;
  last: boolean;
  onMove: (by: 1 | -1) => void;
  /** Without it the row can only be sorted. */
  toggle?: { label: string; on: boolean; fixed?: boolean; onChange: (on: boolean) => void };
}

/** Something to sort with arrows and, if it can go, a switch. */
export default function OrderRow({ language, id, icon: Icon, name, note, first, last, onMove, toggle }: OrderRowProps) {
  return (
    <li className={`menu-editor-row${toggle && !toggle.on ? " is-hidden" : ""}`}>
      <Icon size={18} strokeWidth={2} aria-hidden="true" />
      <span className="menu-editor-name">
        {name}
        {note && <small>{note}</small>}
      </span>
      {([-1, 1] as const).map((by) => {
        const Arrow = by < 0 ? ChevronUp : ChevronDown;
        return (
          <button
            key={by}
            type="button"
            className="menu-editor-move"
            data-move={`${id}:${by}`}
            aria-label={t(language, by < 0 ? "menu.moveUp" : "menu.moveDown", { name })}
            aria-disabled={by < 0 ? first : last}
            onClick={() => onMove(by)}
          >
            <Arrow size={18} strokeWidth={2.2} aria-hidden="true" />
          </button>
        );
      })}
      {toggle && <Toggle label={toggle.label} checked={toggle.on} disabled={toggle.fixed} onChange={toggle.onChange} />}
    </li>
  );
}

/** After a move: says the new place, and keeps the focus on the arrow, which
 *  moving the row in the page can drop. `list` goes on the box of the rows. */
export function useMoved(language: AppLanguage) {
  const list = useRef<HTMLDivElement | null>(null);
  const [moved, setMoved] = useState("");
  const announce = (id: string, by: 1 | -1, name: string, place: number, total: number) => {
    setMoved(t(language, "menu.moved", { name, place, total }));
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-move="${id}:${by}"]`)?.focus());
  };
  return { list, announce, live: <span className="menu-editor-live" aria-live="polite">{moved}</span> };
}
