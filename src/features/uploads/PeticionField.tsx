import Toggle from "../../components/Toggle";
import { formSelectCompact } from "../../lib/formStyles";
import type { Peticion } from "../peticiones/types";
import { peticionLabel, whoAsked, type PeticionHold } from "./peticionMatch";
import type { PeticionMarkState } from "./usePeticionMark";

function holdText(request: Peticion, hold: PeticionHold): string {
  const who = whoAsked(request);
  const Who = who.charAt(0).toUpperCase() + who.slice(1);
  switch (hold.kind) {
    case "quality":
      return `${Who}, pero en 4K: la petición seguirá abierta. Actívalo si quieres avisar igualmente.`;
    case "missing":
      return `Piden la temporada ${request.season} entera y ${
        hold.count === 1 ? "aún falta 1 episodio" : `aún faltan ${hold.count} episodios`
      }. Se marcará solo cuando esté completa.`;
    case "unknown":
      return `Piden la temporada ${request.season} entera. Actívalo si con este episodio queda completa.`;
  }
}

/** «Es de una petición»: detected from the open requests, or by hand. */
export default function PeticionField({ state }: { state: PeticionMarkState }) {
  const { requests, detected, checking, hold, checked, setChecked, picked, setPicked } =
    state;
  let help = "Actívalo si alguien lo había pedido: el bot avisará en Telegram.";
  if (detected) {
    const who = whoAsked(detected);
    help = checking
      ? "Comprobando qué episodios faltan…"
      : hold
        ? holdText(detected, hold)
        : `${who.charAt(0).toUpperCase()}${who.slice(1)}. Al terminar, el bot avisará en Telegram.`;
  } else if (checked) {
    help =
      requests.length > 0
        ? "Elige cuál, o déjalo sin concretar y el aviso saldrá sin nombres."
        : "El aviso saldrá sin nombres.";
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <div>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              color: "var(--color-text)",
            }}
          >
            Es de una petición
            {detected && (
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: "18px",
                  padding: "0 8px",
                  borderRadius: "var(--radius-full)",
                  color: "var(--color-text)",
                  background:
                    "color-mix(in srgb, var(--color-info) 28%, transparent)",
                }}
              >
                Detectada
              </span>
            )}
          </div>
          <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
            {help}
          </div>
        </div>
        <Toggle
          label="Es de una petición"
          checked={checked}
          onChange={setChecked}
        />
      </div>
      {checked && !detected && requests.length > 0 && (
        <select
          aria-label="Petición"
          value={picked ?? ""}
          onChange={(e) =>
            setPicked(e.target.value ? Number(e.target.value) : null)
          }
          style={formSelectCompact}
        >
          <option value="">Sin concretar</option>
          {requests.map((r) => (
            <option key={r.id} value={r.id}>
              {peticionLabel(r)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
