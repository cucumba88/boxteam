import "./peticionesAgenda.css";
import { useState } from "react";
import { Clapperboard, ThumbsUp, Tv2 } from "lucide-react";
import { AccountDot } from "../accounts/AccountTag";
import type { FtpAccountSummary } from "../accounts/types";
import type { DiscoverProvider } from "../discover/types";
import { pill, PlatformLogos, seasonCode, stateOf, TMDB_IMG } from "./PeticionCard";
import { agendaOf, daysToRelease, monthsTo, premiereOf, premiereWhere, releaseCountdown, releaseDay, requestKey, type Peticion } from "./types";

interface PeticionesAgendaProps {
  requests: Peticion[];
  es: boolean;
  /** TMDB's platforms by id, for the logos. */
  providers: Map<number, DiscoverProvider>;
  /** The FTP it was asked on, when there is more than one. */
  ftpOf: (r: Peticion) => FtpAccountSummary | undefined;
  onOpen: (r: Peticion) => void;
}

const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

function Poster({ r, className }: { r: Peticion; className: string }) {
  const [broken, setBroken] = useState(false);
  if (r.poster_path && !broken) {
    return <img className={className} src={`${TMDB_IMG}${r.poster_path}`} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />;
  }
  const Icon = r.media_type === "tv" ? Tv2 : Clapperboard;
  return (
    <span className={className}>
      <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
    </span>
  );
}

function State({ r, es }: { r: Peticion; es: boolean }) {
  const state = stateOf(r);
  // «Pendiente» is made for a poster: on the page it takes the page's colours.
  const plain = r.status === "pending" && !r.waiting;
  return (
    <span
      style={{
        ...pill,
        boxShadow: "none",
        backdropFilter: "none",
        WebkitBackdropFilter: "none",
        background: plain ? "var(--color-surface-2)" : state.background,
        ...(plain && { color: "var(--color-text)", borderColor: "var(--color-border)" }),
      }}
    >
      <state.icon size={12} strokeWidth={2.6} aria-hidden="true" />
      {es ? state.es : state.en}
    </span>
  );
}

/** The future requests as a calendar: a line of time with only the months
 *  that have a release, the next one large with its countdown; apart, the ones
 *  without a date and the ones already out that no platform has. */
