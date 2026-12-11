import { useEffect, useState } from "react";
import Button from "../../components/ui/Button";
import { formSelectStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { ProfileEditor, emptyForm, formToParams, type ProfileFormState } from "../watchlist/ProfileEditor";
import { useQualityProfiles } from "../watchlist/useQualityProfiles";
import { pickProfile, savedAutodlProfile } from "./autodl";
import { errorMessage } from "./types";

interface AutodlProfileFieldProps {
  language: AppLanguage;
  /** Chosen profile; null until one exists. */
  value: number | null;
  onChange: (id: number | null) => void;
  /** Preselect this profile instead of the remembered one. */
  initial?: number | null;
}

/** Quality profile for an auto-download. With no profile yet it opens the
 *  same "create your first profile" form as Seguimiento, and the request
 *  can't be marked until one exists. */
export default function AutodlProfileField({ language, value, onChange, initial }: AutodlProfileFieldProps) {
  const es = language === "es";
  const { profiles, loading, createProfile } = useQualityProfiles();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<ProfileFormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Preselect once the profiles are in (or the chosen one was removed).
  useEffect(() => {
    if (loading) return;
    const ids = profiles.map((p) => p.id);
    if (value != null && ids.includes(value)) return;
    onChange(pickProfile(ids, initial ?? savedAutodlProfile()));
  }, [loading, profiles, value, initial, onChange]);

  if (loading) {
    return <span style={muted}>{es ? "Cargando perfiles…" : "Loading profiles…"}</span>;
  }

  const create = async () => {
    if (!form.name.trim()) {
      setError(t(language, "watchlist.newProfileNameRequired"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const created = await createProfile(formToParams(form));
      onChange(created.id);
      setCreating(false);
      setForm(emptyForm());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (creating || profiles.length === 0) {
    return (
      <div
        role="group"
        aria-label={es ? "Nuevo perfil de calidad" : "New quality profile"}
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <div>
          <div style={{ fontSize: 14, fontWeight: 650, color: "var(--color-text)" }}>
            {profiles.length === 0 ? t(language, "watchlist.createFirstProfile") : t(language, "watchlist.newProfile")}
          </div>
          <p style={{ ...muted, margin: "4px 0 0" }}>
            {profiles.length === 0
              ? es
                ? "Para descargar sola hace falta saber qué calidad prefieres. Lo creas una vez y sirve también para Seguimiento."
                : "To download by itself it needs to know which quality you prefer. You create it once and Seguimiento uses it too."
              : t(language, "watchlist.newProfileHint")}
          </p>
        </div>
        <ProfileEditor form={form} onChange={setForm} language={language} />
        {error && <div style={{ color: "var(--color-danger)", fontSize: 13 }}>{error}</div>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          {profiles.length > 0 && (
            <Button variant="ghost" onClick={() => setCreating(false)}>
              {t(language, "watchlist.useExistingProfile")}
            </Button>
          )}
          <Button variant="secondary" disabled={saving || !form.name.trim()} onClick={() => void create()}>
            {saving ? (es ? "Creando…" : "Creating…") : es ? "Crear perfil" : "Create profile"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <label htmlFor="peticion-autodl-profile" style={labelStyle}>
          {t(language, "watchlist.qualityProfile")}
        </label>
        <button type="button" onClick={() => setCreating(true)} style={linkBtn}>
          + {t(language, "watchlist.newProfile")}
        </button>
      </div>
      <select
        id="peticion-autodl-profile"
        value={value ?? ""}
        onChange={(e) => onChange(Number(e.target.value))}
        style={formSelectStandard}
      >
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}

const muted: React.CSSProperties = { fontSize: 13, color: "var(--color-text-muted)", lineHeight: 1.5 };

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};

const linkBtn: React.CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  color: "var(--color-primary)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
};
