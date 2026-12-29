import Toggle from "../../components/Toggle";
import { isTauri } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useIsHouseholdAdmin } from "../peticiones/household";
import { isStaffRole } from "../peticiones/types";
import { usePeticionesLinks } from "../peticiones/usePeticionesAccount";
import { usePlexStatus } from "../plex/usePlex";
import PushSettings from "./PushSettings";
import SettingRow from "./SettingRow";
import type { NoticeTopic } from "./types";
import { useNoticeTopics } from "./useNotices";

interface Row {
  topic: NoticeTopic;
  es: [string, string];
  en: [string, string];
  staffOnly?: boolean;
  /** Admins of this install, not of the request server. */
  adminOnly?: boolean;
  plexOnly?: boolean;
}

const ROWS: Row[] = [
  {
    topic: "requests",
    es: ["Mis peticiones", "Aceptadas, subidas, rechazadas o con una nota nueva. También las que has votado."],
    en: ["My requests", "Accepted, uploaded, rejected or with a new note. Also the ones you voted for."],
  },
  {
    topic: "new_requests",
    es: ["Peticiones nuevas", "Cuando alguien del grupo pide un título. Solo para owner y admins."],
    en: ["New requests", "When someone in the group asks for a title. Owner and admins only."],
    staffOnly: true,
  },
  {
    topic: "approvals",
    es: ["Peticiones por aprobar", "Cuando un usuario tuyo quiere pedir un título y necesita tu aprobación."],
    en: ["Requests to approve", "When one of your users wants to request a title and needs your approval."],
    adminOnly: true,
  },
  {
    topic: "followed",
    es: ["Seguimiento", "Episodios nuevos y versiones nuevas de los títulos que sigues."],
    en: ["Watchlist", "New episodes and new versions of the titles you follow."],
  },
  {
    topic: "downloads",
    es: ["Descargas terminadas", "Las que lanzas tú y las automáticas."],
    en: ["Finished downloads", "The ones you start and the automatic ones."],
  },
  {
    topic: "download_errors",
    es: ["Descargas fallidas", "Cuando una descarga se queda a medias y no puede seguir sola."],
    en: ["Failed downloads", "When a download stops halfway and can't go on by itself."],
  },
  {
    topic: "plex",
    es: ["Tu lista de Plex", "Títulos nuevos en tu lista y lo que hacemos con ellos en automático."],
    en: ["Your Plex watchlist", "New titles in your list and what the automatic mode does with them."],
    plexOnly: true,
  },
];

interface NoticeSettingsProps {
  language: AppLanguage;
  /** Their own bot tells them their downloads. */
  telegramDownloads: boolean;
  /** A push switch may have taken the downloads from that bot. */
  onTelegramChanged: () => void;
}

/** Settings → Avisos → Avisos en la app: push on this device, and each type of
 *  notice on or off, saved at once. */
export default function NoticeSettings({ language, telegramDownloads, onTelegramChanged }: NoticeSettingsProps) {
  const es = language === "es";
  const { off, error, saved, setTopic, reload } = useNoticeTopics();
  const { links } = usePeticionesLinks();
  const staff = links.some((l) => l.connected && isStaffRole(l.role));
  const admin = useIsHouseholdAdmin();
  const plex = usePlexStatus();
  const rows = ROWS.filter((r) => (!r.staffOnly || staff) && (!r.adminOnly || admin) && (!r.plexOnly || plex?.connected));

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {!isTauri() && (
        <>
          <PushSettings
            language={language}
            depends={`${saved}|${telegramDownloads}`}
            onTopicChanged={() => {
              reload();
              onTelegramChanged();
            }}
          />
          <span style={{ paddingTop: 12, borderTop: "1px solid var(--color-border)", fontSize: 12, color: "var(--color-text-muted)" }}>
            {es ? "Qué llega a la campana" : "What reaches the bell"}
          </span>
        </>
      )}
      {rows.map((row) => {
        const [title, text] = es ? row.es : row.en;
        return (
          <SettingRow key={row.topic} title={title} text={text}>
            <Toggle
              label={title}
              checked={off != null && !off.includes(row.topic)}
              disabled={off == null}
              onChange={(on) => void setTopic(row.topic, on)}
            />
          </SettingRow>
        );
      })}
      {error && <span role="alert" style={{ fontSize: 12, color: "var(--color-danger)" }}>{error}</span>}
    </div>
  );
}
