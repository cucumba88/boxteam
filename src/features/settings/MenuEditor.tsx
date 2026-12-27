import { useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import Toggle from "../../components/Toggle";
import { useIsMobile } from "../../hooks/useIsMobile";
import { setMenu, useMenu, type MenuMode } from "../../shell/menuPrefs";
import { BAR_SIZE, desktopOrder, isKind, moveInOrder, phoneOrder, startCustom } from "../../shell/navGroups";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { TABS, type TabId } from "../../utils/tabs";
import { t } from "../../utils/i18n";
import "./menuEditor.css";

const MODES = [
  { id: "compact", label: "menu.compact", hint: "menu.compactHint", phoneHint: "menu.compactHintPhone" },
  { id: "full", label: "menu.full", hint: "menu.fullHint", phoneHint: "menu.fullHintPhone" },
  { id: "custom", label: "menu.custom", hint: "menu.customHint", phoneHint: "menu.customHintPhone" },
] as const satisfies readonly { id: MenuMode; label: string; hint: string; phoneHint: string }[];

interface MenuEditorProps {
  language: AppLanguage;
  /** The sections this install shows. */
  visible: TabId[];
  /** Why «Subidas» is missing, for those who could have it. */
  uploadsNote?: string;
}

/** Ajustes › Menú: short, everything in sight, or section by section. */
export default function MenuEditor({ language, visible, uploadsNote }: MenuEditorProps) {
  const menu = useMenu();
  const isMobile = useIsMobile();
  const list = useRef<HTMLDivElement | null>(null);
  const [moved, setMoved] = useState("");

  const name = (id: TabId) =>
    t(language, id === "all" ? "nav.library" : (TABS.find((tab) => tab.id === id)!.labelKey as "nav.all"));
  const order = isMobile ? phoneOrder(visible, menu) : desktopOrder(menu);
  const rows = order.filter((id) => visible.includes(id));
  const mode = MODES.find((entry) => entry.id === menu.mode)!;

  const move = (id: TabId, by: 1 | -1) => {
    const next = moveInOrder(order, rows, id, by);
    if (next === order) return;
    setMenu(isMobile ? { phoneOrder: next } : { order: next });
    const place = next.filter((other) => rows.includes(other)).indexOf(id) + 1;
    setMoved(t(language, "menu.moved", { name: name(id), place, total: rows.length }));
    // Moving the row in the page can drop the focus: keep it on the arrow.
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-move="${id}:${by}"]`)?.focus());
  };

  const row = (id: TabId, index: number) => {
    const { icon: Icon } = TABS.find((tab) => tab.id === id)!;
    const hidden = !isMobile && menu.hidden.includes(id);
    const note = isMobile
      ? null
      : id === "all"
        ? "menu.always"
        : !hidden
          ? null
          : isKind(id)
            ? "menu.inLibrary"
            : "menu.inMore";
    return (
      <li key={id} className={`menu-editor-row${hidden ? " is-hidden" : ""}`}>
        <Icon size={18} strokeWidth={2} aria-hidden="true" />
        <span className="menu-editor-name">
          {name(id)}
          {note && <small>{t(language, note)}</small>}
        </span>
        {([-1, 1] as const).map((by) => {
          const Arrow = by < 0 ? ChevronUp : ChevronDown;
          return (
            <button
              key={by}
              type="button"
              className="menu-editor-move"
              data-move={`${id}:${by}`}
              aria-label={t(language, by < 0 ? "menu.moveUp" : "menu.moveDown", { name: name(id) })}
              aria-disabled={by < 0 ? index === 0 : index === rows.length - 1}
              onClick={() => move(id, by)}
            >
              <Arrow size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
          );
        })}
        {!isMobile && (
          <Toggle
            label={t(language, "menu.show", { name: name(id) })}
            checked={!hidden}
            disabled={id === "all"}
            onChange={(on) =>
              setMenu({ hidden: on ? menu.hidden.filter((other) => other !== id) : [...menu.hidden, id] })
            }
          />
        )}
      </li>
    );
  };

  return (
    <div className="menu-editor">
      <div className="view-switch menu-editor-modes" role="group" aria-label={t(language, "menu.title")}>
        {MODES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={menu.mode === id}
            onClick={() => menu.mode !== id && setMenu(id === "custom" ? startCustom(menu.mode, menu) : { mode: id })}
          >
            {t(language, label)}
          </button>
        ))}
      </div>
      <p className="menu-editor-hint">{t(language, isMobile ? mode.phoneHint : mode.hint)}</p>
      {menu.mode === "custom" && (
        <div ref={list} className="menu-editor-lists">
          {isMobile ? (
            <>
              <h4>{t(language, "menu.inBar")}</h4>
              <ul>{rows.slice(0, BAR_SIZE).map((id, i) => row(id, i))}</ul>
              <h4>{t(language, "menu.inMore")}</h4>
              <ul>{rows.slice(BAR_SIZE).map((id, i) => row(id, BAR_SIZE + i))}</ul>
            </>
          ) : (
            <ul>{rows.map(row)}</ul>
          )}
          <span className="menu-editor-live" aria-live="polite">{moved}</span>
        </div>
      )}
      {uploadsNote && (
        <p className="menu-editor-hint">
          <strong>{t(language, "nav.uploads")}:</strong> {uploadsNote}
        </p>
      )}
    </div>
  );
}
