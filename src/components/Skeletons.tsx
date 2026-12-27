import { useIsMobile } from "../hooks/useIsMobile";

/** Announces that a section is loading; the shapes inside are decoration. */
function Loading({ label, children, style }: { label: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} data-skeleton="" style={style}>
      {children}
    </div>
  );
}

const line = (width: string, height = 12) => (
  <div className="skeleton" style={{ height, width, borderRadius: 4 }} />
);

const fill = <T,>(count: number, draw: (i: number) => T) => Array.from({ length: count }, (_, i) => draw(i));

/** A poster with its two lines of text, as every card grid draws them. */
export function SkeletonPoster() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
      <div className="skeleton" style={{ aspectRatio: "2 / 3", borderRadius: "var(--radius-lg)" }} />
      {line("78%")}
      {line("46%", 10)}
    </div>
  );
}

/** Cards of Seguimiento and Peticiones: pass the grid they will land on. */
export function SkeletonCards({ label, columns, gap, count = 12 }: { label: string; columns: string; gap: string | number; count?: number }) {
  return (
    <Loading label={label} style={{ display: "grid", gridTemplateColumns: columns, gap }}>
      {fill(count, (i) => (
        <SkeletonPoster key={i} />
      ))}
    </Loading>
  );
}

/** Rows with a poster on the left: transfers and the titles of a list. */
export function SkeletonRows({ label, count = 5 }: { label: string; count?: number }) {
  const isMobile = useIsMobile();
  return (
    <Loading label={label} style={{ display: "grid", gap: 10 }}>
      {fill(count, (i) => (
        <div
          key={i}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            padding: "10px 14px",
            border: "1px solid var(--color-border)",
            borderRadius: "var(--radius-lg)",
          }}
        >
          <div className="skeleton" style={{ width: isMobile ? 48 : 56, aspectRatio: "2 / 3", borderRadius: 6, flexShrink: 0 }} />
          <div style={{ flex: 1, display: "grid", gap: 9 }}>
            {line("55%", 13)}
            {line("35%", 10)}
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** Figures on top and a couple of charts below. */
export function SkeletonStats({ label }: { label: string }) {
  const block = (height: number) => <div className="skeleton" style={{ height, borderRadius: "var(--radius-lg)" }} />;
  const grid = (min: number): React.CSSProperties => ({
    display: "grid",
    gap: 14,
    gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`,
  });
  return (
    <Loading label={label} style={{ display: "grid", gap: 18 }}>
      {block(190)}
      <div style={grid(140)}>{fill(4, (i) => <div key={i}>{block(84)}</div>)}</div>
      <div style={grid(280)}>{fill(2, (i) => <div key={i}>{block(230)}</div>)}</div>
    </Loading>
  );
}

/** Cards of Listas: four posters side by side and two lines. */
export function SkeletonCollages({ label }: { label: string }) {
  return (
    <Loading label={label} style={{ display: "grid", gap: 18, gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 380px), 1fr))" }}>
      {fill(3, (i) => (
        <div key={i} style={{ overflow: "hidden", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)" }}>
          <div className="skeleton" style={{ aspectRatio: "8 / 3", borderRadius: 0 }} />
          <div style={{ display: "grid", gap: 9, padding: "14px 16px 16px" }}>
            {line("55%", 15)}
            {line("35%", 11)}
          </div>
        </div>
      ))}
    </Loading>
  );
}
