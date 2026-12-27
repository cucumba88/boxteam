import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, Languages, Settings as SettingsIcon, User, type LucideIcon } from "lucide-react";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";

export interface MobileNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  /** Pending work (bar) or how many there are («Más»). */
  count?: number;
  onSelect: () => void;
}

interface MobileTabBarProps {
  language: AppLanguage;
  items: MobileNavItem[];
  moreActive: boolean;
  moreOpen: boolean;
  onMore: () => void;
}

export function MobileTabBar({ language, items, moreActive, moreOpen, onMore }: MobileTabBarProps) {
  return (
    <nav className="mobile-tabbar" aria-label={language === "es" ? "Secciones" : "Sections"}>
      {items.map(({ icon: Icon, ...item }) => (
        <button
          key={item.id}
          type="button"
          className="mobile-tabbar-item"
          aria-current={item.active ? "page" : undefined}
          onClick={item.onSelect}
        >
          <Icon size={22} strokeWidth={item.active ? 2.4 : 2} aria-hidden="true" />
          <span>{item.label}</span>
          {!!item.count && <span className="mobile-tabbar-count">{item.count}</span>}
        </button>
      ))}
      <button
        type="button"
        className="mobile-tabbar-item"
        aria-current={moreActive ? "page" : undefined}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        onClick={onMore}
      >
        <Ellipsis size={22} strokeWidth={moreActive ? 2.4 : 2} aria-hidden="true" />
        <span>{t(language, "nav.more")}</span>
      </button>
    </nav>
  );
}

interface MoreSheetProps {
  language: AppLanguage;
  items: MobileNavItem[];
  settingsActive: boolean;
  onOpenSettings: () => void;
  onLanguageChange: (language: AppLanguage) => void;
  /** Web: the avatar, which opens the account menu. */
  account?: ReactNode;
  onClose: () => void;
}

/** «Más»: the sections that don't fit in the bar, account, language and settings. */
export function MoreSheet({ language, items, settingsActive, onOpenSettings, onLanguageChange, account, onClose }: MoreSheetProps) {
  const sheet = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);

  return createPortal(
    <>
      <div className="more-sheet-backdrop" onClick={onClose} />
      <div ref={sheet} className="more-sheet" role="dialog" aria-modal="true" aria-label={t(language, "nav.more")} tabIndex={-1}>
        <span className="more-sheet-grip" aria-hidden="true" />
        {items.map(({ icon: Icon, ...item }) => (
          <button
            key={item.id}
            type="button"
            className="more-sheet-row"
            aria-current={item.active ? "page" : undefined}
            onClick={item.onSelect}
          >
            <Icon size={20} strokeWidth={2} aria-hidden="true" />
            <span className="more-sheet-label">{item.label}</span>
            {!!item.count && <span className="more-sheet-count">{item.count}</span>}
          </button>
        ))}
        <button
          type="button"
          className="more-sheet-row"
          aria-current={settingsActive ? "page" : undefined}
          onClick={onOpenSettings}
        >
          <SettingsIcon size={20} strokeWidth={2} aria-hidden="true" />
          <span className="more-sheet-label">{t(language, "settings.title")}</span>
        </button>
        <div className="more-sheet-row">
          <Languages size={20} strokeWidth={2} aria-hidden="true" />
          <span className="more-sheet-label">{t(language, "settings.uiLanguage")}</span>
          <div className="more-sheet-langs" role="group" aria-label={t(language, "settings.uiLanguage")}>
            {(["es", "en"] as const).map((value) => (
              <button key={value} type="button" aria-pressed={language === value} onClick={() => onLanguageChange(value)}>
                {value.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        {/* A label, so the whole row opens the menu of the avatar. */}
        {account && (
          <label className="more-sheet-row">
            <User size={20} strokeWidth={2} aria-hidden="true" />
            <span className="more-sheet-label">{language === "es" ? "Tu cuenta" : "Your account"}</span>
            {account}
          </label>
        )}
      </div>
    </>,
    document.body,
  );
}
