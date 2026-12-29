import "./peticionesAgenda.css";
import { Clapperboard, Tv2 } from "lucide-react";
import { AccountDot } from "../accounts/AccountTag";
import type { FtpAccountSummary } from "../accounts/types";
import { pill, seasonCode, stateOf, TMDB_IMG } from "./PeticionCard";
import { agendaOf, releaseCountdown, releaseDay, requestKey, type Peticion } from "./types";

interface PeticionesAgendaProps {
  requests: Peticion[];
  es: boolean;
  /** The FTP it was asked on, when there is more than one. */
  ftpOf: (r: Peticion) => FtpAccountSummary | undefined;
  onOpen: (r: Peticion) => void;
}

/** The future requests as a calendar: only the months with a release, then
 *  the ones without a date and the ones already out that no platform has. */
export default function PeticionesAgenda({ requests, es, ftpOf, onOpen }: PeticionesAgendaProps) {
  const locale = es ? "es-ES" : "en-GB";
  const title = (id: string, first: Peticion) => {
    if (id === "undated") return es ? "Sin fecha de estreno" : "No release date";
    if (id === "released") return es ? "Ya estrenadas, sin plataforma" : "Released, on no platform yet";
    const at = releaseDay(first.release_date);
    const month = at?.toLocaleDateString(locale, { month: "long" }) ?? "";
    return `${month.charAt(0).toUpperCase()}${month.slice(1)} ${at?.getFullYear() ?? ""}`;
  };
  return (
    <div className="agenda">
      {agendaOf(requests).map((g) => (
        <section key={g.id} data-agenda-group={g.id} aria-label={title(g.id, g.items[0])}>
          <h2>
            {title(g.id, g.items[0])} <span>{g.items.length}</span>
          </h2>
          <ul>
            {g.items.map((r) => {
              const at = releaseDay(r.release_date);
              const state = stateOf(r);
              const ftp = ftpOf(r);
              const season = seasonCode(r, es);
              const under =
                g.id === "released"
                  ? at?.toLocaleDateString(locale, { month: "short" })
                  : at?.toLocaleDateString(locale, { weekday: "short" });
              return (
                <li key={requestKey(r)}>
                  <button type="button" className="agenda-row" onClick={() => onOpen(r)}>
                    <span className="agenda-day">
                      {at ? (
                        <>
                          <b>{at.getDate()}</b>
                          <span>{under}</span>
                        </>
                      ) : (
                        <b aria-hidden="true">?</b>
                      )}
                    </span>
                    {r.poster_path ? (
                      <img className="agenda-poster" src={`${TMDB_IMG}${r.poster_path}`} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span className="agenda-poster">
                        {r.media_type === "tv" ? <Tv2 size={20} aria-hidden="true" /> : <Clapperboard size={20} aria-hidden="true" />}
                      </span>
                    )}
                    <span className="agenda-text">
                      <strong>
                        {r.title}
                        {season && ` · ${season}`}
                      </strong>
                      <span className="agenda-meta">
                        {releaseCountdown(r, es)} · {r.votes} {r.votes === 1 ? (es ? "voto" : "vote") : es ? "votos" : "votes"}
                      </span>
                      <span className="agenda-tags">
                        <span style={{ ...pill, boxShadow: "none", background: state.background }}>
                          <state.icon size={12} strokeWidth={2.6} aria-hidden="true" />
                          {es ? state.es : state.en}
                        </span>
                        {ftp && (
                          <span className="agenda-meta agenda-ftp">
                            <AccountDot color={ftp.color} size={7} />
                            {ftp.name}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
