import { useState } from "react";
import { Clock, Inbox, Upload } from "lucide-react";
import { pushToast } from "../../components/Toaster";
import Toggle from "../../components/Toggle";
import Button from "../../components/ui/Button";
import { errorMessage } from "../peticiones/types";
import { TransferStats } from "../transfers/TransferUI";
import { MonthChart, SplitBar } from "./Charts";
import { formatWait, monthsOf, type MemberStats, type StatsTitle } from "./types";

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
          ? "Si dices que sí, los demás verán cuántas peticiones y votos llevas. Si no, solo cuentas en los totales, sin nombre. Tus descargas no se envían en ningún caso."
          : "If you say yes, the others see how many requests and votes you have. If not, you only count in the totals, without a name. Your downloads are never sent."}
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

export default function GroupView({ stats, year, save, es }: { stats: MemberStats; year: number; save: SaveNamed; es: boolean }) {
  const { group, named } = stats;
  const { busy, choose } = useSaveNamed(save, es);
  const byMonth = new Map(group.months.map((m) => [m.month, m]));
  const months = monthsOf(year).map((m) => byMonth.get(m));
  const requested = months.map((m) => m?.requested ?? 0);
  const uploaded = months.map((m) => m?.uploaded ?? 0);
  const total = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const now = Date.now() / 1000;
  return (
    <>
      <TransferStats
        stats={[
          { icon: Inbox, label: es ? `Peticiones en ${year}` : `Requests in ${year}`, value: String(total(requested)), tone: "primary" },
          { icon: Upload, label: es ? `Subidas en ${year}` : `Uploads in ${year}`, value: String(total(uploaded)), tone: "primary" },
          {
            icon: Clock,
            label: es ? "De media hasta subirse, en total" : "Average until uploaded, all time",
            value: group.avg_wait == null ? "–" : formatWait(group.avg_wait, es),
            tone: "primary",
          },
        ]}
      />
      <MonthChart
        title={es ? "Peticiones y subidas por mes" : "Requests and uploads by month"}
        es={es}
        series={[
          { label: es ? "Pedidas" : "Requested", values: requested },
          { label: es ? "Subidas" : "Uploaded", values: uploaded },
        ]}
      />
      <div className="stats-pair">
        <SplitBar
          title={es ? "Calidad que se pide, en total" : "Quality asked for, all time"}
          parts={[
            { label: "HD", value: group.hd },
            { label: "UHD", value: group.uhd },
          ]}
          empty={es ? "Nadie ha elegido calidad todavía." : "Nobody has chosen a quality yet."}
        />
        <SplitBar
          title={es ? "Películas y series, en total" : "Movies and series, all time"}
          parts={[
            { label: es ? "Películas" : "Movies", value: group.movies },
            { label: "Series", value: group.tv },
          ]}
          empty={es ? "Todavía no hay peticiones." : "No requests yet."}
        />
      </div>
      <div className="stats-pair">
        <TitleList
          title={es ? "Lo más votado" : "Most voted"}
          titles={group.most_voted}
          es={es}
          detail={(t) => (es ? `${t.votes} votos` : `${t.votes} votes`)}
          empty={es ? "Nada con más de un voto todavía." : "Nothing with more than one vote yet."}
        />
        <TitleList
          title={es ? "Lo que más lleva esperando" : "Waiting the longest"}
          titles={group.longest_waiting}
          es={es}
          detail={(t) => formatWait(Math.max(0, now - t.created_at), es)}
          empty={es ? "No hay nada pendiente." : "Nothing is waiting."}
        />
      </div>
      <section className="stats-card">
        <span className="stats-card-title">{es ? "Quién participa, en total" : "Who takes part, all time"}</span>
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
    </>
  );
}

function TitleList({
  title,
  titles,
  detail,
  empty,
  es,
}: {
  title: string;
  titles: StatsTitle[];
  detail: (t: StatsTitle) => string;
  empty: string;
  es: boolean;
}) {
  return (
    <div className="stats-card">
      <span className="stats-card-title">{title}</span>
      {titles.length === 0 && <span className="stats-muted">{empty}</span>}
      <ol className="stats-titles">
        {titles.map((t) => (
          <li key={t.id}>
            <span className="stats-title-name">
              {t.title}
              <span className="stats-muted">
                {t.season != null ? (es ? ` Temporada ${t.season}` : ` Season ${t.season}`) : t.year != null ? ` ${t.year}` : ""}
              </span>
            </span>
            <span className="stats-muted">{detail(t)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
