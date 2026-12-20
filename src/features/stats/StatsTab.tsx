import { useMemo, useState } from "react";
import { BarChart3, Clock, Film, HardDrive, Inbox, RefreshCw, Send, Settings as SettingsIcon, ThumbsUp, Tv, Upload } from "lucide-react";
import Button from "../../components/ui/Button";
import { formInputStandard, selectChevron } from "../../lib/formStyles";
import { GENRE_MAP } from "../../utils/genres";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useFtpAccounts } from "../accounts/accountsStore";
import { openTelegramLink } from "../peticiones/telegramPrompt";
import type { PeticionesStatus } from "../peticiones/types";
import { useTelegramLogin } from "../peticiones/useTelegramLogin";
import { TransferBody, TransferEmpty, TransferFilterChips, TransferStats, TransferToolbar } from "../transfers/TransferUI";
import { MonthChart, RankBars } from "./Charts";
import GroupView, { NamedQuestion } from "./GroupView";
import { formatSize, formatWait, hasMine, myYear, yearsWith } from "./types";
import { useStats } from "./useStats";
import YearCard from "./YearCard";
import "./stats.css";

type View = "mine" | "group" | "year";

const selectStyle = {
  ...formInputStandard,
  ...selectChevron,
  width: "auto",
  flex: "0 0 auto",
  fontSize: 13,
  height: 32,
  padding: "0 30px 0 12px",
  backgroundColor: "var(--color-surface-2)",
  cursor: "pointer",
} as const;

