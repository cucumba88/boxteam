import { useId, useState } from "react";
import { ExternalLink, LogOut } from "lucide-react";
import { openExternal } from "../../components/ApiKeysGuideLink";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import { formSelectStandard } from "../../lib/formStyles";
import { isTauri } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useFtpAccounts } from "../accounts/accountsStore";
import AutodlProfileField from "../peticiones/AutodlProfileField";
import { usePeticionesLinks } from "../peticiones/usePeticionesAccount";
import type { PlexMode, PlexOptions } from "./types";
import { usePlexAccount } from "./usePlex";
import "./plex.css";

const MODES: { id: PlexMode; es: [string, string]; en: [string, string] }[] = [
  {
    id: "ask",
    es: ["Preguntarme", "Cada título nuevo aparece en Seguimiento y eliges tú."],
    en: ["Ask me", "Each new title shows up in the Watchlist tab and you choose."],
  },
  {
    id: "auto",
    es: ["Automático", "Si ya está en BoxTeam, se sigue. Si no, se pide o se vota. Te avisamos de cada cosa."],
    en: ["Automatic", "If BoxTeam has it, it gets followed. If not, it gets requested or voted. You hear about each one."],
  },
];

/** Settings → Conexión → Tu lista de Plex: connect your own account and
 *  choose what happens with what you add to its list. */
