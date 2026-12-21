import { personTone } from "./types";

const SHOWN = 4;

/** Overlapping initials; the names are in the tooltip and for screen readers. */
export function People({ names, label }: { names: string[]; label: string }) {
  if (names.length === 0) return <span className="lists-people" />;
  const text = `${label}: ${names.join(", ")}`;
  return (
    <span className="lists-people" role="img" aria-label={text} title={text}>
      {names.slice(0, SHOWN).map((name) => (
        <span key={name} data-tone={personTone(name)}>
          {[...name][0]?.toUpperCase()}
        </span>
      ))}
      {names.length > SHOWN && <span data-more>+{names.length - SHOWN}</span>}
    </span>
  );
}
