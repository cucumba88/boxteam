import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Monitor, Moon, Sun } from "lucide-react";
import Button from "../../components/ui/Button";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useTheme } from "../../hooks/useTheme";
import { useBackClose } from "../../lib/backClose";
import { DEFAULT_MENU, setMenu, useMenu } from "../../shell/menuPrefs";
import { pickMode, sidebarGroups } from "../../shell/navGroups";
import { navName } from "../../shell/navNames";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { TABS, type TabId } from "../../utils/tabs";
import { usePrefs, writePrefs } from "../../utils/userPrefs";
import { t } from "../../utils/i18n";
import { MENU_MODES, MenuOrder } from "../settings/MenuEditor";
import { finishWelcome } from "./welcomeState";
import "./welcome.css";

/** Where people usually start; the rest stay in Ajustes › Preferencias. */
const STARTS: TabId[] = ["all", "movie", "tv", "discover", "peticiones", "watchlist"];

const THEMES = [
  { id: "system", icon: Monitor, label: "settings.themeSystem" },
  { id: "light", icon: Sun, label: "settings.themeLight" },
  { id: "dark", icon: Moon, label: "settings.themeDark" },
] as const;

interface WelcomeWizardProps {
  language: AppLanguage;
  /** The sections this install shows. */
  visible: TabId[];
}

/** First time after the update, and again from Ajustes › Menú: the menu,
 *  its order if you want your own, and how the app starts. Every choice is
 *  applied at once; «Ahora no» puts everything back. */
export default function WelcomeWizard({ language, visible }: WelcomeWizardProps) {
  const menu = useMenu();
  const prefs = usePrefs();
  const { theme, setTheme } = useTheme();
  const isMobile = useIsMobile();
  const [before] = useState({ menu, defaultTab: prefs.defaultTab, theme });
  const [step, setStep] = useState<"menu" | "order" | "start">("menu");
  const titleId = useId();
  const panel = useRef<HTMLDivElement | null>(null);

  const steps = menu.mode === "custom" ? (["menu", "order", "start"] as const) : (["menu", "start"] as const);
  const at = steps.findIndex((id) => id === step);

  const skip = () => {
    setMenu(before.menu);
    writePrefs({ defaultTab: before.defaultTab });
    setTheme(before.theme);
    finishWelcome();
  };
  // "Back" and Escape: one step, or out from the first.
  const goBack = () => (at > 0 ? setStep(steps[at - 1]) : skip());
  const leave = useRef(goBack);
  leave.current = goBack;
  useBackClose(() => leave.current());

  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null;
    // Capture phase: Escape closes this, not what is behind.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        leave.current();
      }
      if (event.key !== "Tab" || !panel.current) return;
      const stops = panel.current.querySelectorAll<HTMLElement>("button:not(:disabled)");
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (document.activeElement !== edge && panel.current.contains(document.activeElement)) return;
      event.preventDefault();
      stops[event.shiftKey ? stops.length - 1 : 0]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      focused?.focus?.();
    };
  }, []);
  useEffect(() => {
    panel.current?.focus();
    panel.current?.querySelector(".welcome-body")?.scrollTo({ top: 0 });
  }, [step]);

  const starts = STARTS.filter((id) => visible.includes(id));
  if (!starts.includes(prefs.defaultTab) && visible.includes(prefs.defaultTab)) starts.push(prefs.defaultTab);

  return createPortal(
    <div className="welcome-backdrop">
      <div ref={panel} className="welcome" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header>
          <span className="welcome-step">{t(language, "welcome.step", { step: at + 1, total: steps.length })}</span>
          <h2 id={titleId}>{t(language, `welcome.${step}Title`)}</h2>
          <p>{t(language, step === "order" && isMobile ? "menu.customHintPhone" : `welcome.${step}Text`)}</p>
        </header>
        <div className="welcome-body">
          {step === "menu" && (
            <div className="welcome-modes" role="group" aria-labelledby={titleId}>
              {MENU_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  className="welcome-mode"
                  aria-pressed={menu.mode === mode.id}
                  onClick={() => setMenu(pickMode(mode.id, menu))}
                >
                  <strong>{t(language, mode.label)}</strong>
                  <span>{t(language, mode.id === "custom" ? "welcome.customHint" : isMobile ? mode.phoneHint : mode.hint)}</span>
                  {!isMobile && mode.id !== "custom" && (
                    <span className="welcome-preview" aria-hidden="true">
                      {sidebarGroups(visible, { ...DEFAULT_MENU, mode: mode.id })
                        .flatMap((group) => group.entries)
                        .map((entry) => (
                          <span key={entry.id}>{navName(language, entry.id)}</span>
                        ))}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          {step === "order" && <MenuOrder language={language} visible={visible} />}
          {step === "start" && (
            <>
              <h3>{t(language, "welcome.startSection")}</h3>
              <div className="welcome-options" role="group" aria-label={t(language, "welcome.startSection")}>
                {starts.map((id) => {
                  const { icon: Icon } = TABS.find((tab) => tab.id === id)!;
                  return (
                    <button key={id} type="button" aria-pressed={prefs.defaultTab === id} onClick={() => writePrefs({ defaultTab: id })}>
                      <Icon size={16} strokeWidth={2.1} aria-hidden="true" />
                      {navName(language, id)}
                    </button>
                  );
                })}
              </div>
              <h3>{t(language, "nav.theme")}</h3>
              <div className="welcome-options" role="group" aria-label={t(language, "nav.theme")}>
                {THEMES.map(({ id, icon: Icon, label }) => (
                  <button key={id} type="button" aria-pressed={theme === id} onClick={() => setTheme(id)}>
                    <Icon size={16} strokeWidth={2.1} aria-hidden="true" />
                    {t(language, label)}
                  </button>
                ))}
              </div>
              <p className="welcome-later">{t(language, "welcome.later")}</p>
            </>
          )}
        </div>
        <footer>
          {at === 0 ? (
            <Button variant="ghost" onClick={skip}>{t(language, "welcome.skip")}</Button>
          ) : (
            <Button variant="ghost" onClick={goBack}>{t(language, "welcome.back")}</Button>
          )}
          {at < steps.length - 1 ? (
            <Button variant="primary" onClick={() => setStep(steps[at + 1])}>{t(language, "welcome.next")}</Button>
          ) : (
            <Button variant="primary" onClick={finishWelcome}>{t(language, "welcome.done")}</Button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
