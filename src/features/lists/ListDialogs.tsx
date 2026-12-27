import { useBackClose } from "../../lib/backClose";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Plus, Search, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { formInputStandard } from "../../lib/formStyles";
import { call } from "../../lib/transport";
import { todayIso } from "../discover/discoverState";
import { errorMessage } from "../peticiones/types";
import type { TmdbSearchResult } from "../peticiones/usePeticiones";
import { itemKey, MAX_LIST_NAME, type SharedList } from "./types";

const TMDB_IMG = "https://image.tmdb.org/t/p/w154";

function Dialog({ title, es, onClose, children }: { title: string; es: boolean; onClose: () => void; children: ReactNode }) {
  useBackClose(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="lists-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lists-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <IconButton icon={X} variant="ghost" size="sm" label={es ? "Cerrar" : "Close"} onClick={onClose} />
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A new list, or the name and last day of one. `onSave` throws to stay open. */
export function ListForm({
  es,
  list,
  onSave,
  onClose,
}: {
  es: boolean;
  list?: SharedList;
  onSave: (name: string, until: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(list?.name ?? "");
  const [until, setUntil] = useState(list?.until ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave(name.trim(), until || null);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={list ? (es ? "Editar la lista" : "Edit list") : es ? "Nueva lista" : "New list"} es={es} onClose={onClose}>
      <form className="lists-form" onSubmit={(e) => void submit(e)}>
        <label>
          {es ? "Nombre" : "Name"}
          <input
            autoFocus
            value={name}
            maxLength={MAX_LIST_NAME}
            onChange={(e) => setName(e.target.value)}
            placeholder={es ? "Para ver en Navidad" : "To watch at Christmas"}
            style={formInputStandard}
          />
        </label>
        <label>
          {es ? "Último día para votar (opcional)" : "Last day to vote (optional)"}
          <input type="date" value={until} min={todayIso()} onChange={(e) => setUntil(e.target.value)} style={formInputStandard} />
        </label>
        {!list && (
          <p>
            {es
              ? "La verá todo el grupo. En la app también se ve quién ha votado cada título."
              : "The whole group will see it. In the app, everyone also sees who voted for each title."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button variant="ghost" onClick={onClose}>
            {es ? "Cancelar" : "Cancel"}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {list ? (es ? "Guardar" : "Save") : es ? "Crear lista" : "Create list"}
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

/** Search TMDB and add as many titles as wanted. `onAdd` throws if it can't. */
export function AddTitles({
  es,
  list,
  onAdd,
  onClose,
}: {
  es: boolean;
  list: SharedList;
  onAdd: (mediaType: "movie" | "tv", tmdbId: number) => Promise<void>;
  onClose: () => void;
}) {
  const [type, setType] = useState<"movie" | "tv">("movie");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ type: "movie" | "tv"; results: TmdbSearchResult[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const search = async (mediaType: "movie" | "tv") => {
    if (!query.trim()) return;
    const id = ++latest.current;
    setSearching(true);
    setError("");
    try {
      const results = await call<TmdbSearchResult[]>("search_tmdb", { query: query.trim(), mediaType });
      if (id === latest.current) setFound({ type: mediaType, results });
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      if (id === latest.current) setSearching(false);
    }
  };

  const add = async (mediaType: "movie" | "tv", tmdbId: number) => {
    setAdding(`${mediaType}:${tmdbId}`);
    setError("");
    try {
      await onAdd(mediaType, tmdbId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAdding(null);
    }
  };

  const there = new Map(list.items.map((i) => [itemKey(i), i]));
  return (
    <Dialog title={es ? "Añadir título" : "Add title"} es={es} onClose={onClose}>
      <form
        className="lists-search"
        onSubmit={(e) => {
          e.preventDefault();
          void search(type);
        }}
      >
        <div className="lists-kinds">
          {(["movie", "tv"] as const).map((kind) => (
            <Button
              key={kind}
              size="sm"
              aria-pressed={type === kind}
              variant={type === kind ? "primary" : "secondary"}
              onClick={() => {
                setType(kind);
                void search(kind);
              }}
            >
              {kind === "movie" ? (es ? "Película" : "Movie") : es ? "Serie" : "Series"}
            </Button>
          ))}
        </div>
        <div className="lists-query">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={es ? "Título, enlace de TMDB o id de IMDb" : "Title, TMDB link or IMDb id"}
            aria-label={es ? "Buscar un título" : "Search a title"}
            style={formInputStandard}
          />
          <Button type="submit" variant="primary" icon={Search} disabled={searching || !query.trim()}>
            {searching ? (es ? "Buscando…" : "Searching…") : es ? "Buscar" : "Search"}
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="lists-note">
          {error}
        </p>
      )}
      {found?.results.length === 0 && !searching && <p className="lists-note">{es ? "No hay resultados." : "No results."}</p>}
      <ul className="lists-results">
        {found?.results.map((r) => {
          const mediaType = r.media_type ?? found.type;
          const key = `${mediaType}:${r.id}`;
          const item = there.get(key);
          const title = es ? r.title : (r.title_en ?? r.title);
          return (
            <li key={key}>
              <Poster path={r.poster_path ?? null} />
              <span>
                <strong>{title}</strong>
                <small>{r.release_date?.slice(0, 4)}</small>
              </span>
              {item?.voted_by_me ? (
                <span className="lists-there">
                  <Check size={14} aria-hidden="true" />
                  {es ? "En la lista" : "On the list"}
                </span>
              ) : (
                <Button
                  size="sm"
                  icon={Plus}
                  disabled={adding != null}
                  aria-label={`${item ? (es ? "Votar" : "Vote") : es ? "Añadir" : "Add"}: ${title}`}
                  onClick={() => void add(mediaType, r.id)}
                >
                  {item ? (es ? "Votar" : "Vote") : es ? "Añadir" : "Add"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}

export function Poster({ path }: { path: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!path || broken) return <span className="lists-poster" />;
  return <img className="lists-poster" src={`${TMDB_IMG}${path}`} alt="" loading="lazy" onError={() => setBroken(true)} />;
}
