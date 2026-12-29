import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Download, ThumbsUp } from "lucide-react";
import { pushToast } from "../../components/Toaster";
import { useKeptState } from "../../hooks/useScrollMemory";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { MAX_HAVE, readPrefs, writePrefs } from "../../utils/userPrefs";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { mediaKey } from "../discover/discoverState";
import PeticionVoteDialog from "../peticiones/PeticionVoteDialog";
import { requestKey, type Peticion, type PeticionWish } from "../peticiones/types";
import type { UsePeticionesReturn } from "../peticiones/usePeticiones";
import { rememberQuality } from "../peticiones/WishFields";
import { Poster } from "./Cover";
import { formatWait, peopleCount, type TopTitle } from "./types";
import { MIN_WAITS, waitsText, type Waits } from "./useful";

export type OpenTitle = (tmdbId: number, mediaType: "movie" | "tv") => void;

/** Not to be offered again, on any of their devices. */
function sayHave(key: string, title: string, es: boolean) {
  const before = readPrefs().have;
  writePrefs({ have: [...before.filter((k) => k !== key), key].slice(-MAX_HAVE) });
  pushToast({
    kind: "info",
    title: es ? "No te lo volveré a ofrecer aquí" : "It won't be offered here again",
    subject: title,
    action: { label: es ? "Deshacer" : "Undo", onClick: () => writePrefs({ have: readPrefs().have.filter((k) => k !== key) }) },
  });
}

