import { useState } from "react";
import { axisTop, monthName } from "./types";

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

export function RankBars({ title, rows, empty }: { title: string; rows: Part[]; empty: string }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="stats-card">
      <span className="stats-card-title">{title}</span>
      {rows.length === 0 && <span className="stats-muted">{empty}</span>}
      <ol className="stats-rank">
        {rows.map((r) => (
          <li key={r.label}>
            <span className="stats-rank-name">{r.label}</span>
            <span className="stats-rank-track">
              <span className="stats-fill-0" style={{ width: `${(r.value / most) * 100}%` }} />
            </span>
            <span className="stats-rank-value">{r.value}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
