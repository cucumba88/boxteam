import { useKeptState, useScrollMemory } from "../../hooks/useScrollMemory";
import LoadFailed from "../../components/LoadFailed";
import { useEffect, useMemo, useState } from "react";
import { BarChart3, RefreshCw, Send, Settings as SettingsIcon } from "lucide-react";
import Button from "../../components/ui/Button";
import { formInputStandard, selectChevron } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useFtpAccounts } from "../accounts/accountsStore";
import { openTelegramLink } from "../peticiones/telegramPrompt";
import { isGuest, isOpen, isStaffRole, linksToOffer, type PeticionesStatus } from "../peticiones/types";
import { useTelegramLogin } from "../peticiones/useTelegramLogin";
import { SkeletonStats } from "../../components/Skeletons";
import { TransferBody, TransferEmpty, TransferFilterChips, TransferToolbar } from "../transfers/TransferUI";
import { usePeticiones } from "../peticiones/usePeticiones";
import { usePrefs } from "../../utils/userPrefs";
import { MonthChart, SplitBar } from "./Charts";
import { downloadFigures, Figures, genreName, Habits, Hero, Rail, type CoverTitle } from "./Cover";
import UploadView from "./UploadView";
import GroupView, { NamedQuestion } from "./GroupView";
import { formatSize, formatWait, hasMine, lastTitles, monthName, myPeriod, myYear, periodName, periodsOf, tmdbOf, yearsWith } from "./types";
import { biggest, lastDownloads, periodBefore, readyToDownload, toVote } from "./useful";
import { Bars, Fold, Ready, VoteCard, type OpenTitle } from "./UsefulCards";
import { useStats } from "./useStats";
import YearStories from "./YearStories";
import "./stats.css";