export default function PeticionesAgenda({ requests, es, providers, ftpOf, onOpen }: PeticionesAgendaProps) {
  const locale = es ? "es-ES" : "en-GB";
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const groups = agendaOf(requests);
  const months = groups.filter((g) => g.id !== "undated" && g.id !== "released");
  const rest = groups.filter((g) => g.id === "undated" || g.id === "released");
  const next = months[0]?.items[0];
  const votes = (r: Peticion) => `${r.votes} ${r.votes === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"}`;
  const name = (r: Peticion) => {
    const season = seasonCode(r, es);
    return season ? `${r.title} · ${season}` : r.title;
  };
  const ftpTag = (r: Peticion) => {
    const ftp = ftpOf(r);
    return (
      ftp && (
        <span className="agenda-ftp">
          <AccountDot color={ftp.color} size={7} />
          {ftp.name}
        </span>
      )
    );
  };
  const longDate = (day: Date | null) => capital(day?.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) ?? "");
  const monthTitle = (id: string) => {
    const [y, m] = id.split("-").map(Number);
    return `${capital(new Date(y, m - 1, 1).toLocaleDateString(locale, { month: "long" }))} ${y}`;
  };
  const monthAway = (id: string) => {
    const n = monthsTo(id);
    return n >= 12 ? relative.format(Math.round(n / 12), "year") : relative.format(n, "month");
  };
  /** Days while they can be counted at a glance, then months, then years. */
  const timeLeft = (days: number) => {
    const months = Math.round(days / 30.44);
    if (days < 100) return { n: days, unit: days === 1 ? (es ? "día" : "day") : es ? "días" : "days" };
    if (months < 24) return { n: months, unit: es ? "meses" : "months" };
    return { n: Math.round(months / 12), unit: es ? "años" : "years" };
  };
  /** Where it comes out, when the server knows: the logo for a platform. */
  const where = (r: Peticion) => {
    const text = premiereWhere(r, es);
    return (
      text && (
        <span className="agenda-where">
          <PlatformLogos places={premiereOf(r)?.platforms ?? []} providers={providers} size={16} max={2} codes={false} />
          {text}
        </span>
      )
    );
  };
  /** Out, and still on no platform: the box it is in says the rest. */
  const cameOut = (r: Peticion) => {
    const day = releaseDay(r.release_date);
    if (!day) return "";
    const when = day.toLocaleDateString(locale, { day: "numeric", month: "short", ...(day.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
    const cinema = premiereOf(r)?.cinema;
    if (es) return cinema ? `Se estrenó en cines el ${when} · aún sin plataforma` : `Se estrenó el ${when}`;
    return cinema ? `Came out in cinemas on ${when} · not on any platform yet` : `Came out on ${when}`;
  };

  return (
    <div className="agenda-wrap">
      <div className="agenda" data-agenda-split={months.length > 0 && rest.length > 0 ? "" : undefined}>
        {months.length > 0 && (
          <div className="agenda-timeline">
            {months.map((g, i) => (
              <section
                key={g.id}
                className="agenda-month"
                data-agenda-group={g.id}
                // Months with nothing in between: the line says so.
                data-agenda-gap={i > 0 && monthsTo(g.id) - monthsTo(months[i - 1].id) > 1 ? "" : undefined}
                aria-label={monthTitle(g.id)}
              >
                <h2>
                  {monthTitle(g.id)} <span>{monthAway(g.id)}</span>
                </h2>
                <ul>
                  {g.items.map((r, at) => {
                    const day = releaseDay(r.release_date);
                    const repeated = at > 0 && g.items[at - 1].release_date === r.release_date;
                    const days = daysToRelease(r) ?? 0;
                    const left = timeLeft(days);
                    return (
                      <li key={requestKey(r)}>
                        <button type="button" className="agenda-row" data-agenda-next={r === next ? "" : undefined} onClick={() => onOpen(r)}>
                          <span className="agenda-day" data-repeated={repeated ? "" : undefined}>
                            <b>{day?.getDate()}</b>
                            <span>{day?.toLocaleDateString(locale, { weekday: "short" }).replace(".", "")}</span>
                          </span>
                          {r === next ? (
                            <span className="agenda-hero">
                              {r.poster_path && <img className="agenda-hero-tint" src={`${TMDB_IMG}${r.poster_path}`} alt="" aria-hidden="true" />}
                              <Poster r={r} className="agenda-hero-poster" />
                              <span className="agenda-hero-text">
                                <span className="agenda-eyebrow">{es ? "Próximo estreno" : "Next release"}</span>
                                <strong>{name(r)}</strong>
                                <span className="agenda-hero-date">{longDate(day)}</span>
                                {/* Cinemas go with the days, below. */}
                                {!premiereOf(r)?.cinema && where(r)}
                                <span className="agenda-tags">
                                  <State r={r} es={es} />
                                  <span>{votes(r)}</span>
                                  {ftpTag(r)}
                                </span>
                              </span>
                              <span className="agenda-count">
                                <b>{days}</b>
                                <span>
                                  {days === 1 ? (es ? "día para" : "day to") : es ? "días para" : "days to"} <br />
                                  {es ? "el estreno" : "release"}
                                  {premiereOf(r)?.cinema && (
                                    <>
                                      {" "}
                                      <br />
                                      {es ? "en cines" : "in cinemas"}
                                    </>
                                  )}
                                </span>
                              </span>
                            </span>
                          ) : (
                            <span className="agenda-item">
                              <Poster r={r} className="agenda-poster" />
                              <span className="agenda-text">
                                <strong>{name(r)}</strong>
                                <span className="agenda-meta">
                                  <span>
                                    <span className="agenda-narrow">{releaseCountdown(r, es)}</span>
                                    <span className="agenda-wide">{longDate(day)}</span> <span style={{ whiteSpace: "nowrap" }}>· {votes(r)}</span>
                                  </span>
                                  {/* Narrow, the line of the days already says «en cines». */}
                                  {premiereOf(r)?.cinema ? <span className="agenda-wide">{where(r)}</span> : where(r)}
                                </span>
                                <span className="agenda-tags">
                                  <State r={r} es={es} />
                                  {ftpTag(r)}
                                </span>
                              </span>
                              <span className="agenda-left" aria-hidden="true">
                                <b>{left.n}</b>
                                {left.unit}
                              </span>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        {rest.length > 0 && (
          <div className="agenda-rest">
            {rest.map((g) => {
              const released = g.id === "released";
              const title = released ? (es ? "Aún sin plataforma" : "Not on any platform yet") : es ? "Sin fecha de estreno" : "No release date";
              return (
                <section key={g.id} className="agenda-box" data-agenda-group={g.id} aria-label={title}>
                  <h2>
                    {title} <span>{g.items.length}</span>
                  </h2>
                  <p>
                    {released
                      ? es ? "Ya se estrenaron, pero todavía no están en ninguna plataforma." : "They have come out, but no platform has them yet."
                      : es ? "Todavía no se ha anunciado cuándo salen." : "No release has been announced yet."}
                  </p>
                  <ul>
                    {g.items.map((r) => {
                      const state = stateOf(r);
                      return (
                        <li key={requestKey(r)}>
                          <button type="button" className="agenda-line" onClick={() => onOpen(r)}>
                            <Poster r={r} className="agenda-thumb" />
                            <span className="agenda-text">
                              <strong>{name(r)}</strong>
                              <span className="agenda-meta">
                                {released ? cameOut(r) : es ? "Aún sin anunciar" : "Not announced yet"}
                                {ftpTag(r)}
                              </span>
                            </span>
                            <span className="agenda-side">
                              <span className="agenda-votes" title={votes(r)}>
                                <ThumbsUp size={13} strokeWidth={2.4} aria-hidden="true" />
                                {r.votes}
                              </span>
                              <span className="agenda-state" data-status={r.waiting ? "waiting" : r.status} title={es ? state.es : state.en}>
                                <state.icon size={12} strokeWidth={2.8} aria-hidden="true" />
                                <span className="agenda-sr">{es ? state.es : state.en}</span>
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
