import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { t } from "../utils/i18n";
import type { AppLanguage } from "../utils/mediaLanguage";

const CYCLE = [
  { value: "system", icon: Monitor, label: "settings.themeSystem" },
  { value: "dark", icon: Moon, label: "settings.themeDark" },
  { value: "light", icon: Sun, label: "settings.themeLight" },
] as const;

/** A row of the side menu with the theme in use; each click picks the next. */
export default function ThemeRow({ language }: { language: AppLanguage }) {
  const { theme, setTheme } = useTheme();
  const at = CYCLE.findIndex(({ value }) => value === theme);
  const { icon: Icon, label } = CYCLE[at] ?? CYCLE[0];
  const text = `${t(language, "nav.theme")}: ${t(language, label).toLowerCase()}`;
  return (
    <button type="button" className="shell-sidebar-item" onClick={() => setTheme(CYCLE[(at + 1) % CYCLE.length].value)} title={text} aria-label={text}>
      <span className="shell-sidebar-item-icon">
        <Icon size={18} strokeWidth={2} aria-hidden="true" />
      </span>
      <span className="shell-sidebar-item-label">{text}</span>
    </button>
  );
}