type View = "mine" | "group" | "upload" | "year";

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
  accountsLoading,
  accountsFailed,
  onRetryAccounts,
  showShare,
  onShareShown,
  libraryKeys,
  canUpload,
  onOpenRequests,
  onOpenTitle,
  onOpenSettings,
}: {
  language: AppLanguage;
  /** Request servers set up, signed in or not. */
  links: PeticionesStatus[];
  /** FTP accounts signed in on theirs. */
  accounts: number[];
  accountsLoading: boolean;
  /** Why they could not be read, or "". */
  accountsFailed: string;
  onRetryAccounts: () => void;
  /** Go to the switch of the group's totals. */
  showShare: boolean;
  onShareShown: () => void;
  /** Titles on the FTP ("movie:5"). */
  libraryKeys: Set<string>;
  /** This install uploads to the FTP. */
  canUpload: boolean;
  /** With the `requestKey` of one, opens it. */
  onOpenRequests: (key?: string) => void;
  onOpenTitle: OpenTitle;
  onOpenSettings: () => void;
}) {
  const es = language === "es";
  const [picked, setView] = useKeptState<View | null>("stats", "view", () => null);
  /** The groups where they manage the requests, or all if they upload here. */
  const uploadsTo = accounts.filter((id) => canUpload || isStaffRole(links.find((l) => l.account_id === id)?.role));
  const wanted = picked === "upload" && !accountsLoading && uploadsTo.length === 0 ? null : picked;
  const view = wanted ?? (accountsLoading || accounts.length > 0 ? "group" : "mine");
  const scroller = useScrollMemory("stats", view);
  const [today] = useState(() => new Date());
  const thisYear = today.getFullYear();
  /** "2026-12" or "2026". */
  const [period, setPeriod] = useKeptState("stats", "period", () => periodsOf(thisYear, today)[0]);
  const year = Number(period.slice(0, 4));
  useEffect(() => {
    if (showShare) setView("group");
  }, [showShare, setView]);
  const [chosen, setChosen] = useKeptState<number | null>("stats", "account", () => null);
  const ftpAccounts = useFtpAccounts();
  const { downloads, groups, loading, error, refresh, setNamed } = useStats(accounts);
  const peticiones = usePeticiones(accounts);
  const { have: haveKeys } = usePrefs();
  const have = useMemo(() => new Set(haveKeys), [haveKeys]);
  /** Not known: then nothing is said to be missing. */
  const downloaded = useMemo(() => (error || (loading && downloads.length === 0) ? null : lastDownloads(downloads)), [downloads, loading, error]);
  const library = libraryKeys.size > 0 ? libraryKeys : null;
  const now = Date.now() / 1000;
  const ready = library && downloaded ? readyToDownload(peticiones.requests, library, downloaded, have, now) : [];
  /** Where to offer signing in while there is no account yet. */
  const offer = accounts.length === 0 ? linksToOffer(links)[0] ?? null : null;
  const telegram = useTelegramLogin(offer);
  /** The group's need an account of one's own, and nobody offers them one. */
  const guest = accounts.length === 0 && isGuest(links);

  const choices = view === "upload" ? uploadsTo : accounts;
  const account = chosen != null && choices.includes(chosen) ? chosen : choices[0] ?? null;
  const answer = account != null ? groups.get(account) : undefined;
  const nameOf = (id: number) => ftpAccounts.find((a) => a.id === id)?.name ?? String(id);

  const own = useMemo(() => [...groups.values()].flatMap((g) => g.stats?.mine ?? []), [groups]);
  const years = useMemo(
    () =>
      yearsWith(
        [...downloads, ...own, ...[...groups.values()].flatMap((g) => g.stats?.group.months ?? [])]
          .map((m) => m.month)
          .concat([...groups.values()].flatMap((g) => Object.keys(g.stats?.downloads ?? {}))),
        thisYear,
      ),
    [downloads, own, groups, thisYear],
  );
  const mine = useMemo(() => myYear(year, downloads, own), [year, downloads, own]);
  const genreNames = useMemo(() => mine.genres.slice(0, 5).map((g) => genreName(g.id, language)), [mine, language]);
  const myDownloads = useMemo(() => myPeriod(period, downloads), [period, downloads]);
  const myTitles = useMemo<CoverTitle[]>(
    () =>
      lastTitles(period, downloads)
        .slice(0, 12)
        .map((d) => {
          const tmdb = tmdbOf(d.key);
          return { key: d.key, title: d.title, poster: d.poster, open: tmdb ? () => onOpenTitle(tmdb.tmdbId, tmdb.mediaType) : undefined };
        }),
    [period, downloads, onOpenTitle],
  );
  const myRequests = useMemo(() => {
    const rows = own.filter((m) => m.month.startsWith(period));
    const sum = (pick: (m: (typeof rows)[number]) => number) => rows.reduce((n, m) => n + pick(m), 0);
    return { requested: sum((m) => m.requested), uploaded: sum((m) => m.uploaded), votes: sum((m) => m.votes), waited: sum((m) => m.waited) };
  }, [own, period]);
  const unanswered = accounts.filter((id) => groups.get(id)?.stats?.named === null);
  /** Asked where it applies: in the group being looked at, or all in Mías. */
  const asking = view === "group" ? unanswered.filter((id) => id === account) : view === "mine" ? unanswered : [];

  const hasRequests = myRequests.requested + myRequests.uploaded + myRequests.votes > 0;
  const nothing = (what: string, whole: boolean) => (
    <TransferEmpty
      icon={BarChart3}
      title={es ? `Nada en ${what} todavía` : `Nothing in ${what} yet`}
      body={es ? "Aquí irán saliendo tus descargas, tus peticiones y tus votos." : "Your downloads, requests and votes will show up here."}
      action={whole ? <Button onClick={() => setPeriod(String(year))}>{es ? `Ver todo ${year}` : `See all of ${year}`}</Button> : undefined}
    />
  );
  const asked = peticiones.requests.filter((r) => r.voted_by_me);
  const waitingFor = asked.filter((r) => isOpen(r.status)).length;
  const got = asked.filter((r) => r.status === "uploaded").length;
  const largest = biggest(period, downloads);
  const mineView = (
    <>
      <Ready requests={ready} now={now} language={language} onOpenTitle={onOpenTitle} />
      {myDownloads.files === 0 && !hasRequests && nothing(periodName(period, es), period.length > 4 && hasMine(mine))}
      {(hasRequests || asked.length > 0) && (
        <>
          <h2 className="stats-heading">{es ? "Tus peticiones" : "Your requests"}</h2>
          {hasRequests && (
            <Figures
              figures={[
                { value: String(myRequests.requested), label: es ? "hechas" : "made" },
                { value: String(myRequests.uploaded), label: es ? "subidas" : "uploaded" },
                { value: String(myRequests.votes), label: es ? "votos a otras" : "votes for others" },
                { value: myRequests.uploaded > 0 ? formatWait(myRequests.waited / myRequests.uploaded, es) : "–", label: es ? "de espera media" : "average wait" },
              ]}
            />
          )}
          {asked.length > 0 && (
            <SplitBar
              title={es ? "Todo lo que has pedido o votado" : "Everything you asked for or voted"}
              parts={[
                { label: es ? "Subidas" : "Uploaded", value: got },
                { label: es ? "Esperando" : "Waiting", value: waitingFor },
              ]}
              empty={es ? "Nada subido ni esperando." : "Nothing uploaded or waiting."}
            />
          )}
        </>
      )}
      {myDownloads.files > 0 && (
        <>
          <h2 className="stats-heading">{es ? "Tus descargas" : "Your downloads"}</h2>
          <Figures figures={downloadFigures(period, myDownloads, myPeriod(periodBefore(period), downloads), es)} />
          <section className="stats-card" aria-label={es ? "Lo que más ocupa" : "What takes the most room"}>
            <h3 className="stats-card-title">{es ? "Lo que más ocupa" : "What takes the most room"}</h3>
            <Bars rows={largest.map((d) => ({ label: d.title, value: d.bytes, text: formatSize(d.bytes, es) }))} />
          </section>
          <Fold title={es ? "Tus curiosidades" : "Your curiosities"} hint={es ? "Lo último que has descargado, géneros, horas y calidad" : "Your latest downloads, genres, hours and quality"}>
            <div className="stats-cover">
              <Hero label={es ? "Lo último que has descargado" : "Your latest download"} first={myTitles[0]} />
              {myTitles.length > 1 && <Rail label={es ? "Antes de eso" : "Before that"} titles={myTitles.slice(1)} />}
            </div>
            <Habits period={myDownloads} mine language={language} />
            {period.length === 4 && (
              <MonthChart
                title={es ? "Descargado por mes" : "Downloaded by month"}
                es={es}
                series={[{ label: es ? "Descargado" : "Downloaded", values: mine.bytesByMonth }]}
                format={(n) => formatSize(n, es)}
              />
            )}
          </Fold>
        </>
      )}
    </>
  );
  const yearView = hasMine(mine) ? (
    <YearStories
      key={year}
      year={year}
      mine={mine}
      downloads={downloads}
      group={answer?.stats?.downloads?.[String(year)]}
      genres={genreNames}
      es={es}
    />
  ) : (
    nothing(String(year), false)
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
      <GroupView
        stats={answer.stats}
        period={period}
        language={language}
        library={library}
        downloaded={downloaded}
        have={have}
        vote={
          <VoteCard
            requests={toVote(peticiones.requests.filter((r) => r.account_id === account))}
            now={now}
            pet={peticiones}
            language={language}
            onOpenRequests={onOpenRequests}
          />
        }
        showShare={showShare}
        onShareShown={onShareShown}
        onOpenTitle={onOpenTitle}
        save={(named) => setNamed(account, named)}
      />
    ) : answer && !answer.error ? (
      <TransferEmpty
        icon={BarChart3}
        title={es ? "Este grupo todavía no tiene estadísticas" : "This group has no statistics yet"}
        body={es ? "Saldrán solas cuando se actualice su servidor de peticiones." : "They'll show up once its request server is updated."}
      />
    ) : null;

  const uploadView = account != null && (
    <UploadView
      requests={peticiones.requests.filter((r) => r.account_id === account)}
      pet={peticiones}
      uploaded={answer?.stats?.group.uploaded}
      period={period}
      now={now}
      language={language}
      onOpenRequests={onOpenRequests}
      onOpenTitle={onOpenTitle}
    />
  );

  /** What they show comes from the group's server. */
  const ofGroup = view === "group" || view === "upload";
  // Also while the group being looked at has not answered yet.
  const waiting = accountsLoading || (loading && (ofGroup ? account != null && !answer : downloads.length === 0 && groups.size === 0));
  const problem = error || (ofGroup ? answer?.error : "");

  return (
    <div ref={scroller} className="stats-tab">
      <TransferToolbar
        left={
          <TransferFilterChips<View>
            active={view}
            onChange={setView}
            chips={[
              ...(guest ? [] : [{ id: "group" as const, label: es ? "Grupo" : "Group" }]),
              { id: "mine", label: es ? "Mías" : "Mine" },
              ...(uploadsTo.length > 0 ? [{ id: "upload" as const, label: es ? "Para subir" : "To upload" }] : []),
              { id: "year", label: es ? "Resumen" : "Review" },
            ]}
          />
        }
        right={
          <>
            {view !== "mine" && choices.length > 1 && account != null && (
              <select value={account} onChange={(e) => setChosen(Number(e.target.value))} aria-label="FTP" style={selectStyle}>
                {choices.map((id) => (
                  <option key={id} value={id}>
                    {nameOf(id)}
                  </option>
                ))}
              </select>
            )}
            <span className="stats-period">
            {view === "year" ? (
              <select value={year} onChange={(e) => setPeriod(e.target.value)} aria-label={es ? "Año" : "Year"} style={selectStyle}>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            ) : (
              <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label={es ? "Mes o año" : "Month or year"} style={selectStyle}>
                {years.map((y) => (
                  <optgroup key={y} label={String(y)}>
                    <option value={y}>{es ? `Todo ${y}` : `All of ${y}`}</option>
                    {periodsOf(y, today).map((p) => (
                      <option key={p} value={p}>
                        {`${monthName(Number(p.slice(5)) - 1, es, "long")} ${y}`}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() => void refresh()}
              disabled={loading}
              aria-label={es ? "Actualizar" : "Refresh"}
              title={es ? "Actualizar" : "Refresh"}
            />
            </span>
          </>
        }
      />
      <TransferBody wide>
        {ofGroup && accountsFailed && <LoadFailed language={language} detail={accountsFailed} onRetry={onRetryAccounts} />}
        {problem && (
          <div role="alert" className="stats-error">
            {problem}
          </div>
        )}
        {asking.map((id) => (
          <NamedQuestion key={id} es={es} group={accounts.length > 1 ? nameOf(id) : undefined} save={(named) => setNamed(id, named)} />
        ))}
        {ofGroup && accountsFailed ? null : waiting ? <SkeletonStats label={es ? "Cargando estadísticas…" : "Loading statistics…"} /> : view === "group" ? groupView : view === "upload" ? uploadView : view === "year" ? yearView : mineView}
      </TransferBody>
    </div>
  );
}