/** Folded until asked for; opens by itself when `open` turns true. */
export function Fold({ title, hint, open, children }: { title: string; hint: string; open?: boolean; children: ReactNode }) {
  const [shown, setShown] = useKeptState("stats", title, () => Boolean(open));
  useEffect(() => {
    if (open) setShown(true);
  }, [open, setShown]);
  return (
    <details className="stats-fold" open={shown} onToggle={(e) => e.target === e.currentTarget && setShown(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        <span>
          <strong>{title}</strong>
          <span className="stats-muted">{hint}</span>
        </span>
      </summary>
      {shown && <div className="stats-fold-body">{children}</div>}
    </details>
  );
}

/** Label, bar and figure, one per line. */
export function Bars({ rows }: { rows: { label: string; value: number; text: string }[] }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return (
    <dl className="stats-bars">
      {rows.map((r, i) => (
        <div key={i}>
          <dt title={r.label}>{r.label}</dt>
          <dd>
            <span className="stats-bars-track" aria-hidden="true">
              <i className="stats-fill-0" style={{ width: `${(r.value / most) * 100}%`, minWidth: r.value > 0 ? 3 : 0 }} />
            </span>
            <span>{r.text}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What the group downloads and this person doesn't have. */
export function Missing({ titles, language, onOpenTitle }: { titles: TopTitle[]; language: AppLanguage; onOpenTitle: OpenTitle }) {
  const es = language === "es";
  return (
    <section className="stats-block" aria-label={es ? "Lo que descarga el grupo y a ti te falta" : "What the group downloads and you're missing"}>
      <div>
        <h2 className="stats-heading stats-heading--first">{es ? "Lo que descarga el grupo y a ti te falta" : "What the group downloads and you're missing"}</h2>
        <p className="stats-muted">{es ? "Está en el FTP y no lo has descargado con BoxTeam." : "It's on the FTP and you haven't downloaded it with BoxTeam."}</p>
      </div>
      {titles.length === 0 ? (
        <p className="stats-muted">{es ? "Nada: ya tienes todo lo más descargado que sigue en el FTP." : "Nothing: you have all the most downloaded that is still on the FTP."}</p>
      ) : (
        <ul className="stats-missing">
          {titles.map((t) => {
            const open = () => onOpenTitle(t.tmdb_id, t.media_type);
            return (
              <li key={mediaKey(t.media_type, t.tmdb_id)}>
                <button type="button" className="stats-missing-title" onClick={open}>
                  <Poster title={t.title} poster={t.poster_path} />
                  <span className="stats-rail-name">{t.title}</span>
                  <span className="stats-muted">{peopleCount(t.people, es)}</span>
                </button>
                <div className="stats-missing-row">
                  <Button size="sm" icon={Download} onClick={open} aria-label={es ? `Descargar ${t.title}` : `Download ${t.title}`}>
                    {es ? "Descargar" : "Download"}
                  </Button>
                  <HaveButton title={t.title} titleKey={mediaKey(t.media_type, t.tmdb_id)} es={es} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function HaveButton({ title, titleKey, es }: { title: string; titleKey: string; es: boolean }) {
  return (
    <Button size="sm" variant="ghost" onClick={() => sayHave(titleKey, title, es)} aria-label={es ? `Ya tengo ${title}` : `I have ${title}`}>
      {es ? "Ya lo tengo" : "I have it"}
    </Button>
  );
}

/** A poster, the title with a line under it, and what to do. */
export function Line({ title, poster, detail, open, children }: { title: string; poster: string | null; detail: string; open: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" onClick={open}>
        <span className="stats-title-poster">
          <Poster title={title} poster={poster} />
        </span>
        <span className="stats-title-name">
          {title}
          <span className="stats-muted">{detail}</span>
        </span>
      </button>
      {children}
    </li>
  );
}

export const seasonOf = (r: Pick<Peticion, "season">, es: boolean) => (r.season == null ? "" : `${es ? "Temporada" : "Season"} ${r.season} · `);

const FIRST_READY = 5;

/** Asked for, uploaded and still not downloaded. */
export function Ready({ requests, now, language, onOpenTitle }: { requests: Peticion[]; now: number; language: AppLanguage; onOpenTitle: OpenTitle }) {
  const es = language === "es";
  const [all, setAll] = useKeptState("stats", "ready", () => false);
  if (requests.length === 0) return null;
  const n = requests.length;
  return (
    <section className="stats-card" aria-label={es ? "Pediste esto y ya está" : "You asked for this and it's here"}>
      <div>
        <h2 className="stats-heading stats-heading--first">{es ? "Pediste esto y ya está" : "You asked for this and it's here"}</h2>
        <p className="stats-muted">
          {es
            ? n === 1 ? "Un título que pediste o votaste, subido y sin descargar." : `${n} títulos que pediste o votaste, subidos y sin descargar.`
            : n === 1 ? "One title you asked for or voted, uploaded and not downloaded." : `${n} titles you asked for or voted, uploaded and not downloaded.`}
        </p>
      </div>
      <ul className="stats-lines">
        {(all ? requests : requests.slice(0, FIRST_READY)).map((r) => {
          const open = () => onOpenTitle(r.tmdb_id, r.media_type);
          const ago = formatWait(Math.max(0, now - (r.uploaded_at ?? r.updated_at)), es);
          return (
            <Line key={requestKey(r)} title={r.title} poster={r.poster_path} open={open} detail={seasonOf(r, es) + (es ? `Subida hace ${ago}` : `Uploaded ${ago} ago`)}>
              <IconButton variant="primary" icon={Download} label={es ? `Descargar ${r.title}` : `Download ${r.title}`} onClick={open} />
              <HaveButton title={r.title} titleKey={mediaKey(r.media_type, r.tmdb_id)} es={es} />
            </Line>
          );
        })}
      </ul>
      {n > FIRST_READY && (
        <Button size="sm" onClick={() => setAll(!all)}>
          {all ? (es ? "Ver menos" : "Show fewer") : es ? `Ver los ${n}` : `See all ${n}`}
        </Button>
      )}
    </section>
  );
}

export function WaitCard({ waits, es }: { waits: Waits | null; es: boolean }) {
  const labels = es
    ? ["En un día", "1 o 2 días", "De 3 a 7 días", "Hasta 4 semanas", "Más tiempo"]
    : ["Within a day", "1 or 2 days", "3 to 7 days", "Up to 4 weeks", "Longer"];
  return (
    <section className="stats-card" aria-label={es ? "¿Cuánto tarda una petición?" : "How long does a request take?"}>
      <div>
        <h3 className="stats-card-title">{es ? "¿Cuánto tarda una petición?" : "How long does a request take?"}</h3>
        <p className="stats-muted">
          {waits
            ? waitsText(waits, es)
            : es ? `Se sabrá cuando se hayan subido al menos ${MIN_WAITS} peticiones.` : `We'll know once at least ${MIN_WAITS} requests have been uploaded.`}
        </p>
      </div>
      {waits && (
        <>
          <Bars rows={waits.buckets.map((n, i) => ({ label: labels[i], value: n, text: String(n) }))} />
          <p className="stats-muted">{es ? `De las últimas ${waits.total} peticiones subidas, en poco más de un año como mucho.` : `Out of the last ${waits.total} uploaded requests, going back just over a year at most.`}</p>
        </>
      )}
    </section>
  );
}

const FIRST_VOTES = 3;

/** Requests of others that this person can push up. */
export function VoteCard({ requests, now, pet, language, onOpenRequests }: { requests: Peticion[]; now: number; pet: UsePeticionesReturn; language: AppLanguage; onOpenRequests: (key?: string) => void }) {
  const es = language === "es";
  const [voting, setVoting] = useState<Peticion | null>(null);
  const saving = useRef(false);
  const save = async (r: Peticion, wish: PeticionWish) => {
    if (saving.current) return;
    saving.current = true;
    const result = await pet.vote(r, wish);
    saving.current = false;
    setVoting(null);
    if (!result) return;
    if (result.outcome === "already_voted") {
      pushToast({ kind: "info", title: es ? "Ya está pedida y no se puede cambiar" : "Already requested: it can't be changed", subject: r.title });
      return;
    }
    rememberQuality(wish.quality);
    pushToast({ kind: "success", title: es ? "Voto sumado" : "Vote added", subject: r.title });
  };
  return (
    <section className="stats-card" aria-label={es ? "Tu voto cuenta" : "Your vote counts"}>
      <div>
        <h3 className="stats-card-title">{es ? "Tu voto cuenta" : "Your vote counts"}</h3>
        <p className="stats-muted">
          {pet.error && <span role="alert">{pet.error}</span>}
          {!pet.error && (!pet.loaded
            ? es ? "Cargando peticiones…" : "Loading requests…"
            : requests.length > 0
              ? es ? "Peticiones abiertas que aún no has votado." : "Open requests you haven't voted yet."
              : es ? "No queda ninguna petición abierta por votar." : "There are no open requests left to vote.")}
        </p>
      </div>
      {requests.length > 0 && (
        <ul className="stats-lines">
          {requests.slice(0, FIRST_VOTES).map((r) => {
            const votes = es ? `${r.votes} ${r.votes === 1 ? "voto" : "votos"}` : `${r.votes} ${r.votes === 1 ? "vote" : "votes"}`;
            const ago = formatWait(Math.max(0, now - r.created_at), es);
            return (
              <Line key={requestKey(r)} title={r.title} poster={r.poster_path} open={() => onOpenRequests(requestKey(r))} detail={`${seasonOf(r, es)}${votes} · ${es ? `espera desde hace ${ago}` : `waiting for ${ago}`}`}>
                <Button size="sm" icon={ThumbsUp} disabled={pet.busyKey === requestKey(r)} onClick={() => setVoting(r)} aria-label={es ? `Votar ${r.title}` : `Vote ${r.title}`}>
                  {es ? "Votar" : "Vote"}
                </Button>
              </Line>
            );
          })}
        </ul>
      )}
      {requests.length > FIRST_VOTES && (
        <Button size="sm" variant="ghost" onClick={() => onOpenRequests()}>
          {es ? `Ver las ${requests.length} en Peticiones` : `See all ${requests.length} in Requests`}
        </Button>
      )}
      {voting && (
        <PeticionVoteDialog language={language} request={voting} busy={pet.busyKey === requestKey(voting)} onSave={(wish) => void save(voting, wish)} onClose={() => setVoting(null)} />
      )}
    </section>
  );
}
