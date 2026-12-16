import type { AppLanguage } from "../../utils/mediaLanguage";
import { formInputStandard } from "../../lib/formStyles";
import { MAX_WISH_NOTE, type Peticion, type PeticionQuality, type PeticionWish } from "./types";

const LAST_QUALITY_KEY = "boxteam.peticiones.quality";

const QUALITIES: { id: PeticionQuality; name: string; detail: string }[] = [
  { id: "hd", name: "HD", detail: "1080p" },
  { id: "uhd", name: "UHD", detail: "2160p" },
];

/** What the form starts with: the vote already there, or else the quality
 *  chosen last time and no note. */
export function initialWish(r: Peticion | null): PeticionWish {
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_QUALITY_KEY);
  } catch {
    /* storage off */
  }
  return {
    quality: (r?.voted_by_me && r.my_quality) || (last === "uhd" ? "uhd" : "hd"),
    note: (r?.voted_by_me && r.my_note) || "",
  };
}

export function rememberQuality(q: PeticionQuality): void {
  try {
    localStorage.setItem(LAST_QUALITY_KEY, q);
  } catch {
    /* storage off */
  }
}

/** Whether saving `wish` would change the vote already on `r`. */
export function wishChanged(r: Peticion, wish: PeticionWish): boolean {
  return wish.quality !== r.my_quality || wish.note.trim() !== (r.my_note ?? "");
}

interface WishFieldsProps {
  language: AppLanguage;
  value: PeticionWish;
  onChange: (wish: PeticionWish) => void;
}

/** Quality (HD or UHD) and an optional note for the owner and admins. */
export default function WishFields({ language, value, onChange }: WishFieldsProps) {
  const es = language === "es";
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span id="peticion-quality" style={labelStyle}>
          {es ? "Calidad" : "Quality"}
        </span>
        <div role="radiogroup" aria-labelledby="peticion-quality" style={{ display: "flex", gap: 8 }}>
          {QUALITIES.map((q) => {
            const on = value.quality === q.id;
            return (
              <button
                key={q.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange({ ...value, quality: q.id })}
                style={{
                  flex: 1,
                  display: "flex",
                  alignItems: "baseline",
                  justifyContent: "center",
                  gap: 7,
                  padding: "10px 12px",
                  borderRadius: "var(--radius)",
                  border: `1px solid ${on ? "var(--color-primary)" : "var(--color-border)"}`,
                  background: on
                    ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                    : "var(--color-surface-2)",
                  color: "var(--color-text)",
                  fontFamily: "inherit",
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                  transition: "background 0.15s ease, border-color 0.15s ease",
                }}
              >
                {q.name}
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-muted)" }}>{q.detail}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <label htmlFor="peticion-wish-note" style={labelStyle}>
          {es ? "Nota (opcional)" : "Note (optional)"}
        </label>
        <textarea
          id="peticion-wish-note"
          value={value.note}
          maxLength={MAX_WISH_NOTE}
          rows={2}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          placeholder={es ? "Por ejemplo: en castellano, por favor" : "For example: in Spanish, please"}
          style={{ ...formInputStandard, width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "inherit" }}
        />
        <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
          {es ? "Solo la ven el owner y los admins." : "Only the owner and admins see it."}
        </span>
      </div>
    </>
  );
}

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};
