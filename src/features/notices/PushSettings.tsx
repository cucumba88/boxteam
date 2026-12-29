import { useEffect, useRef } from "react";
import Toggle from "../../components/Toggle";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { PushState, PushTopicName } from "./push";
import SettingRow from "./SettingRow";
import { usePush } from "./usePush";

const TOPICS: Record<PushTopicName, { es: [string, string]; en: [string, string] }> = {
  requests: {
    es: ["Petición cumplida", "Cuando suben algo que pediste o votaste."],
    en: ["Request fulfilled", "When something you asked or voted for is uploaded."],
  },
  followed: {
    es: ["Novedades de Seguimiento", "Episodios y versiones nuevas de lo que sigues."],
    en: ["News in your watchlist", "New episodes and versions of what you follow."],
  },
  downloads: {
    es: ["Descarga terminada", "Una sola por título: si bajas una temporada, llega al acabar."],
    en: ["Download finished", "One per title: for a season, it comes when it ends."],
  },
  download_errors: {
    es: ["Descarga fallida", "Cuando una descarga no puede seguir sola."],
    en: ["Download failed", "When a download can't go on by itself."],
  },
};

function stateText(state: PushState | null, es: boolean): string {
  switch (state) {
    case "install":
      return es
        ? "En iPhone y iPad hace falta tener BoxTeam en la pantalla de inicio: en Safari, toca Compartir → «Añadir a pantalla de inicio», ábrela desde ahí y vuelve aquí."
        : "On iPhone and iPad BoxTeam has to be on the home screen: in Safari, tap Share → “Add to Home Screen”, open it from there and come back here.";
    case "insecure":
      return es
        ? "Solo funcionan si abres BoxTeam con una dirección https://."
        : "They only work if you open BoxTeam at an https:// address.";
    case "unsupported":
      return es ? "Este navegador no admite notificaciones push." : "This browser doesn't support push notifications.";
    case "blocked":
      return es
        ? "Están bloqueadas para BoxTeam. Permítelas en los ajustes de notificaciones del dispositivo o del navegador y vuelve aquí."
        : "They are blocked for BoxTeam. Allow them in the notification settings of the device or browser and come back here.";
    default:
      return es
        ? "Te llegan aunque BoxTeam esté cerrada. Actívalas en cada dispositivo donde las quieras."
        : "They reach you even with BoxTeam closed. Switch them on in each device where you want them.";
  }
}

interface PushSettingsProps {
  language: AppLanguage;
  /** Types off in the bell and in Telegram: what is on here depends on them. */
  depends: string;
  /** Switching one on may bring its type back to the bell or take it from Telegram. */
  onTopicChanged: () => void;
}

/** Settings → Avisos → push on this device, with a switch for each type. */
export default function PushSettings({ language, depends, onTopicChanged }: PushSettingsProps) {
  const es = language === "es";
  const { state, topics, busy, error, setOn, setTopic, reload } = usePush(language);

  const known = useRef(depends);
  useEffect(() => {
    if (known.current === depends) return;
    known.current = depends;
    reload();
  }, [depends, reload]);

  const telegramText = (topic: PushTopicName, on: boolean) => {
    if (topic === "downloads") {
      return es ? "Te llega por Telegram. Si la activas aquí, dejará de llegarte allí." : "It reaches you on Telegram. Switch it on here and it stops there.";
    }
    return on
      ? es ? "El bot de Telegram también te avisa." : "The Telegram bot tells you too."
      : es ? "Ya te avisa el bot de Telegram. Si la activas, te llegará por los dos." : "The Telegram bot already tells you. Switch it on to get both.";
  };

  return (
    <>
      <SettingRow title={es ? "Notificaciones en este dispositivo" : "Notifications on this device"} text={stateText(state, es)}>
        <Toggle
          label={es ? "Notificaciones en este dispositivo" : "Notifications on this device"}
          checked={state === "on"}
          disabled={busy || (state !== "on" && state !== "off")}
          onChange={(on) => void setOn(on)}
        />
      </SettingRow>
      {state === "on" && (
        <div style={{ display: "grid", gap: 14, paddingLeft: 14, borderLeft: "2px solid var(--color-border)" }}>
          {topics.map(({ topic, on, telegram }) => {
            const [title, text] = es ? TOPICS[topic].es : TOPICS[topic].en;
            return (
              <SettingRow key={topic} title={title} text={telegram ? telegramText(topic, on) : text}>
                <Toggle
                  label={`${es ? "Notificación" : "Notification"}: ${title}`}
                  checked={on}
                  onChange={(next) => void setTopic(topic, next).then(onTopicChanged)}
                />
              </SettingRow>
            );
          })}
        </div>
      )}
      {error && <span role="alert" style={{ fontSize: 12, color: "var(--color-danger)" }}>{error}</span>}
    </>
  );
}
