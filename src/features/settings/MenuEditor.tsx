import { useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import Toggle from "../../components/Toggle";
import { useIsMobile } from "../../hooks/useIsMobile";
import { setMenu, useMenu, type MenuMode } from "../../shell/menuPrefs";
import { BAR_SIZE, desktopOrder, isKind, moveInOrder, phoneOrder, pickMode } from "../../shell/navGroups";
import { navName } from "../../shell/navNames";
import Button from "../../components/ui/Button";
import { openWelcome } from "../welcome/welcomeState";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { TABS, type TabId } from "../../utils/tabs";
import { t } from "../../utils/i18n";
import "./menuEditor.css";

export const MENU_MODES = [
  { id: "compact", label: "menu.compact", hint: "menu.compactHint", phoneHint: "menu.compactHintPhone" },
  { id: "full", label: "menu.full", hint: "menu.fullHint", phoneHint: "menu.fullHintPhone" },
  { id: "custom", label: "menu.custom", hint: "menu.customHint", phoneHint: "menu.customHintPhone" },
] as const satisfies readonly { id: MenuMode; label: string; hint: string; phoneHint: string }[];

/** Without uploads there is no «Transferencias» to talk about. */
export function modeHint({ id, hint, phoneHint }: (typeof MENU_MODES)[number], isMobile: boolean, visible: TabId[]) {
  if (isMobile) return phoneHint;
  return id === "compact" && !visible.includes("uploads") ? "menu.compactHintShort" : hint;
}

interface MenuOrderProps {
  language: AppLanguage;
  /** The sections this install shows. */
  visible: TabId[];
}

interface MenuEditorProps extends MenuOrderProps {
  /** Why «Subidas» is missing, for those who could have it. */
  uploadsNote?: string;
}

/** «A mi gusto»: the sections, to sort and (on the desktop) take out. */
export function MenuOrder({ language, visible }: MenuOrderProps) {
  const menu = useMenu();
  const isMobile = useIsMobile();
  const list = useRef<HTMLDivElement | null>(null);
  const [moved, setMoved] = useState("");

  const name = (id: TabId) => navName(language, id);
  const order = isMobile ? phoneOrder(visible, menu) : desktopOrder(menu);
  const rows = order.filter((id) => visible.includes(id));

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
  );
}

/** Ajustes › Menú: short, everything in sight, or section by section. */
export default function MenuEditor({ language, visible, uploadsNote }: MenuEditorProps) {
  const menu = useMenu();
  const isMobile = useIsMobile();
  const mode = MENU_MODES.find((entry) => entry.id === menu.mode)!;

  return (
    <div className="menu-editor">
      <div className="view-switch menu-editor-modes" role="group" aria-label={t(language, "menu.title")}>
        {MENU_MODES.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={menu.mode === id} onClick={() => setMenu(pickMode(id, menu))}>
            {t(language, label)}
          </button>
        ))}
      </div>
      <p className="menu-editor-hint">{t(language, modeHint(mode, isMobile, visible))}</p>
      {menu.mode === "custom" && <MenuOrder language={language} visible={visible} />}
      {uploadsNote && (
        <p className="menu-editor-hint">
          <strong>{t(language, "nav.uploads")}:</strong> {uploadsNote}
        </p>
      )}
      <Button size="sm" className="menu-editor-again" onClick={openWelcome}>{t(language, "welcome.again")}</Button>
    </div>
  );
}
