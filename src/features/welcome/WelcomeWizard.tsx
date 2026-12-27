import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { SORT_OPTIONS } from "../../components/FilterBar";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useTheme } from "../../hooks/useTheme";
import { useBackClose } from "../../lib/backClose";
import { formSelectStandard } from "../../lib/formStyles";
import { setMark4kPosters, useMark4kPosters } from "../../lib/posterBadges";
import { DEFAULT_MENU, setMenu, useMenu } from "../../shell/menuPrefs";
import { pickMode, sidebarGroups } from "../../shell/navGroups";
import { navName } from "../../shell/navNames";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { SORTABLE_TABS, TABS, type TabId } from "../../utils/tabs";
import { usePrefs, writePrefs, type SortKey, type UserPrefs } from "../../utils/userPrefs";
import { t } from "../../utils/i18n";
import { MENU_MODES, MenuOrder } from "../settings/MenuEditor";
import { finishWelcome } from "./welcomeState";
import "./welcome.css";

type View = "grouped" | "files";
type SortByTab = UserPrefs["defaultSort"];
const VIEWS: View[] = ["grouped", "files"];

const THEMES = [
  { id: "system", icon: Monitor, label: "settings.themeSystem" },
  { id: "light", icon: Sun, label: "settings.themeLight" },
  { id: "dark", icon: Moon, label: "settings.themeDark" },
] as const;

interface WelcomeWizardProps {
  language: AppLanguage;
  /** The sections this install shows. */
  visible: TabId[];
  /** «Biblioteca» by title or by file: Library keeps it. */
  allView: View;
  onAllView: (view: View) => void;
  onLanguage: (language: AppLanguage) => void;
  /** Finished: the page behind takes the order and views that changed. */
  onDone: (before: UserPrefs) => void;
}

function Choice<T extends string>({ label, options, value, onPick }: {
  label: string;
  options: { id: T; label: string; icon?: LucideIcon }[];
  value: T;
  onPick: (id: T) => void;
}) {
  return (
    <div className="welcome-field">
      <span>{label}</span>
      <div className="welcome-options" role="group" aria-label={label}>
        {options.map(({ id, label: name, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => onPick(id)}>
            {Icon && <Icon size={16} strokeWidth={2.1} aria-hidden="true" />}
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

function Switch({ label, hint, checked, onChange }: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="welcome-switch">
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <Toggle label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

/** First time after the update, and again from Ajustes › Menú: everything
 *  that can be made yours on this device. Every choice is applied at once;
 *  «Ahora no» puts everything back. A new personal option belongs here too. */
export default function WelcomeWizard({ language, visible, allView, onAllView, onLanguage, onDone }: WelcomeWizardProps) {
  const menu = useMenu();
  const prefs = usePrefs();
  const { theme, setTheme } = useTheme();
  const isMobile = useIsMobile();
  const mark4k = useMark4kPosters();
  const [before] = useState({ menu, prefs, theme, mark4k, allView, language });
  const [step, setStep] = useState<"menu" | "order" | "library" | "look">("menu");
  const titleId = useId();
  const panel = useRef<HTMLDivElement | null>(null);

  const steps = menu.mode === "custom" ? (["menu", "order", "library", "look"] as const) : (["menu", "library", "look"] as const);
  const at = steps.findIndex((id) => id === step);

  const skip = () => {
    setMenu(before.menu);
    writePrefs(before.prefs);
    setTheme(before.theme);
    setMark4kPosters(before.mark4k);
    onAllView(before.allView);
    if (language !== before.language) onLanguage(before.language);
    finishWelcome();
  };
  const done = () => {
    finishWelcome();
    onDone(before.prefs);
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
      const stops = panel.current.querySelectorAll<HTMLElement>("button:not(:disabled), select, summary");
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

  const sameSort = SORTABLE_TABS.every((id) => prefs.defaultSort[id] === prefs.defaultSort.all);
  const sorts = SORT_OPTIONS.map(({ value, labelKey }) => (
    <option key={value} value={value}>{t(language, labelKey)}</option>
  ));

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
          {step === "library" && (
            <div className="welcome-fields">
              <label>
                <span>{t(language, "welcome.startSection")}</span>
                <select
                  style={formSelectStandard}
                  value={prefs.defaultTab}
                  onChange={(e) => writePrefs({ defaultTab: e.target.value as TabId })}
                >
                  {TABS.filter(({ id }) => visible.includes(id) || id === prefs.defaultTab).map(({ id }) => (
                    <option key={id} value={id}>{navName(language, id)}</option>
                  ))}
                </select>
              </label>
              <Choice
                label={t(language, "welcome.allView")}
                options={VIEWS.map((id) => ({ id, label: t(language, `library.${id}`) }))}
                value={allView}
                onPick={onAllView}
              />
              <Choice
                label={t(language, "settings.defaultMovieView")}
                options={VIEWS.map((id) => ({ id, label: t(language, `library.${id}`) }))}
                value={prefs.defaultMovieView}
                onPick={(defaultMovieView) => writePrefs({ defaultMovieView })}
              />
              <Choice
                label={t(language, "settings.defaultTvView")}
                options={[
                  { id: "shows", label: t(language, "settings.tvViewShows") },
                  { id: "episodes", label: t(language, "settings.tvViewEpisodes") },
                ]}
                value={prefs.defaultTvView}
                onPick={(defaultTvView) => writePrefs({ defaultTvView })}
              />
              <label>
                <span>{t(language, "settings.defaultSort")}</span>
                <select
                  style={formSelectStandard}
                  value={sameSort ? prefs.defaultSort.all : ""}
                  onChange={(e) => {
                    const sort = e.target.value as SortKey;
                    writePrefs({ defaultSort: Object.fromEntries(SORTABLE_TABS.map((id) => [id, sort])) as SortByTab });
                  }}
                >
                  {!sameSort && <option value="" disabled>{t(language, "welcome.sortMixed")}</option>}
                  {sorts}
                </select>
              </label>
              <details>
                <summary>{t(language, "welcome.sortEach")}</summary>
                {SORTABLE_TABS.filter((id) => visible.includes(id)).map((id) => (
                  <label key={id}>
                    <span>{navName(language, id)}</span>
                    <select
                      style={formSelectStandard}
                      value={prefs.defaultSort[id]}
                      onChange={(e) => writePrefs({ defaultSort: { ...prefs.defaultSort, [id]: e.target.value as SortKey } })}
                    >
                      {sorts}
                    </select>
                  </label>
                ))}
              </details>
            </div>
          )}
          {step === "look" && (
            <div className="welcome-fields">
              <Choice
                label={t(language, "settings.uiLanguage")}
                options={[{ id: "es", label: "Español" }, { id: "en", label: "English" }]}
                value={language}
                onPick={onLanguage}
              />
              <Choice
                label={t(language, "nav.theme")}
                options={THEMES.map(({ id, icon, label }) => ({ id, icon, label: t(language, label) }))}
                value={theme}
                onPick={setTheme}
              />
              <Switch
                label={t(language, "settings.mark4kPosters")}
                hint={t(language, "welcome.mark4kHint")}
                checked={mark4k}
                onChange={setMark4kPosters}
              />
              <Switch
                label={t(language, "settings.showTrailers")}
                hint={t(language, "welcome.trailersHint")}
                checked={prefs.showTrailers}
                onChange={(showTrailers) => writePrefs({ showTrailers })}
              />
              <p className="welcome-later">{t(language, "welcome.later")}</p>
            </div>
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
            <Button variant="primary" onClick={done}>{t(language, "welcome.done")}</Button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
