import { useMemo } from "react";
import Button from "../../components/ui/Button";
import { useKeptState } from "../../hooks/useScrollMemory";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { qualityBadges, requestKey, type Peticion } from "../peticiones/types";
import type { UsePeticionesReturn } from "../peticiones/usePeticiones";
import { Figures } from "./Cover";
import { formatWait, peopleCount, periodName, uploadedIn, type UploadedTitle } from "./types";
import { downloadedUploads, toUpload, waits } from "./useful";
import { Line, seasonOf, type OpenTitle } from "./UsefulCards";

interface UploadViewProps {
  /** Of the group being looked at. */
  requests: Peticion[];
  pet: Pick<UsePeticionesReturn, "loaded" | "error">;
  /** Missing on older servers. */
  uploaded: UploadedTitle[] | undefined;
  /** "2026-12" or "2026". */
  period: string;
  now: number;
  language: AppLanguage;
  onOpenRequests: (key?: string) => void;
  onOpenTitle: OpenTitle;
}

const FIRST_OPEN = 6;
const FIRST_UPLOADED = 8;

/** For who uploads: what to upload next, and how it went. */
export default function UploadView({ requests, pet, uploaded, period, now, language, onOpenRequests, onOpenTitle }: UploadViewProps) {
  const es = language === "es";
  const [all, setAll] = useKeptState("stats", "uploaded", () => false);
  const next = useMemo(() => toUpload(requests), [requests]);
  const took = useMemo(() => (uploaded ? waits(uploaded) : null), [uploaded]);
  const ups = useMemo(() => uploadedIn(period, uploaded ?? []), [period, uploaded]);
  const { known, some } = downloadedUploads(ups);
  /** A server that says it says so for each one, even if it is null. */
  const tells = uploaded != null && (uploaded.length === 0 || uploaded.some((u) => u.people !== undefined));
  const asked = es ? "Qué subir ahora" : "What to upload next";
  const went = es ? "Cómo ha ido lo que se ha subido" : "How the uploads went";
  return (
    <>
      <Figures
        figures={[
          { value: pet.loaded ? String(next.length) : "–", label: es ? "peticiones abiertas" : "open requests" },
          { value: known.length > 0 ? (es ? `${some} de ${known.length}` : `${some} of ${known.length}`) : "–", label: es ? "subidas que alguien ha descargado" : "uploads someone downloaded" },
          { value: took ? formatWait(took.half, es) : "–", label: es ? "de espera habitual" : "usual wait" },
        ]}
      />
      <div className="stats-pair">
        <section className="stats-card" aria-label={asked}>
          <div>
            <h2 className="stats-heading stats-heading--first">{asked}</h2>
            <p className="stats-muted">
              {pet.error ? (
                <span role="alert">{pet.error}</span>
              ) : !pet.loaded ? (
                es ? "Cargando peticiones…" : "Loading requests…"
              ) : next.length === 0 ? (
                es ? "No hay ninguna petición abierta." : "There are no open requests."
              ) : es ? (
                "Primero lo más votado y, a igualdad de votos, lo que más lleva esperando."
              ) : (
                "Most voted first and, with the same votes, the longest wait."
              )}
            </p>
          </div>
          {next.length > 0 && (
            <ul className="stats-lines">
              {next.slice(0, FIRST_OPEN).map((r) => {
                const open = () => onOpenRequests(requestKey(r));
                const votes = es ? `${r.votes} ${r.votes === 1 ? "voto" : "votos"}` : `${r.votes} ${r.votes === 1 ? "vote" : "votes"}`;
                const wants = qualityBadges(r).map((b) => b.label);
                const ago = formatWait(Math.max(0, now - r.created_at), es);
                return (
                  <Line
                    key={requestKey(r)}
                    title={r.title}
                    poster={r.poster_path}
                    open={open}
                    detail={seasonOf(r, es) + [votes, ...wants, es ? `espera desde hace ${ago}` : `waiting for ${ago}`].join(" · ")}
                  >
                    <Button size="sm" onClick={open} aria-label={es ? `Ver la petición de ${r.title}` : `See the request for ${r.title}`}>
                      {es ? "Ver" : "See"}
                    </Button>
                  </Line>
                );
              })}
            </ul>
          )}
          {next.length > FIRST_OPEN && (
            <Button size="sm" variant="ghost" onClick={() => onOpenRequests()}>
              {es ? `Ver las ${next.length} en Peticiones` : `See all ${next.length} in Requests`}
            </Button>
          )}
        </section>
        <section className="stats-card" aria-label={went}>
          <div>
            <h2 className="stats-heading stats-heading--first">{went}</h2>
            <p className="stats-muted">
              {!tells
                ? es ? "Saldrá cuando se actualice el servidor de peticiones de este grupo." : "It will show up once this group's request server is updated."
                : ups.length === 0
                  ? es ? `No se ha subido ninguna petición en ${periodName(period, es)}.` : `No requests were uploaded in ${periodName(period, es)}.`
                  : known.length === 0
                    ? es
                      ? "Aún no se puede decir: hace falta que participe más gente, y solo se sabe de lo subido desde el 20 de diciembre de 2026."
                      : "It can't be said yet: more people have to take part, and only uploads since 20 December 2026 are known."
                    : es
                      ? "Cuánta gente lo ha descargado, entre quienes suman sus descargas. De una serie cuentan todas las temporadas."
                      : "How many people downloaded it, among those who add their downloads. For a series, every season counts."}
            </p>
          </div>
          {known.length > 0 && (
            <ul className="stats-lines">
              {(all ? known : known.slice(0, FIRST_UPLOADED)).map((u) => {
                const ago = formatWait(Math.max(0, now - u.uploaded_at), es);
                return (
                  <Line
                    key={`${u.media_type}:${u.tmdb_id}:${u.season ?? ""}:${u.uploaded_at}`}
                    title={u.title}
                    poster={u.poster_path}
                    open={() => onOpenTitle(u.tmdb_id, u.media_type)}
                    detail={seasonOf(u, es) + (es ? `Subida hace ${ago}` : `Uploaded ${ago} ago`)}
                  >
                    <span className={u.people ? "stats-people" : "stats-people stats-muted"}>
                      {u.people ? peopleCount(u.people, es) : es ? "Nadie aún" : "Nobody yet"}
                    </span>
                  </Line>
                );
              })}
            </ul>
          )}
          {known.length > FIRST_UPLOADED && (
            <Button size="sm" onClick={() => setAll(!all)}>
              {all ? (es ? "Ver menos" : "Show fewer") : es ? `Ver las ${known.length}` : `See all ${known.length}`}
            </Button>
          )}
        </section>
      </div>
    </>
  );
}
