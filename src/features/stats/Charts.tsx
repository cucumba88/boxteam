import { useState, type CSSProperties } from "react";
import { axisTop, busiest, monthName, slotName } from "./types";

export interface Series {
  label: string;
  /** January first. */
  values: number[];
}

/** One column (or a pair) per month. Hover, focus or the table give the figures. */
export function MonthChart({
  title,
  series,
  es,
  format = String,
}: {
  title: string;
  /** One or two. */
  series: Series[];
  es: boolean;
  format?: (n: number) => string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const top = axisTop(Math.max(...series.flatMap((s) => s.values)));
  const months = series[0].values.map((_, i) => i);
  return (
    <figure className="stats-card">
      <figcaption className="stats-card-head">
        <span className="stats-card-title">{title}</span>
        {series.length > 1 && <Legend labels={series.map((s) => s.label)} />}
      </figcaption>
      <div className="stats-plot" onMouseLeave={() => setAt(null)}>
        {[1, 0.5, 0].map((f) => (
          <div key={f} className="stats-grid" style={{ bottom: `${f * 100}%` }}>
            {(f !== 0.5 || top > 1) && <span>{format(f * top)}</span>}
          </div>
        ))}
        <div className="stats-columns">
          {months.map((i) => (
            <button
              key={i}
              type="button"
              className="stats-month"
              aria-label={`${monthName(i, es, "long")}: ${series.map((s) => `${s.label} ${format(s.values[i])}`).join(", ")}`}
              onMouseEnter={() => setAt(i)}
              onFocus={() => setAt(i)}
              onBlur={() => setAt(null)}
              onClick={() => setAt(i)}
            >
              {series.map((s, n) => (
                <span
                  key={s.label}
                  className={`stats-column stats-fill-${n}`}
                  style={{ height: `${(s.values[i] / top) * 100}%`, minHeight: s.values[i] > 0 ? 2 : 0 }}
                />
              ))}
            </button>
          ))}
        </div>
        {at != null && (
          <div className="stats-tip" role="status" style={{ left: `${((at + 0.5) / months.length) * 100}%` }} data-side={at < 2 ? "start" : at > 9 ? "end" : "mid"}>
            <strong>{monthName(at, es, "long")}</strong>
            {series.map((s, n) => (
              <span key={s.label}>
                <i className={`stats-key stats-fill-${n}`} aria-hidden="true" />
                {s.label}: {format(s.values[at])}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="stats-axis" aria-hidden="true">
        {months.map((i) => (
          <span key={i}>{monthName(i, es)}</span>
        ))}
      </div>
      <details className="stats-table">
        <summary>{es ? "Ver en tabla" : "View as table"}</summary>
        <table>
          <thead>
            <tr>
              <th>{es ? "Mes" : "Month"}</th>
              {series.map((s) => (
                <th key={s.label}>{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((i) => (
              <tr key={i}>
                <td>{monthName(i, es, "long")}</td>
                {series.map((s) => (
                  <td key={s.label}>{format(s.values[i])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function Legend({ labels }: { labels: string[] }) {
  return (
    <span className="stats-legend">
      {labels.map((label, n) => (
        <span key={label}>
          <i className={`stats-key stats-fill-${n}`} aria-hidden="true" />
          {label}
        </span>
      ))}
    </span>
  );
}

/** A whole in two parts, with each share. */
export function SplitBar({ title, parts, empty }: { title: string; parts: [Part, Part]; empty: string }) {
  const total = parts[0].value + parts[1].value;
  return (
    <div className="stats-card">
      <span className="stats-card-title">{title}</span>
      {total === 0 ? (
        <span className="stats-muted">{empty}</span>
      ) : (
        <>
          <div className="stats-split" aria-hidden="true">
            {parts.map((p, n) => p.value > 0 && <span key={p.label} className={`stats-fill-${n}`} style={{ flexGrow: p.value }} />)}
          </div>
          <span className="stats-legend">
            {parts.map((p, n) => (
              <span key={p.label}>
                <i className={`stats-key stats-fill-${n}`} aria-hidden="true" />
                {p.label}: {p.value} ({Math.round((p.value / total) * 100)} %)
              </span>
            ))}
          </span>
        </>
      )}
    </div>
  );
}

interface Part {
  label: string;
  value: number;
}

/** Genres as tiles: the area is the share. Two rows, so the names fit. */
export function GenreMap({ title, rows, total }: { title: string; rows: Part[]; total: number }) {
  const lines = rows.length > 3 ? [rows.slice(0, 2), rows.slice(2)] : [rows];
  const sum = (list: Part[]) => list.reduce((n, r) => n + r.value, 0);
  const most = rows[0]?.value ?? 1;
  return (
    <section className="stats-block">
      <h3>{title}</h3>
      <div className="stats-tiles">
        {lines.map((line) => (
          <ol key={line[0]?.label} style={{ flexGrow: sum(line) }}>
            {line.map((r) => (
              <li key={r.label} style={{ flexGrow: r.value, "--share": `${40 + (r.value / most) * 40}%` } as CSSProperties}>
                <strong>{r.label}</strong>
                <span>{Math.round((r.value / total) * 100)} %</span>
              </li>
            ))}
          </ol>
        ))}
      </div>
    </section>
  );
}

/** Days by stretches of three hours; the busiest one is said in words. */
export function HourMap({ title, slots, es }: { title: string; slots: number[]; es: boolean }) {
  const most = Math.max(1, ...slots);
  const top = busiest(slots, es);
  const days = es ? "LMXJVSD" : "MTWTFSS";
  return (
    <section className="stats-block">
      <h3>{title}</h3>
      <div className="stats-hours" role="img" aria-label={top ? (es ? `Sobre todo, ${top}` : `Mostly ${top}`) : title}>
        {[...days].map((day, d) => (
          <div key={d}>
            <span>{day}</span>
            {slots.slice(d * 8, d * 8 + 8).map((n, h) => (
              <i key={h} title={`${slotName(d * 8 + h, es)}: ${n}`} style={{ "--share": `${n === 0 ? 0 : 18 + (n / most) * 82}%` } as CSSProperties} />
            ))}
          </div>
        ))}
        <div>
          <span />
          {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
            <span key={h}>{h} h</span>
          ))}
        </div>
      </div>
      {top && <p className="stats-muted">{es ? `Sobre todo, ${top}.` : `Mostly ${top}.`}</p>}
    </section>
  );
}