export default function StatsTab({
  language,
  links,
  accounts,
  onOpenSettings,
}: {
  language: AppLanguage;
  /** Request servers set up, signed in or not. */
  links: PeticionesStatus[];
  /** FTP accounts signed in on theirs. */
  accounts: number[];
  onOpenSettings: () => void;
}) {
  const es = language === "es";
  const [view, setView] = useState<View>("mine");
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [chosen, setChosen] = useState<number | null>(null);
  const ftpAccounts = useFtpAccounts();
  const { downloads, groups, loading, error, refresh, setNamed } = useStats(accounts);
  /** Where to offer signing in while there is no account yet. */
  const offer = accounts.length === 0 ? links[0]?.account_id ?? null : null;
  const telegram = useTelegramLogin(offer);

  const account = chosen != null && accounts.includes(chosen) ? chosen : accounts[0] ?? null;
  const answer = account != null ? groups.get(account) : undefined;
  const nameOf = (id: number) => ftpAccounts.find((a) => a.id === id)?.name ?? String(id);

  const own = useMemo(() => [...groups.values()].flatMap((g) => g.stats?.mine ?? []), [groups]);
  const years = useMemo(
    () =>
      yearsWith(
        [...downloads, ...own, ...[...groups.values()].flatMap((g) => g.stats?.group.months ?? [])].map((m) => m.month),
        thisYear,
      ),
    [downloads, own, groups, thisYear],
  );
  const mine = useMemo(() => myYear(year, downloads, own), [year, downloads, own]);
  const genres = useMemo(
    () => mine.genres.slice(0, 5).map((g) => ({ label: t(language, GENRE_MAP[g.id] as never), value: g.titles })),
    [mine, language],
  );
  const genreNames = useMemo(() => genres.map((g) => g.label), [genres]);
  const unanswered = accounts.filter((id) => groups.get(id)?.stats?.named === null);
  /** Asked where it applies: in the group being looked at, or all in Mías. */
  const asking = view === "group" ? unanswered.filter((id) => id === account) : view === "mine" ? unanswered : [];

  const mineView = !hasMine(mine) ? (
    <TransferEmpty
      icon={BarChart3}
      title={es ? `Nada en ${year} todavía` : `Nothing in ${year} yet`}
      body={
        es
          ? "Las descargas se cuentan desde esta versión de BoxTeam. Aquí irán saliendo con tus peticiones y tus votos."
          : "Downloads are counted from this version of BoxTeam on. They'll show up here with your requests and votes."
      }
    />
  ) : view === "year" ? (
    <YearCard year={year} mine={mine} genres={genreNames} es={es} />
  ) : (
    <>
      <TransferStats
        stats={[
          { icon: HardDrive, label: es ? "Descargado" : "Downloaded", value: formatSize(mine.bytes, es), tone: "primary" },
          { icon: Film, label: es ? "Películas" : "Movies", value: String(mine.movies), tone: "primary" },
          { icon: Tv, label: "Series", value: String(mine.tv), tone: "primary" },
          ...(accounts.length > 0
            ? ([
                { icon: Inbox, label: es ? "Peticiones hechas" : "Requests made", value: String(mine.requested), tone: "primary" },
                { icon: Upload, label: es ? "Peticiones subidas" : "Requests uploaded", value: String(mine.uploaded), tone: "primary" },
                { icon: ThumbsUp, label: es ? "Votos a otras" : "Votes for others", value: String(mine.votes), tone: "primary" },
                { icon: Clock, label: es ? "Espera media" : "Average wait", value: mine.avgWait == null ? "–" : formatWait(mine.avgWait, es), tone: "primary" },
              ] as const)
            : []),
        ]}
      />
      <MonthChart
        title={es ? "Descargado por mes" : "Downloaded by month"}
        es={es}
        series={[{ label: es ? "Descargado" : "Downloaded", values: mine.bytesByMonth }]}
        format={(n) => formatSize(n, es)}
      />
      <MonthChart
        title={es ? "Títulos por mes" : "Titles by month"}
        es={es}
        series={[
          { label: es ? "Películas" : "Movies", values: mine.moviesByMonth },
          { label: "Series", values: mine.tvByMonth },
        ]}
      />
      <RankBars
        title={es ? "Tus géneros, por títulos" : "Your genres, by titles"}
        rows={genres}
        empty={es ? "Saldrán con lo que descargues." : "They'll show up with what you download."}
      />
      <p className="stats-muted">
        {es
          ? "Las descargas se cuentan desde esta versión, incluidas las automáticas, y se quedan en esta app."
          : "Downloads are counted from this version on, automatic ones included, and stay in this app."}
      </p>
    </>
  );

  const groupView =
    account == null ? (
      <TransferEmpty
        icon={BarChart3}
        title={es ? "Conecta tu cuenta para ver las del grupo" : "Connect your account to see the group's"}
        body={
          es
            ? "Verás lo que se pide, lo más votado y cuánto tarda en subirse. Tus estadísticas funcionan sin conectarla."
            : "You'll see what is asked for, the most voted and how long uploads take. Your own statistics work without it."
        }
        action={
          telegram && offer != null ? (
            <Button variant="primary" icon={Send} onClick={() => openTelegramLink(offer)}>
              {es ? "Conectar Telegram" : "Connect Telegram"}
            </Button>
          ) : (
            <Button variant="primary" icon={SettingsIcon} onClick={onOpenSettings}>
              {es ? "Ir a Ajustes" : "Open Settings"}
            </Button>
          )
        }
      />
    ) : answer?.stats ? (
      <GroupView stats={answer.stats} year={year} es={es} save={(named) => setNamed(account, named)} />
    ) : answer && !answer.error ? (
      <TransferEmpty
        icon={BarChart3}
        title={es ? "Este grupo todavía no tiene estadísticas" : "This group has no statistics yet"}
        body={es ? "Saldrán solas cuando se actualice su servidor de peticiones." : "They'll show up once its request server is updated."}
      />
    ) : null;

  const problem = error || (view === "group" ? answer?.error : "");

  return (
    <div className="stats-tab">
      <TransferToolbar
        left={
          <TransferFilterChips<View>
            active={view}
            onChange={setView}
            chips={[
              { id: "mine", label: es ? "Mías" : "Mine" },
              { id: "group", label: es ? "Grupo" : "Group" },
              { id: "year", label: es ? "Resumen del año" : "Year in review" },
            ]}
          />
        }
        right={
          <>
            {view === "group" && accounts.length > 1 && account != null && (
              <select value={account} onChange={(e) => setChosen(Number(e.target.value))} aria-label="FTP" style={selectStyle}>
                {accounts.map((id) => (
                  <option key={id} value={id}>
                    {nameOf(id)}
                  </option>
                ))}
              </select>
            )}
            <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label={es ? "Año" : "Year"} style={selectStyle}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() => void refresh()}
              disabled={loading}
              aria-label={es ? "Actualizar" : "Refresh"}
              title={es ? "Actualizar" : "Refresh"}
            />
          </>
        }
      />
      <TransferBody>
        {problem && (
          <div role="alert" className="stats-error">
            {problem}
          </div>
        )}
        {asking.map((id) => (
          <NamedQuestion key={id} es={es} group={accounts.length > 1 ? nameOf(id) : undefined} save={(named) => setNamed(id, named)} />
        ))}
        {loading && downloads.length === 0 && groups.size === 0 ? null : view === "group" ? groupView : mineView}
      </TransferBody>
    </div>
  );
}
