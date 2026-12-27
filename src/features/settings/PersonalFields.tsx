import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Toggle from "../../components/Toggle";
import type { MediaItem } from "../../hooks/useIndexing";
import { useIsMobile } from "../../hooks/useIsMobile";
import { setMark4kPosters, useMark4kPosters } from "../../lib/posterBadges";
import { canSync, setSync, useSync } from "../../lib/personalSync";
import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { PROVIDER_BY_ID } from "../../utils/providers";
import { TABS } from "../../utils/tabs";
import { ACCENTS, LIBRARY_KINDS, POSTER_SIZES, usePrefs, writePrefs, type LibraryKind } from "../../utils/userPrefs";
import PlatformBadge from "../discover/PlatformBadge";
import { DISCOVER_PLATFORMS } from "../discover/types";
import { PosterPreview } from "./Previews";
import "./personalFields.css";

// The personal options that both Ajustes and the welcome show.

/** Genres to choose from, by name: "TV movie" is no taste. */
const TASTE_GENRES = Object.keys(GENRE_MAP).map(Number).filter((id) => id !== 10770);
const NO_LOGOS = new Map();

export function Choice<T extends string>({ label, options, value, onPick }: {
  label: string;
  options: { id: T; label: string; icon?: LucideIcon }[];
  value: T;
  onPick: (id: T) => void;
}) {
  return (
    <div className="pf-field">
      <span>{label}</span>
      <div className="pf-options" role="group" aria-label={label}>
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

export function Switch({ label, hint, checked, onChange }: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="pf-switch">
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <Toggle label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

function Many<T extends string | number>({ label, stacked, options, on, onToggle }: {
  label: string;
  stacked?: boolean;
  options: { id: T; label: string; icon?: ReactNode }[];
  on: (id: T) => boolean;
  onToggle: (id: T) => void;
}) {
  return (
    <div className={`pf-field${stacked ? " is-stacked" : ""}`}>
      <span>{label}</span>
      <div className="pf-options" role="group" aria-label={label}>
        {options.map(({ id, label: name, icon }) => (
          <button key={id} type="button" aria-pressed={on(id)} onClick={() => onToggle(id)}>
            {icon}
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AccentField({ language }: { language: AppLanguage }) {
  const { accent } = usePrefs();
  return (
    <div className="pf-field">
      <span>{t(language, "personal.accent")}</span>
      <div className="pf-colors" role="group" aria-label={t(language, "personal.accent")}>
        {ACCENTS.map((id) => (
          <button
            key={id}
            type="button"
            data-accent={id}
            aria-label={t(language, `personal.accent.${id}`)}
            title={t(language, `personal.accent.${id}`)}
            aria-pressed={accent === id}
            onClick={() => writePrefs({ accent: id })}
          />
        ))}
      </div>
    </div>
  );
}

export function PosterFields({ language, samples }: { language: AppLanguage; samples: MediaItem[] }) {
  const { posterSize, posterInfo } = usePrefs();
  const isMobile = useIsMobile();
  const mark4k = useMark4kPosters();
  // A phone has room for them only on big posters.
  const roomForExtra = isMobile ? posterSize === "large" : posterSize !== "small";
  const parts = (["title", "year", "rating", "extra"] as const).filter((id) => id !== "extra" || roomForExtra);

  return (
    <>
      <PosterPreview language={language} samples={samples} />
      <Choice
        label={t(language, "personal.posterSize")}
        options={POSTER_SIZES.map((id) => ({ id, label: t(language, `personal.posterSize.${id}`) }))}
        value={posterSize}
        onPick={(size) => writePrefs({ posterSize: size })}
      />
      <Many
        label={t(language, "personal.posterInfo")}
        options={parts.map((id) => ({ id, label: t(language, `personal.posterInfo.${id}`) }))}
        on={(id) => posterInfo[id]}
        onToggle={(id) => writePrefs({ posterInfo: { ...posterInfo, [id]: !posterInfo[id] } })}
      />
      <Switch
        label={t(language, "settings.mark4kPosters")}
        hint={t(language, "welcome.mark4kHint")}
        checked={mark4k}
        onChange={setMark4kPosters}
      />
    </>
  );
}

const flip = <T,>(list: T[], one: T): T[] => (list.includes(one) ? list.filter((other) => other !== one) : [...list, one]);

const genreOptions = (language: AppLanguage) =>
  TASTE_GENRES.map((id) => ({ id, label: t(language, GENRE_MAP[id] as never) })).sort((a, b) => a.label.localeCompare(b.label, language));

export function TasteFields({ language }: { language: AppLanguage }) {
  const { tastes, excluded, hideOwned } = usePrefs();
  return (
    <>
      <Many
        stacked
        label={t(language, "personal.genres")}
        options={genreOptions(language)}
        on={(id) => tastes.genres.includes(id)}
        // Liked and left out at once makes no sense: the last one counts.
        onToggle={(id) =>
          writePrefs({
            tastes: { ...tastes, genres: flip(tastes.genres, id) },
            excluded: { ...excluded, genres: excluded.genres.filter((other) => other !== id) },
          })
        }
      />
      <Many
        stacked
        label={t(language, "personal.platforms")}
        options={DISCOVER_PLATFORMS.map((id) => ({
          id,
          label: PROVIDER_BY_ID.get(id)!.name,
          icon: <PlatformBadge providerId={id} providers={NO_LOGOS} size={22} />,
        }))}
        on={(id) => tastes.platforms.includes(id)}
        onToggle={(id) => writePrefs({ tastes: { ...tastes, platforms: flip(tastes.platforms, id) } })}
      />
      <Switch
        label={t(language, "personal.hideOwned")}
        hint={t(language, "personal.hideOwnedHint")}
        checked={hideOwned}
        onChange={(on) => writePrefs({ hideOwned: on })}
      />
    </>
  );
}

export function ExcludeFields({ language }: { language: AppLanguage }) {
  const { tastes, excluded } = usePrefs();
  const toggleKind = (id: LibraryKind) => {
    const kinds = flip(excluded.kinds, id);
    // The last one stays: without it the library would be empty.
    if (kinds.length < LIBRARY_KINDS.length) writePrefs({ excluded: { ...excluded, kinds } });
  };
  return (
    <>
      <Many
        stacked
        label={t(language, "personal.kinds")}
        options={LIBRARY_KINDS.map((id) => ({ id, label: t(language, TABS.find((tab) => tab.id === id)!.labelKey as never) }))}
        on={(id) => excluded.kinds.includes(id)}
        onToggle={toggleKind}
      />
      <Many
        stacked
        label={t(language, "personal.genres")}
        options={genreOptions(language)}
        on={(id) => excluded.genres.includes(id)}
        onToggle={(id) =>
          writePrefs({
            excluded: { ...excluded, genres: flip(excluded.genres, id) },
            tastes: { ...tastes, genres: tastes.genres.filter((other) => other !== id) },
          })
        }
      />
    </>
  );
}

/** Only on the web, where there are users to keep them. */
export function SyncField({ language }: { language: AppLanguage }) {
  const on = useSync();
  if (!canSync()) return null;
  return <Switch label={t(language, "personal.sync")} hint={t(language, "personal.syncHint")} checked={on} onChange={setSync} />;
}