export default function PlexAccount({ language }: { language: AppLanguage }) {
  const es = language === "es";
  const id = useId();
  const plex = usePlexAccount(
    es ? "El enlace de Plex ha caducado. Vuelve a pulsar el botón." : "The Plex link expired. Press the button again.",
  );
  const { connected } = usePeticionesLinks();
  const ftps = useFtpAccounts().filter((a) => connected.includes(a.id));
  const status = plex.status;
  // What was just chosen, until it is saved. On without a profile waits for
  // the first one to be created.
  const [chosen, setChosen] = useState<{ on: boolean; profile: number | null } | null>(null);

  const connect = async () => {
    // The browser only lets a tab open during the click, before the address is known.
    const tab = isTauri() ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    const url = await plex.connect();
    if (tab && url) tab.location.href = url;
    else if (tab) tab.close();
    else if (url && isTauri()) openExternal(url);
  };

  if (!status) return null;

  if (plex.login) {
    const url = plex.login.url;
    return (
      <div className="plex-account">
        <span className="plex-text" role="status">
          {es
            ? "Entra en la página de Plex que se ha abierto. Al terminar, esto cambia solo."
            : "Sign in on the Plex page that opened. When you finish, this changes by itself."}
        </span>
        <div className="plex-row">
          <Button icon={ExternalLink} onClick={() => openExternal(url)}>
            {es ? "Abrir Plex otra vez" : "Open Plex again"}
          </Button>
          <Button variant="ghost" onClick={plex.cancel}>
            {es ? "Cancelar" : "Cancel"}
          </Button>
        </div>
      </div>
    );
  }

  if (!status.connected || status.ended) {
    return (
      <div className="plex-account">
        {status.ended && (
          <span className="plex-text">
            {es
              ? "Tu sesión de Plex ha terminado. Vuelve a conectar y seguimos donde estaba."
              : "Your Plex session ended. Connect again and it goes on where it was."}
          </span>
        )}
        <div className="plex-row">
          <Button variant="primary" icon={ExternalLink} disabled={plex.busy} onClick={() => void connect()}>
            {es ? "Conectar con Plex" : "Connect with Plex"}
          </Button>
          {status.ended && (
            <Button variant="ghost" disabled={plex.busy} onClick={() => void plex.disconnect()}>
              {es ? "Desconectar" : "Disconnect"}
            </Button>
          )}
        </div>
        <span className="plex-sub">
          {es
            ? "Entras en la web de Plex. BoxTeam guarda la sesión, no tu contraseña, y solo lee tu lista."
            : "You sign in on Plex's site. BoxTeam keeps the session, not your password, and only reads your list."}
        </span>
        {plex.error && <span role="alert" className="plex-error">{plex.error}</span>}
      </div>
    );
  }

  const save = (change: Partial<PlexOptions>) =>
    plex.setOptions({ mode: status.mode, accountId: status.account_id, quality: status.quality, ...change });

  const download = chosen ?? { on: status.auto_download ?? false, profile: status.profile_id ?? null };
  const setDownload = async (on: boolean, profile: number | null) => {
    setChosen({ on, profile });
    if (on && profile == null) return;
    if (!(await save({ autoDownload: on, profileId: profile ?? undefined }))) setChosen(null);
  };

  return (
    <div className="plex-account">
      <div className="plex-row">
        <span className="plex-text">
          {es ? "Conectado como " : "Signed in as "}
          <strong>{status.username}</strong>
        </span>
        <div style={{ flex: 1 }} />
        <Button variant="ghost" icon={LogOut} disabled={plex.busy} onClick={() => void plex.disconnect()}>
          {es ? "Desconectar" : "Disconnect"}
        </Button>
      </div>

      <div role="radiogroup" aria-labelledby={`${id}-mode`} className="plex-account">
        <span id={`${id}-mode`} className="plex-label">
          {es ? "Cuando añades algo a tu lista" : "When you add something to your list"}
        </span>
        <div className="plex-modes">
          {MODES.map((m) => {
            const [name, text] = es ? m.es : m.en;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={status.mode === m.id}
                disabled={plex.busy}
                className="plex-mode"
                onClick={() => void save({ mode: m.id })}
              >
                <strong>{name}</strong>
                <span className="plex-sub">{text}</span>
              </button>
            );
          })}
        </div>
      </div>

      {status.mode === "auto" &&
        (connected.length === 0 ? (
          <span className="plex-sub">
            {es
              ? "No tienes peticiones conectadas: lo que no esté en BoxTeam te lo dejamos en Seguimiento."
              : "You have no requests connected: what BoxTeam doesn't have is left for you in the Watchlist tab."}
          </span>
        ) : (
          <div className="plex-modes">
            {ftps.length > 1 && (
              <div className="plex-field">
                <label htmlFor={`${id}-ftp`} className="plex-label">
                  {es ? "Pedir en" : "Ask in"}
                </label>
                <select
                  id={`${id}-ftp`}
                  style={formSelectStandard}
                  value={ftps.some((a) => a.id === status.account_id) ? String(status.account_id) : String(ftps[0].id)}
                  onChange={(e) => void save({ accountId: Number(e.target.value) })}
                >
                  {ftps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="plex-field">
              <label htmlFor={`${id}-quality`} className="plex-label">
                {es ? "Calidad que pide" : "Quality to ask for"}
              </label>
              <select
                id={`${id}-quality`}
                style={formSelectStandard}
                value={status.quality}
                onChange={(e) => void save({ quality: e.target.value === "uhd" ? "uhd" : "hd" })}
              >
                <option value="hd">HD (1080p)</option>
                <option value="uhd">UHD (2160p)</option>
              </select>
            </div>
          </div>
        ))}

      {status.mode === "auto" && (
        <div className="plex-download">
          <div className="plex-switch">
            <div style={{ minWidth: 0 }}>
              <div className="plex-text">
                <strong>{es ? "Descargar automáticamente" : "Download automatically"}</strong>
              </div>
              <div className="plex-sub">
                {es
                  ? "Lo que añadas a partir de ahora se descarga al momento si está en BoxTeam, o cuando lo suban si se ha pedido. De una serie que ya está, solo la última temporada."
                  : "What you add from now on downloads right away if BoxTeam has it, or once it's uploaded if it was requested. Of a series that's already there, only the latest season."}
              </div>
            </div>
            <Toggle
              label={es ? "Descargar automáticamente" : "Download automatically"}
              checked={download.on}
              onChange={(on) => void setDownload(on, download.profile)}
            />
          </div>
          {download.on && (
            <AutodlProfileField
              language={language}
              value={download.profile}
              onChange={(profile) => void setDownload(true, profile)}
            />
          )}
        </div>
      )}

      <span className="plex-sub">
        {es
          ? "Miramos tu lista cada 5 minutos con BoxTeam abierto. Quitar algo en Plex no quita la petición ni el seguimiento."
          : "We check your list every 5 minutes while BoxTeam is open. Removing something in Plex doesn't remove the request or stop following it."}
      </span>
      {plex.error && <span role="alert" className="plex-error">{plex.error}</span>}
    </div>
  );
}
