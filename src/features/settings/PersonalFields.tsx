import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Toggle from "../../components/Toggle";
import { useIsMobile } from "../../hooks/useIsMobile";
import { setMark4kPosters, useMark4kPosters } from "../../lib/posterBadges";
import { POSTER_LAYOUT } from "../../lib/posterSize";
import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { PROVIDER_BY_ID } from "../../utils/providers";
import { ACCENTS, POSTER_SIZES, usePrefs, writePrefs } from "../../utils/userPrefs";
import PlatformBadge from "../discover/PlatformBadge";
import { DISCOVER_PLATFORMS } from "../discover/types";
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

export function PosterFields({ language }: { language: AppLanguage }) {
  const { posterSize, posterInfo } = usePrefs();
  const isMobile = useIsMobile();
  const mark4k = useMark4kPosters();
  // A phone has room for them only on big posters.
  const roomForExtra = isMobile ? posterSize === "large" : posterSize !== "small";
  const parts = (["title", "year", "rating", "extra"] as const).filter((id) => id !== "extra" || roomForExtra);
  const meta = [
    posterInfo.year && "2024",
    posterInfo.rating && "★ 7,8",
    posterInfo.extra && roomForExtra && "12 GB · ES",
  ].filter(Boolean);
  const { min, phoneColumns } = POSTER_LAYOUT[posterSize];
  const sample = { "--pf-min": `${min * 0.62}px`, "--pf-columns": phoneColumns } as CSSProperties;

  return (
    <>
      <div className="pf-sample" style={sample} aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i}>
            <span className="pf-poster">{mark4k && i % 3 === 0 && <b>4K</b>}</span>
            {posterInfo.title && <span className="pf-title">{t(language, "personal.sampleTitle")}</span>}
            {meta.length > 0 && <span className="pf-meta">{meta.join(" · ")}</span>}
          </div>
        ))}
      </div>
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

export function TasteFields({ language }: { language: AppLanguage }) {
  const { tastes } = usePrefs();
  const toggle = (key: "genres" | "platforms", id: number) =>
    writePrefs({
      tastes: { ...tastes, [key]: tastes[key].includes(id) ? tastes[key].filter((other) => other !== id) : [...tastes[key], id] },
    });
  const genres = TASTE_GENRES.map((id) => ({ id, label: t(language, GENRE_MAP[id] as never) }));
  return (
    <>
      <Many
        stacked
        label={t(language, "personal.genres")}
        options={genres.sort((a, b) => a.label.localeCompare(b.label, language))}
        on={(id) => tastes.genres.includes(id)}
        onToggle={(id) => toggle("genres", id)}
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
        onToggle={(id) => toggle("platforms", id)}
      />
    </>
  );
}
