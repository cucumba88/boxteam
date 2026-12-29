import { useKeptState } from "../../hooks/useScrollMemory";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BarChart3 } from "lucide-react";
import { pushToast } from "../../components/Toaster";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import { errorMessage } from "../peticiones/types";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { MonthChart } from "./Charts";
import { downloadFigures, Figures, Habits, Poster, Rail, type CoverTitle } from "./Cover";
import { formatWait, monthsOf, peopleCount, periodName, uploadedIn, type MemberStats, type StatsTitle, type UploadedTitle } from "./types";
import { missing, periodBefore, waits } from "./useful";
import { Fold, Missing, WaitCard, type OpenTitle } from "./UsefulCards";
import { useStatsShare } from "./useStats";

type SaveNamed = (named: boolean) => Promise<void>;

function useSaveNamed(save: SaveNamed, es: boolean) {
  const [busy, setBusy] = useState(false);
  const choose = async (named: boolean) => {
    setBusy(true);
    try {
      await save(named);
    } catch (e) {
      pushToast({ kind: "error", title: es ? "No se ha podido guardar" : "Could not save it", subject: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, choose };
}

/** Asked once per group; until then nobody sees their name. */
export function NamedQuestion({ group, save, es }: { group?: string; save: SaveNamed; es: boolean }) {
  const { busy, choose } = useSaveNamed(save, es);
  return (
    <section className="stats-card stats-ask" aria-label={es ? "Estadísticas del grupo" : "Group statistics"}>
      <strong>
        {es ? "¿Quieres aparecer con tu nombre en las estadísticas del grupo?" : "Do you want to appear by name in the group's statistics?"}
        {group && ` (${group})`}
      </strong>
      <p>
        {es
          ? "Si dices que sí, los demás verán cuántas peticiones y votos llevas, nunca qué descargas. Si no, solo cuentas en los totales, sin nombre."
          : "If you say yes, the others see how many requests and votes you have, never what you download. If not, you only count in the totals, without a name."}
      </p>
      <div className="stats-ask-row">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void choose(true)}>
          {es ? "Sí, con mi nombre" : "Yes, with my name"}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void choose(false)}>
          {es ? "No, solo en los totales" : "No, only in the totals"}
        </Button>
      </div>
    </section>
  );
}

interface GroupViewProps {
  stats: MemberStats;
  /** "2026-12" or "2026". */
  period: string;
  save: SaveNamed;
  language: AppLanguage;
  /** What this person can download and has already; null while unknown. */
  library: Set<string> | null;
  downloaded: Map<string, number> | null;
  have: Set<string>;
  /** Requests still to be voted. */
  vote: ReactNode;
  /** Open on the switch of the totals. */
  showShare: boolean;
  onShareShown: () => void;
  onOpenTitle: OpenTitle;
}

export default function GroupView({ stats, period, save, language, library, downloaded, have, vote, showShare, onShareShown, onOpenTitle }: GroupViewProps) {
  const es = language === "es";
  const { group, named, downloads } = stats;
  const { busy, choose } = useSaveNamed(save, es);
  const year = Number(period.slice(0, 4));
  const byMonth = new Map(group.months.map((m) => [m.month, m]));
  const months = monthsOf(year).map((m) => byMonth.get(m));
  const inPeriod = group.months.filter((m) => m.month.startsWith(period));
  const asked = inPeriod.reduce((n, m) => n + m.requested, 0);
  const now = Date.now() / 1000;
  const ups = group.uploaded ? uploadedIn(period, group.uploaded) : null;
  // The list is in this computer's time, the months in UTC: the same count as the posters.
  const uploaded = ups ? ups.length : inPeriod.reduce((n, m) => n + m.uploaded, 0);
  const took = useMemo(() => (group.uploaded ? waits(group.uploaded) : null), [group.uploaded]);
  const open = (t: { tmdb_id: number; media_type: string }) => () => onOpenTitle(t.tmdb_id, t.media_type === "tv" ? "tv" : "movie");
  const figures = downloads?.[period];
  const p = figures?.enough ? figures : null;
  const top: CoverTitle[] = (p?.top ?? []).map((t) => ({
    key: `${t.media_type}:${t.tmdb_id}`,
    title: t.title,
    poster: t.poster_path,
    detail: peopleCount(t.people, es),
    open: open(t),
  }));
  return (
    <>
      {!p ? (
        <NoDownloads totals={downloads != null} period={period} es={es} />
      ) : p.top.length === 0 ? (
        <p className="stats-muted">
          {es ? "Todavía no hay ningún título que puedan verse sin saber de quién es." : "No title can be shown yet without telling whose it is."}
        </p>
      ) : (
        library && downloaded && <Missing titles={missing(p.top, library, downloaded, have)} language={language} onOpenTitle={onOpenTitle} />
      )}
      <Figures
        figures={[
          ...(p ? downloadFigures(period, p, downloads?.[periodBefore(period)], es) : []),
          { value: String(uploaded), label: es ? "peticiones subidas" : "requests uploaded" },
          { value: String(asked), label: es ? "peticiones nuevas" : "new requests" },
        ]}
      />
      <div className="stats-pair">
        {group.uploaded && <WaitCard waits={took} es={es} />}
        {vote}
      </div>
      <Fold
        title={es ? "Curiosidades" : "Curiosities"}
        hint={es ? "Lo más descargado, géneros, horas, calidad y lo que se ha subido" : "Most downloaded, genres, hours, quality and what was uploaded"}
      >
        {top.length > 0 && (
          <section className="stats-block">
            <h3>{es ? "Lo más descargado" : "Most downloaded"}</h3>
            <Rail label={es ? "Lo más descargado" : "Most downloaded"} titles={top} from={1} />
          </section>
        )}
        {p && <Habits period={p} mine={false} language={language} />}
        {ups && ups.length > 0 && (
          <UploadedGrid title={es ? `Subido en ${periodName(period, es)}` : `Uploaded in ${periodName(period, es)}`} titles={ups} es={es} open={open} />
        )}
        {months.some((m) => m && m.requested + m.uploaded > 0) && (
          <MonthChart
            title={es ? `Peticiones y subidas en ${year}` : `Requests and uploads in ${year}`}
            es={es}
            series={[
              { label: es ? "Pedidas" : "Requested", values: months.map((m) => m?.requested ?? 0) },
              { label: es ? "Subidas" : "Uploaded", values: months.map((m) => m?.uploaded ?? 0) },
            ]}
          />
        )}
        <div className="stats-pair">
          <TitleList
            title={es ? "Lo más votado" : "Most voted"}
            titles={group.most_voted}
            es={es}
            open={open}
            detail={(t) => (es ? `${t.votes} votos` : `${t.votes} votes`)}
            empty={es ? "Nada con más de un voto todavía." : "Nothing with more than one vote yet."}
          />
          <TitleList
            title={es ? "Lo que más lleva esperando" : "Waiting the longest"}
            titles={group.longest_waiting}
            es={es}
            open={open}
            detail={(t) => formatWait(Math.max(0, now - t.created_at), es)}
            empty={es ? "No hay nada pendiente." : "Nothing is waiting."}
          />
        </div>
      </Fold>
      <Fold
        title={es ? "Quién participa" : "Who takes part"}
        hint={es ? "Peticiones y votos de quien ha elegido salir con su nombre" : "Requests and votes of those who chose to appear by name"}
      >
        <section className="stats-card" aria-label={es ? "Quién participa" : "Who takes part"}>
          {group.members.length === 0 ? (
            <span className="stats-muted">{es ? "Nadie ha elegido aparecer con su nombre todavía." : "Nobody has chosen to appear by name yet."}</span>
          ) : (
            <div className="stats-table">
              <table>
                <thead>
                  <tr>
                    <th>{es ? "Nombre" : "Name"}</th>
                    <th>{es ? "Pedidas" : "Requested"}</th>
                    <th>{es ? "Subidas" : "Uploaded"}</th>
                    <th>{es ? "Votos a otras" : "Votes for others"}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.members.map((m) => (
                    <tr key={m.username}>
                      <td>{m.username}</td>
                      <td>{m.requested}</td>
                      <td>{m.uploaded}</td>
                      <td>{m.votes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {named != null && (
            <div className="stats-named">
              <span>{es ? "Aparecer con mi nombre" : "Appear with my name"}</span>
              <Toggle checked={named} disabled={busy} onChange={(on) => void choose(on)} label={es ? "Aparecer con mi nombre" : "Appear with my name"} />
            </div>
          )}
        </section>
      </Fold>
      {downloads && (
        <Fold
          title={es ? "Privacidad" : "Privacy"}
          hint={es ? "Qué se envía de tus descargas, y cómo dejar de sumar" : "What is sent about your downloads, and how to stop adding"}
          open={showShare}
        >
          <ShareCard es={es} shown={showShare} onShown={onShareShown} />
        </Fold>
      )}
    </>
  );
}

/** No totals of downloads for that period, and why. */
function NoDownloads({ totals, period, es }: { totals: boolean; period: string; es: boolean }) {
  const [title, body] = !totals
    ? es
      ? ["Lo más descargado llegará pronto", "Saldrá cuando se actualice el servidor de peticiones de este grupo."]
      : ["Most downloaded is coming", "It will show up once this group's request server is updated."]
    : es
      ? [
          `Aún no hay descargas suficientes de ${periodName(period, es)}`,
          "Saldrán cuando al menos dos personas hayan descargado algo con esta versión de BoxTeam o una posterior.",
        ]
      : [
          `Not enough downloads in ${periodName(period, es)} yet`,
          "They show up once at least two people have downloaded something with this version of BoxTeam or a later one.",
        ];
  return (
    <section className="stats-card stats-soon">
      <BarChart3 size={22} aria-hidden="true" />
      <strong>{title}</strong>
      <p className="stats-muted">{body}</p>
    </section>
  );
}

/** Adding my downloads to the group's totals, on or off. */
function ShareCard({ es, shown, onShown }: { es: boolean; shown: boolean; onShown: () => void }) {
  const { share, setShare } = useStatsShare();
  const { busy, choose } = useSaveNamed(setShare, es);
  const card = useRef<HTMLElement | null>(null);
  const ready = share != null;
  useEffect(() => {
    if (!shown || !ready) return;
    card.current?.scrollIntoView({ block: "center" });
    card.current?.focus({ preventScroll: true });
    onShown();
  }, [shown, ready, onShown]);
  if (share == null) return null;
  const title = es ? "Sumar mis descargas a los totales del grupo" : "Add my downloads to the group's totals";
  return (
    <section ref={card} tabIndex={-1} className="stats-card stats-share" aria-label={title}>
      <div className="stats-named">
        <strong>{title}</strong>
        <Toggle checked={share} disabled={busy} onChange={(on) => void choose(on)} label={title} />
      </div>
      <p className="stats-muted">
        {es
          ? "Se envía el título, el tamaño, la calidad y el día y la hora aproximada de cada descarga nueva. El servidor de tu grupo solo guarda sumas: ni quién eres ni tu IP. Un título sale cuando lo han descargado dos personas, o una si participan tres o más, y nunca con quién. De lo que se sube también se ve cuánta gente lo ha descargado, con la misma regla: con menos de tres no se dice si ha sido una o ninguna. Si lo desactivas, dejas de sumar, pero lo ya sumado no se puede quitar porque no sabemos cuál es tuyo."
          : "We send the title, size, quality, and the day and approximate time of each new download. Your group's server only keeps sums: not who you are nor your IP. A title shows up once two people have downloaded it, or one when three or more take part, and never with who. Uploads also say how many people downloaded them, by the same rule: with fewer than three taking part, nobody is told whether it was one or none. If you switch it off you stop adding, but what was already added can't be taken out because we don't know which is yours."}
      </p>
    </section>
  );
}

/** Posters of what was uploaded; the first rows, and the rest on demand. */
function UploadedGrid({
  title,
  titles,
  es,
  open,
}: {
  title: string;
  titles: UploadedTitle[];
  es: boolean;
  open: (t: UploadedTitle) => () => void;
}) {
  const [all, setAll] = useKeptState("stats", title, () => false);
  const shown = all ? titles : titles.slice(0, FIRST_UPLOADS);
  return (
    <section className="stats-block">
      <h3>
        {title} <span className="stats-muted">· {titles.length}</span>
      </h3>
      <ul className="stats-uploads">
        {shown.map((t) => (
          <li key={`${t.media_type}:${t.tmdb_id}:${t.season ?? ""}:${t.uploaded_at}`}>
            <button type="button" onClick={open(t)} title={t.title}>
              <Poster title={t.title} poster={t.poster_path} />
              <span className="stats-rail-name">{t.title}</span>
              {t.season != null && <span className="stats-muted">{es ? `Temporada ${t.season}` : `Season ${t.season}`}</span>}
            </button>
          </li>
        ))}
      </ul>
      {titles.length > FIRST_UPLOADS && (
        <Button size="sm" onClick={() => setAll(!all)}>
          {all ? (es ? "Ver menos" : "Show fewer") : es ? `Ver los ${titles.length}` : `See all ${titles.length}`}
        </Button>
      )}
    </section>
  );
}

const FIRST_UPLOADS = 8;

function TitleList({
  title,
  titles,
  detail,
  empty,
  es,
  open,
}: {
  title: string;
  titles: StatsTitle[];
  detail: (t: StatsTitle) => string;
  empty: string;
  es: boolean;
  open: (t: StatsTitle) => () => void;
}) {
  return (
    <div className="stats-card">
      <span className="stats-card-title">{title}</span>
      {titles.length === 0 && <span className="stats-muted">{empty}</span>}
      <ol className="stats-titles">
        {titles.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={open(t)}>
              <span className="stats-title-poster">
                <Poster title={t.title} poster={t.poster_path} />
              </span>
              <span className="stats-title-name">
                {t.title}
                <span className="stats-muted">
                  {t.season != null ? (es ? `Temporada ${t.season}` : `Season ${t.season}`) : t.year != null ? String(t.year) : ""}
                </span>
              </span>
              <span className="stats-muted">{detail(t)}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
