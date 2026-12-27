import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Monitor, Moon, Sun } from "lucide-react";
import { SORT_OPTIONS } from "../../components/FilterBar";
import Button from "../../components/ui/Button";
import type { MediaItem } from "../../hooks/useIndexing";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useTheme } from "../../hooks/useTheme";
import { useBackClose } from "../../lib/backClose";
import { formSelectStandard } from "../../lib/formStyles";
import { setMark4kPosters, useMark4kPosters } from "../../lib/posterBadges";
import { setMenu, useMenu, type MenuPrefs } from "../../shell/menuPrefs";
import { pickMode } from "../../shell/navGroups";
import { navName } from "../../shell/navNames";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { SORTABLE_TABS, TABS, type TabId } from "../../utils/tabs";
import { usePrefs, writePrefs, type SortKey, type UserPrefs } from "../../utils/userPrefs";
import { t } from "../../utils/i18n";
import HomeEditor from "../home/HomeEditor";
import { MENU_MODES, MenuOrder, modeHint } from "../settings/MenuEditor";
import { AccentField, Choice, ExcludeFields, PosterFields, Switch, SyncField, TasteFields } from "../settings/PersonalFields";
import { AppPreview, BarPreview, LibraryPreview, MenuPreview, StartPreview, type MenuLook } from "../settings/Previews";
import { finishWelcome } from "./welcomeState";
import "./welcome.css";

type Step = "menu" | "order" | "start" | "library" | "posters" | "look" | "tastes" | "exclude";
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
  /** Any menu, as this install would show it. */
  previewMenu: (menu: MenuPrefs) => MenuLook;
  /** Titles of the library, for the posters. */
  samples: MediaItem[];
  /** «Inicio» with their own titles, to look at. */
  homePreview: ReactNode;
}

/** First time after the update, and again from Ajustes › Menú: everything
 *  that can be made yours on this device. Every choice is applied at once;
 *  «Ahora no» puts everything back. A new personal option belongs here too. */
export default function WelcomeWizard({ language, visible, allView, onAllView, onLanguage, onDone, previewMenu, samples, homePreview }: WelcomeWizardProps) {
  const menu = useMenu();
  const prefs = usePrefs();
  const { theme, setTheme } = useTheme();
  const isMobile = useIsMobile();
  const mark4k = useMark4kPosters();
  const [before] = useState({ menu, prefs, theme, mark4k, allView, language });
  const [step, setStep] = useState<Step>("menu");
  const titleId = useId();
  const panel = useRef<HTMLDivElement | null>(null);

  const steps = (["menu", "order", "start", "library", "posters", "look", "tastes", "exclude"] as const).filter(
    (id) => (id !== "order" || menu.mode === "custom") && (id !== "tastes" || visible.includes("discover")),
  );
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
              {MENU_MODES.map((mode) => {
                const look = previewMenu({ ...menu, ...pickMode(mode.id, menu) });
                const picked = menu.mode === mode.id;
                return (
                  <div key={mode.id} className="welcome-mode" data-picked={picked}>
                    <button type="button" aria-pressed={picked} onClick={() => setMenu(pickMode(mode.id, menu))}>
                      <strong>{t(language, mode.label)}</strong>
                      <span>{t(language, mode.id === "custom" ? "welcome.customHint" : modeHint(mode, isMobile, visible))}</span>
                    </button>
                    {isMobile ? <BarPreview language={language} look={look} unfolded={picked} /> : <MenuPreview look={look} />}
                  </div>
                );
              })}
            </div>
          )}
          {step === "order" && <MenuOrder language={language} visible={visible} />}
          {step === "start" && (
            <div className="pf-fields">
              <div className="welcome-modes is-two" role="group" aria-labelledby={titleId}>
                {(["home", "all"] as const).map((id) => (
                  <div key={id} className="welcome-mode" data-picked={prefs.defaultTab === id}>
                    <button type="button" aria-pressed={prefs.defaultTab === id} onClick={() => writePrefs({ defaultTab: id })}>
                      <strong>{navName(language, id)}</strong>
                      <span>{t(language, id === "home" ? "welcome.startHome" : "welcome.startLibrary")}</span>
                    </button>
                    {id === "home" ? <StartPreview>{homePreview}</StartPreview> : <LibraryPreview language={language} samples={samples} />}
                  </div>
                ))}
              </div>
              <label>
                <span>{t(language, "welcome.startOther")}</span>
                <select
                  style={formSelectStandard}
                  value={prefs.defaultTab === "home" || prefs.defaultTab === "all" ? "" : prefs.defaultTab}
                  onChange={(e) => writePrefs({ defaultTab: e.target.value as TabId })}
                >
                  <option value="" disabled>{t(language, "welcome.startNone")}</option>
                  {TABS.filter(({ id }) => id !== "home" && id !== "all" && (visible.includes(id) || id === prefs.defaultTab)).map(({ id }) => (
                    <option key={id} value={id}>{navName(language, id)}</option>
                  ))}
                </select>
              </label>
              {prefs.defaultTab === "home" && (
                <details>
                  <summary>{t(language, "welcome.homeBlocks")}</summary>
                  <div className="welcome-home"><HomeEditor language={language} /></div>
                </details>
              )}
            </div>
          )}
          {step === "library" && (
            <div className="pf-fields">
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
                <div className="pf-each">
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
                </div>
              </details>
            </div>
          )}
          {step === "posters" && (
            <div className="pf-fields">
              <PosterFields language={language} samples={samples} />
            </div>
          )}
          {step === "tastes" && (
            <div className="pf-fields">
              <TasteFields language={language} />
            </div>
          )}
          {step === "exclude" && (
            <div className="pf-fields">
              <ExcludeFields language={language} />
            </div>
          )}
          {step === "look" && (
            <div className="pf-fields">
              <AppPreview language={language} samples={samples} look={previewMenu(menu)} />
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
              <AccentField language={language} />
              <Switch
                label={t(language, "settings.showTrailers")}
                hint={t(language, "welcome.trailersHint")}
                checked={prefs.showTrailers}
                onChange={(showTrailers) => writePrefs({ showTrailers })}
              />
              <SyncField language={language} />
            </div>
          )}
          {at === steps.length - 1 && <p className="welcome-later">{t(language, "welcome.later")}</p>}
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
