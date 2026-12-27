import { useIsMobile } from "../../hooks/useIsMobile";
import { setMenu, useMenu, type MenuMode } from "../../shell/menuPrefs";
import { BAR_SIZE, desktopOrder, isKind, moveInOrder, phoneOrder, pickMode } from "../../shell/navGroups";
import { navName } from "../../shell/navNames";
import Button from "../../components/ui/Button";
import { openWelcome } from "../welcome/welcomeState";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { TABS, type TabId } from "../../utils/tabs";
import { usePrefs } from "../../utils/userPrefs";
import { t } from "../../utils/i18n";
import OrderRow, { useMoved } from "./OrderRow";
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
  const startsHome = usePrefs().defaultTab === "home";
  const { list, live, announce } = useMoved(language);

  const name = (id: TabId) => navName(language, id);
  const order = isMobile ? phoneOrder(visible, menu, startsHome) : desktopOrder(menu);
  const rows = order.filter((id) => visible.includes(id));

  const move = (id: TabId, by: 1 | -1) => {
    const next = moveInOrder(order, rows, id, by);
    if (next === order) return;
    setMenu(isMobile ? { phoneOrder: next } : { order: next });
    const place = next.filter((other) => rows.includes(other)).indexOf(id) + 1;
    announce(id, by, name(id), place, rows.length);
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
      <OrderRow
        key={id}
        language={language}
        id={id}
        icon={Icon}
        name={name(id)}
        note={note && t(language, note)}
        first={index === 0}
        last={index === rows.length - 1}
        onMove={(by) => move(id, by)}
        toggle={isMobile ? undefined : {
          label: t(language, "menu.show", { name: name(id) }),
          on: !hidden,
          fixed: id === "all",
          onChange: (on) => setMenu({ hidden: on ? menu.hidden.filter((other) => other !== id) : [...menu.hidden, id] }),
        }}
      />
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
      {live}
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
