import { useBackClose } from "../lib/backClose";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Ellipsis, Languages, LogOut, Monitor, Moon, Palette, Settings as SettingsIcon, Sun, Users, type LucideIcon } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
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
          {!!item.count && <span key={item.count} className="mobile-tabbar-count">{item.count}</span>}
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

/** The signed-in person of the web version. */
export interface WebAccount {
  email: string;
  role: string;
  onOpen: () => void;
  /** Admins only. */
  onUsers?: () => void;
  onLogout: () => void;
}

const THEMES = [
  { value: "system", icon: Monitor, label: "settings.themeSystem" },
  { value: "light", icon: Sun, label: "settings.themeLight" },
  { value: "dark", icon: Moon, label: "settings.themeDark" },
] as const;

function roleName(role: string, language: AppLanguage): string {
  if (role === "admin") return language === "es" ? "Administrador" : "Administrator";
  if (role === "editor") return "Editor";
  return language === "es" ? "Usuario" : "User";
}

interface MoreSheetProps {
  language: AppLanguage;
  items: MobileNavItem[];
  settingsActive: boolean;
  onOpenSettings: () => void;
  onLanguageChange: (language: AppLanguage) => void;
  /** Web only. */
  account?: WebAccount;
  usersActive: boolean;
  onClose: () => void;
}

/** The sections in «Más»; the welcome draws its previews with it too. */
export function MoreSections({ items }: { items: MobileNavItem[] }) {
  return items.map(({ icon: Icon, ...item }) => (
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
    ));
}

/** «Más»: account, the sections that don't fit in the bar, users, settings, language and theme. */
export function MoreSheet({ language, items, settingsActive, onOpenSettings, onLanguageChange, account, usersActive, onClose }: MoreSheetProps) {
  useBackClose(onClose);
  const { theme, setTheme } = useTheme();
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
        {account && (
          <button type="button" className="more-sheet-row more-sheet-account" onClick={account.onOpen}>
            <span className="more-sheet-avatar" aria-hidden="true">{account.email.charAt(0).toUpperCase()}</span>
            <span className="more-sheet-label">
              {t(language, "nav.account")}
              <small>{account.email} · {roleName(account.role, language)}</small>
            </span>
            <ChevronRight size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        <MoreSections items={items} />
        {account?.onUsers && (
          <button
            type="button"
            className="more-sheet-row"
            aria-current={usersActive ? "page" : undefined}
            onClick={account.onUsers}
          >
            <Users size={20} strokeWidth={2} aria-hidden="true" />
            <span className="more-sheet-label">{t(language, "nav.users")}</span>
          </button>
        )}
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
        <div className="more-sheet-row">
          <Palette size={20} strokeWidth={2} aria-hidden="true" />
          <span className="more-sheet-label">{t(language, "nav.theme")}</span>
          <div className="more-sheet-langs" role="group" aria-label={t(language, "nav.theme")}>
            {THEMES.map(({ value, icon: Icon, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={theme === value}
                aria-label={t(language, label)}
                title={t(language, label)}
                onClick={() => setTheme(value)}
              >
                <Icon size={16} strokeWidth={2.2} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
        {account && (
          <button type="button" className="more-sheet-row more-sheet-logout" onClick={account.onLogout}>
            <LogOut size={20} strokeWidth={2} aria-hidden="true" />
            <span className="more-sheet-label">{t(language, "nav.logout")}</span>
          </button>
        )}
      </div>
    </>,
    document.body,
  );
}
