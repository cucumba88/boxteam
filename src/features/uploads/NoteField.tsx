import { useId } from "react";
import { formInputCompact } from "../../lib/formStyles";

/** Same limit as `NOTE_MAX_CHARS` in `uploads.rs`. */
const MAX_UPLOAD_NOTE = 300;

interface NoteFieldProps {
  value: string;
  onChange: (text: string) => void;
}

/** Free text that goes inside the upload's own Telegram announcement. */
export default function NoteField({ value, onChange }: NoteFieldProps) {
  const id = useId();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label htmlFor={id} style={{ fontSize: 13, color: "var(--color-text)" }}>
        Nota para el aviso (opcional)
      </label>
      <textarea
        id={id}
        value={value}
        maxLength={MAX_UPLOAD_NOTE}
        rows={2}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Por ejemplo: en Peticiones durante 1 semana"
        aria-describedby={`${id}-help`}
        style={{ ...formInputCompact, resize: "vertical", fontFamily: "inherit" }}
      />
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 10,
          fontSize: 12,
          color: "var(--color-text-muted)",
        }}
      >
        <span id={`${id}-help`}>
          Va dentro del aviso de Telegram de esta subida o, si es de una
          petición, en el de «Petición cumplida».
        </span>
        {value.length > 0 && (
          <span style={{ flexShrink: 0 }}>
            {value.length}/{MAX_UPLOAD_NOTE}
          </span>
        )}
      </div>
    </div>
  );
}
