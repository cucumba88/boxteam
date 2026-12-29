import { useState, type ReactNode } from "react";
import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { GenreMap, HourMap, SplitBar } from "./Charts";
import { formatSize, namedGenres, type Period } from "./types";
import { comparedWith } from "./useful";

const TMDB_IMG = "https://image.tmdb.org/t/p/w342";

export interface CoverTitle {
  key: string;
  title: string;
  poster: string | null;
  /** "14 personas" */
  detail?: string;
  open?: () => void;
}

export function Poster({ title, poster }: { title: string; poster: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!poster || broken) return <span className="stats-poster stats-poster--name">{title}</span>;
  return (
    <img
      className="stats-poster"
      src={poster.startsWith("http") ? poster : `${TMDB_IMG}${poster}`}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
    />
  );
}

function Opens({ className, open, children }: { className: string; open?: () => void; children: ReactNode }) {
  return open ? (
    <button type="button" className={className} onClick={open}>
      {children}
    </button>
  ) : (
    <div className={className}>{children}</div>
  );
}

/** The first one, big. */
export function Hero({ label, first }: { label: string; first: CoverTitle }) {
  return (
    <Opens className="stats-hero" open={first.open}>
      {first.poster && (
        <span className="stats-hero-back" aria-hidden="true">
          <Poster title="" poster={first.poster} />
        </span>
      )}
      <Poster title={first.title} poster={first.poster} />
      <span className="stats-hero-text">
        <span>{label}</span>
        <strong>{first.title}</strong>
        {first.detail && <span>{first.detail}</span>}
      </span>
    </Opens>
  );
}

/** Posters side by side; `from` numbers them. */
export function Rail({ label, titles, from }: { label: string; titles: CoverTitle[]; from?: number }) {
  return (
    <ol className="stats-rail" aria-label={label} data-numbered={from != null || undefined}>
      {titles.map((one, i) => (
        <li key={one.key}>
          {from != null && (
            <span className="stats-rail-number" aria-hidden="true">
              {from + i}
            </span>
          )}
          <Opens className="stats-rail-title" open={one.open}>
            <Poster title={one.title} poster={one.poster} />
            <span className="stats-rail-name">{one.title}</span>
            {one.detail && <span className="stats-muted">{one.detail}</span>}
          </Opens>
        </li>
      ))}
    </ol>
  );
}

export interface Figure {
  value: string;
  label: string;
  /** What to compare it with. */
  note?: string;
}

export function Figures({ figures }: { figures: Figure[] }) {
  return (
    <dl className="stats-figures">
      {figures.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>{f.value}</dd>
          {f.note && <dd className="stats-figure-note">{f.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

export const genreName = (id: number, language: AppLanguage) => t(language, GENRE_MAP[id] as never);

/** `period` is the one `p` is of; `before`, the figures of the one before. */
export function downloadFigures(period: string, p: Period, before: Period | undefined, es: boolean): Figure[] {
  const note = (value: (p: Period) => string) => comparedWith(period, before, value, es);
  return [
    { value: formatSize(p.bytes, es), label: es ? "descargados" : "downloaded", note: note((b) => formatSize(b.bytes, es)) },
    { value: String(p.titles), label: es ? (p.titles === 1 ? "título" : "títulos") : p.titles === 1 ? "title" : "titles", note: note((b) => String(b.titles)) },
  ];
}

/** Genres, hours, quality and kind: the same for mine and the group's. */
export function Habits({ period, mine, language }: { period: Period; mine: boolean; language: AppLanguage }) {
  const es = language === "es";
  const genres = namedGenres(period.genres);
  const total = genres.reduce((n, g) => n + g.people, 0);
  const top = genres.slice(0, 5).map((g) => ({ label: genreName(g.id, language), value: g.people }));
  return (
    <>
      <div className="stats-pair">
        {top.length > 0 && (
          <GenreMap title={es ? (mine ? "Tus géneros" : "Géneros que más se descargan") : mine ? "Your genres" : "Most downloaded genres"} rows={top} total={total} />
        )}
        <HourMap title={es ? (mine ? "Cuándo descargas" : "Cuándo se descarga") : mine ? "When you download" : "When it's downloaded"} slots={period.slots} es={es} />
      </div>
      <div className="stats-pair">
        {period.hd + period.uhd > 0 && (
          <SplitBar
            title={es ? "Calidad" : "Quality"}
            parts={[
              { label: "4K", value: period.uhd },
              { label: "1080p", value: period.hd },
            ]}
            empty=""
          />
        )}
        {period.movies + period.tv > 0 && (
          <SplitBar
            title={es ? "Películas y series" : "Movies and series"}
            parts={[
              { label: es ? "Películas" : "Movies", value: period.movies },
              { label: "Series", value: period.tv },
            ]}
            empty=""
          />
        )}
      </div>
    </>
  );
}
