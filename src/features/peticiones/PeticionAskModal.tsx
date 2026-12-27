import { useBackClose } from "../../lib/backClose";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Search, ThumbsUp, X } from "lucide-react";
import Button from "../../components/ui/Button";
import Toggle from "../../components/Toggle";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { formInputStandard, formSelectStandard } from "../../lib/formStyles";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { TmdbSeason } from "../watchlist/types";
import { usePeticionesLinks } from "./usePeticionesAccount";
import { errorMessage, isOpen, isVoteFixed, type AskResult, type Peticion, type PeticionStatus, type PeticionWish } from "./types";
import WishFields, { initialWish, rememberQuality, wishChanged } from "./WishFields";
import type { TmdbSearchResult } from "./usePeticiones";
import { canAutodl, saveAutodlDefault, savedAutodlDefault, setPeticionAutodl } from "./autodl";
import AutodlProfileField from "./AutodlProfileField";
import { useFtpAccounts } from "../accounts/accountsStore";

/** FTP last asked on, when there are several. */
const FTP_KEY = "boxteam.peticiones.ftp";

function initialFtp(accounts: number[]): number {
  try {
    const saved = Number(localStorage.getItem(FTP_KEY));
    if (accounts.includes(saved)) return saved;
  } catch {
    /* storage off */
  }
  return accounts[0];
}

const TMDB_IMG = "https://image.tmdb.org/t/p/w154";

const STATUS_WORD: Record<PeticionStatus, { es: string; en: string }> = {
  pending: { es: "pendiente", en: "pending" },
  accepted: { es: "aceptada", en: "accepted" },
  uploaded: { es: "subida", en: "uploaded" },
  rejected: { es: "rechazada", en: "rejected" },
};

/** "Pedida · 3 votos · la has votado" for one existing request. */
function describe(p: Peticion, es: boolean): string {
  const parts = [
    p.waiting
      ? es ? "La has pedido y falta que la aprueben" : "You asked for it and it needs approval"
      : es ? `Ya pedida (${STATUS_WORD[p.status].es})` : `Already requested (${STATUS_WORD[p.status].en})`,
    es ? `${p.votes} ${p.votes === 1 ? "voto" : "votos"}` : `${p.votes} ${p.votes === 1 ? "vote" : "votes"}`,
  ];
  if (p.waiting) return parts[0];
  if (p.voted_by_me) parts.push(es ? "la has votado" : "you voted");
  return parts.join(" · ");
}

interface PeticionAskModalProps {
  language: AppLanguage;
  search: (query: string, mediaType: "movie" | "tv") => Promise<TmdbSearchResult[]>;
  seasons: (tmdbId: number) => Promise<TmdbSeason[]>;
  /** FTP accounts to ask through. With one there is nothing to choose. */
  accounts: number[];
  onAsk: (accountId: number, mediaType: "movie" | "tv", tmdbId: number, season: number | null, wish: PeticionWish) => Promise<AskResult>;
  onDone: (result: AskResult) => void;
  onClose: () => void;
  /** Opens straight on this title (Descubrir): no search step, and going
   *  back closes the modal. */
  initial?: TmdbSearchResult;
  /** Season chosen on opening; the last one without it. */
  initialSeason?: number;
  /** Opens with this search already done. */
  initialSearch?: { query: string; mediaType: "movie" | "tv" };
}

/** Search TMDB, pick a title (and a season for series), ask for it. When
 *  someone already asked for it the server adds the user's vote instead. */
export default function PeticionAskModal({
  language,
  search,
  seasons,
  accounts,
  onAsk,
  onDone,
  onClose,
  initial,
  initialSeason,
  initialSearch,
}: PeticionAskModalProps) {
  useBackClose(onClose);
  const es = language === "es";
  const isMobile = useIsMobile();
  const [mediaType, setMediaType] = useState<"movie" | "tv">(initial?.media_type ?? initialSearch?.mediaType ?? "movie");
  const [ftp, setFtpState] = useState(() => initialFtp(accounts));
  const ftpAccounts = useFtpAccounts();
  const setFtp = (id: number) => {
    setFtpState(id);
    try {
      localStorage.setItem(FTP_KEY, String(id));
    } catch {
      /* storage off */
    }
  };
  const { links } = usePeticionesLinks();
  /** Set when it goes out in an admin's name. */
  const through = links.find((l) => l.account_id === ftp)?.through;
  const [query, setQuery] = useState(initialSearch?.query ?? "");
  const [results, setResults] = useState<TmdbSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [autodl, setAutodlState] = useState(savedAutodlDefault);
  const [autodlProfile, setAutodlProfile] = useState<number | null>(null);
  const setAutodl = (on: boolean) => {
    setAutodlState(on);
    saveAutodlDefault(on);
  };
  const [selected, setSelected] = useState<TmdbSearchResult | null>(null);
  const [seasonList, setSeasonList] = useState<TmdbSeason[] | null>(null);
  const [season, setSeason] = useState<number>(1);
  const [wish, setWish] = useState<PeticionWish>(() => initialWish(null));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // Every request of that FTP (any state), so results can say what was
  // already asked there.
  const [existing, setExisting] = useState<Peticion[]>([]);

  useEffect(() => {
    let alive = true;
    setExisting([]);
    call<Peticion[]>("list_peticiones", { accountId: ftp, filter: "all" })
      .then((list) => {
        if (alive) setExisting(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ftp]);

  const requestsFor = (type: "movie" | "tv", tmdbId: number) =>
    existing.filter((p) => p.media_type === type && p.tmdb_id === tmdbId);

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runSearch = async () => {
    if (!query.trim()) return;
    setSearching(true);
    setError("");
    setResults([]);
    try {
      const found = await search(query.trim(), mediaType);
      setResults(found);
      if (found.length === 0) setError(es ? "No hay resultados." : "No results.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSearching(false);
    }
  };

  const pick = async (r: TmdbSearchResult) => {
    const type = r.media_type ?? mediaType;
    setMediaType(type);
    setSelected(r);
    setError("");
    setSeasonList(null);
    if (type === "tv") {
      try {
        const list = await seasons(r.id);
        setSeasonList(list);
        const start = list.find((s) => s.season_number === initialSeason) ?? list[list.length - 1];
        setSeason(start ? start.season_number : 1);
      } catch (e) {
        setError(errorMessage(e));
        setSeasonList([]);
      }
    }
  };

  useEffect(() => {
    if (initial) void pick(initial);
    else if (initialSearch) void runSearch();
    // Only the title the modal opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Back from a title: to the search, or out when there was none. */
  const back = () => {
    if (initial) {
      onClose();
      return;
    }
    setSelected(null);
    setError("");
  };

  const confirm = async () => {
    if (!selected) return;
    setSending(true);
    setError("");
    try {
      const result = await onAsk(ftp, mediaType, selected.id, mediaType === "tv" ? season : null, wish);
      rememberQuality(wish.quality);
      onDone(result);
      if (autodlActive && autodlProfile != null && canAutodl(result.request)) {
        // The request already exists: a failure here only loses the mark,
        // which the card's switch can set again.
        try {
          await setPeticionAutodl(result.request, true, autodlProfile);
        } catch (e) {
          pushToast({
            kind: "error",
            title: es ? "No se pudo activar la descarga automática" : "Could not turn on auto-download",
            subject: errorMessage(e),
          });
        }
      }
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  const titleOf = (r: TmdbSearchResult) => (es ? r.title : (r.title_en ?? r.title));
  const tvNeedsSeason = mediaType === "tv" && (seasonList === null || seasonList.length === 0);
  const match = selected
    ? requestsFor(mediaType, selected.id).find((p) => (mediaType === "tv" ? p.season === season : true)) ?? null
    : null;
  const alreadyVoted = !!match && isOpen(match.status) && match.voted_by_me;
  // On a title already voted the form shows that vote, and saving changes it.
  const votedMatch = alreadyVoted ? match : null;
  const fixed = votedMatch != null && isVoteFixed(votedMatch, through);
  const votedId = votedMatch?.id ?? null;
  useEffect(() => {
    setWish(initialWish(votedMatch));
    // Another title or season; a reload of the same one keeps what's typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [votedId, selected?.id, ftp]);
  const willVote = !!match && isOpen(match.status) && !match.voted_by_me;
  const offerAutodl = !alreadyVoted && match?.status !== "rejected";
  const autodlActive = autodl && offerAutodl;

  const chip = (active: boolean): React.CSSProperties => ({
    border: "none",
    borderRadius: "var(--radius-full)",
    padding: "5px 12px",
    cursor: "pointer",
    fontSize: 12.5,
    fontWeight: 600,
    background: active ? "var(--color-primary)" : "var(--color-surface-2)",
    color: active ? "#fff" : "var(--color-text-muted)",
    transition: "background 0.15s ease",
  });

  const body = (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.7)",
        backdropFilter: "blur(4px)",
        zIndex: 1000,
        display: "flex",
        alignItems: isMobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: isMobile ? 0 : 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={es ? "Pedir un título" : "Request a title"}
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 600,
          maxHeight: isMobile ? "88dvh" : "85vh",
          boxSizing: "border-box",
          paddingBottom: isMobile ? "env(safe-area-inset-bottom, 0px)" : undefined,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "14px 16px",
            borderBottom: "1px solid var(--color-border)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          {selected && (
            <button
              type="button"
              onClick={back}
              aria-label={es ? "Volver" : "Back"}
              style={iconBtn}
            >
              <ArrowLeft size={17} />
            </button>
          )}
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "var(--color-text)", flex: 1 }}>
            {es ? "Pedir un título" : "Request a title"}
          </h2>
          <button type="button" onClick={onClose} aria-label={es ? "Cerrar" : "Close"} style={iconBtn}>
            <X size={18} />
          </button>
        </div>

        {accounts.length > 1 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
              padding: "10px 16px",
              borderBottom: "1px solid var(--color-border)",
            }}
          >
            <label htmlFor="peticion-ftp" style={labelStyle}>
              {es ? "¿A qué FTP se lo pides?" : "Which FTP do you ask?"}
            </label>
            <select
              id="peticion-ftp"
              value={ftp}
              disabled={sending}
              onChange={(e) => setFtp(Number(e.target.value))}
              style={{ ...formSelectStandard, width: "auto", flex: "1 1 160px", minWidth: 0 }}
            >
              {accounts.map((id) => (
                <option key={id} value={id}>
                  {ftpAccounts.find((a) => a.id === id)?.name ?? "FTP"}
                </option>
              ))}
            </select>
          </div>
        )}

        {selected ? (
          <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16, overflowY: "auto" }}>
            <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
              {selected.poster_path ? (
                <img
                  src={`${TMDB_IMG}${selected.poster_path}`}
                  alt=""
                  style={{ width: 76, borderRadius: "var(--radius)", flexShrink: 0 }}
                />
              ) : (
                <div style={{ ...posterStub, width: 76, height: 114 }} />
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: "var(--color-text)", overflowWrap: "anywhere" }}>
                  {titleOf(selected)}
                </div>
                <div style={{ fontSize: 13, color: "var(--color-text-muted)", marginTop: 2 }}>
                  {[selected.release_date?.slice(0, 4), mediaType === "tv" ? (es ? "Serie" : "Series") : es ? "Película" : "Movie"]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
            </div>

            {mediaType === "tv" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label htmlFor="peticion-season" style={labelStyle}>
                  {es ? "Temporada" : "Season"}
                </label>
                {seasonList === null ? (
                  <span style={muted}>{es ? "Cargando temporadas…" : "Loading seasons…"}</span>
                ) : seasonList.length === 0 ? (
                  <span style={muted}>
                    {es ? "TMDB no tiene temporadas para esta serie." : "TMDB has no seasons for this show."}
                  </span>
                ) : (
                  <select
                    id="peticion-season"
                    value={season}
                    onChange={(e) => setSeason(Number(e.target.value))}
                    style={formSelectStandard}
                  >
                    {seasonList.map((s) => {
                      const asked = selected ? requestsFor("tv", selected.id).find((p) => p.season === s.season_number) : undefined;
                      return (
                        <option key={s.season_number} value={s.season_number}>
                          {s.name || `${es ? "Temporada" : "Season"} ${s.season_number}`}
                          {s.air_date ? ` (${s.air_date.slice(0, 4)})` : ""}
                          {asked ? ` · ${es ? "ya pedida" : "already requested"}${asked.voted_by_me ? (es ? ", votada" : ", voted") : ""}` : ""}
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>
            )}

            {match ? (
              <div
                role="status"
                style={{
                  ...muted,
                  display: "flex",
                  gap: 8,
                  alignItems: "flex-start",
                  padding: "10px 12px",
                  borderRadius: "var(--radius)",
                  background: "color-mix(in srgb, var(--color-primary) 10%, transparent)",
                  color: "var(--color-text)",
                }}
              >
                <ThumbsUp size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2, color: "var(--color-primary)" }} />
                <span>
                  {describe(match, es)}.{" "}
                  {fixed
                    ? es ? "Ya no se puede cambiar." : "It can't be changed any more."
                    : alreadyVoted
                    ? es ? "Puedes cambiar la calidad o la nota." : "You can change the quality or the note."
                    : willVote
                      ? es ? "Al pulsar Votar sumas tu voto." : "Press Vote to add yours."
                      : match.status === "uploaded"
                        ? es ? "Ya debería estar en el FTP." : "It should already be on the FTP."
                        : match.reject_reason
                          ? `${es ? "Motivo" : "Reason"}: ${match.reject_reason}`
                          : ""}
                </span>
              </div>
            ) : (
              <p style={{ ...muted, margin: 0 }}>
                {es
                  ? "Si alguien ya lo ha pedido, sumas tu voto a su petición."
                  : "If someone already asked for it, your vote is added to theirs."}
              </p>
            )}

            {!fixed && <WishFields language={language} value={wish} onChange={setWish} />}
            {through && !alreadyVoted && (
              <p style={{ ...muted, margin: 0 }}>
                {through.approval
                  ? es
                    ? `Se pide en nombre de ${through.username}, cuando un administrador la apruebe.`
                    : `It is requested in ${through.username}'s name, once an admin approves it.`
                  : es
                    ? `Se pide en nombre de ${through.username}.`
                    : `It is requested in ${through.username}'s name.`}
              </p>
            )}

            {offerAutodl && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: "var(--radius)",
                  background: "var(--color-surface-2)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, color: "var(--color-text)", fontWeight: 600 }}>
                    {es ? "Descargar automáticamente cuando esté" : "Download automatically when it's there"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 2, lineHeight: 1.4 }}>
                    {es
                      ? "Cuando se suba al FTP, se descarga sola con este perfil de calidad. No se añade a Seguimiento."
                      : "Once it's on the FTP it downloads by itself with this quality profile. It isn't added to Seguimiento."}
                  </div>
                </div>
                <Toggle
                  label={es ? "Descargar automáticamente cuando esté" : "Download automatically when it's there"}
                  checked={autodl}
                  onChange={setAutodl}
                />
              </div>
            )}
            {autodlActive && (
              <AutodlProfileField language={language} value={autodlProfile} onChange={setAutodlProfile} />
            )}

            {error && <div style={{ color: "var(--color-danger)", fontSize: 13 }}>{error}</div>}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="ghost" onClick={back}>
                {es ? "Cancelar" : "Cancel"}
              </Button>
              <Button
                variant="primary"
                disabled={sending || tvNeedsSeason || (votedMatch != null && !wishChanged(votedMatch, wish)) || (autodlActive && autodlProfile == null)}
                onClick={() => void confirm()}
              >
                {sending
                  ? es ? "Enviando…" : "Sending…"
                  : alreadyVoted
                    ? es ? "Guardar cambios" : "Save changes"
                    : willVote
                      ? es ? "Votar" : "Vote"
                      : es ? "Pedir" : "Request"}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div
              style={{
                padding: "12px 16px",
                borderBottom: "1px solid var(--color-border)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" style={chip(mediaType === "movie")} onClick={() => setMediaType("movie")}>
                  {es ? "Película" : "Movie"}
                </button>
                <button type="button" style={chip(mediaType === "tv")} onClick={() => setMediaType("tv")}>
                  {es ? "Serie" : "Series"}
                </button>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                  <Search
                    size={15}
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 11,
                      top: "50%",
                      transform: "translateY(-50%)",
                      color: "var(--color-text-muted)",
                      pointerEvents: "none",
                    }}
                  />
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void runSearch();
                    }}
                    placeholder={es ? "Título, enlace de TMDB o id de IMDb" : "Title, TMDB link or IMDb id"}
                    aria-label={es ? "Buscar" : "Search"}
                    style={{ ...formInputStandard, width: "100%", paddingLeft: 34, boxSizing: "border-box" }}
                  />
                </div>
                <Button variant="primary" disabled={searching || !query.trim()} onClick={() => void runSearch()}>
                  {searching ? (es ? "Buscando…" : "Searching…") : es ? "Buscar" : "Search"}
                </Button>
              </div>
            </div>
            {error && <div style={{ padding: "10px 16px", ...muted }}>{error}</div>}
            <div style={{ overflowY: "auto", flex: 1 }}>
              {results.map((r) => (
                <button
                  key={`${r.media_type ?? mediaType}-${r.id}`}
                  type="button"
                  onClick={() => void pick(r)}
                  style={{
                    display: "flex",
                    gap: 12,
                    alignItems: "center",
                    width: "100%",
                    padding: "10px 16px",
                    background: "transparent",
                    border: "none",
                    borderBottom: "1px solid var(--color-border)",
                    cursor: "pointer",
                    textAlign: "left",
                    transition: "background 0.15s ease",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--color-surface-2)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                  }}
                >
                  {r.poster_path ? (
                    <img
                      loading="lazy"
                      src={`${TMDB_IMG}${r.poster_path}`}
                      alt=""
                      style={{ width: 40, height: 60, objectFit: "cover", borderRadius: 4, flexShrink: 0 }}
                    />
                  ) : (
                    <div style={{ ...posterStub, width: 40, height: 60 }} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: "var(--color-text)", fontSize: 14, overflowWrap: "anywhere" }}>
                      {titleOf(r)}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 2 }}>
                      {r.release_date?.slice(0, 4)}
                      {r.vote_average ? ` · ★ ${r.vote_average.toFixed(1)}` : ""}
                    </div>
                    <ExistingNote list={requestsFor(r.media_type ?? mediaType, r.id)} es={es} />
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(body, document.body);
}

/** Under a search result: what was already asked for this title. */
function ExistingNote({ list, es }: { list: Peticion[]; es: boolean }) {
  if (list.length === 0) return null;
  const voted = list.some((p) => p.voted_by_me && isOpen(p.status));
  const text =
    list.length === 1 && list[0].season == null
      ? describe(list[0], es)
      : `${es ? "Ya pedidas" : "Already requested"}: ${list
          .slice()
          .sort((a, b) => (a.season ?? 0) - (b.season ?? 0))
          .map((p) => `${es ? "T" : "S"}${p.season ?? "?"}${p.voted_by_me ? " ✓" : ""}`)
          .join(", ")}`;
  return (
    <div
      style={{
        marginTop: 4,
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11.5,
        fontWeight: 700,
        padding: "2px 8px",
        borderRadius: 999,
        background: voted
          ? "color-mix(in srgb, var(--color-primary) 16%, transparent)"
          : "var(--color-surface-2)",
        color: voted ? "var(--color-primary)" : "var(--color-text-muted)",
      }}
    >
      <ThumbsUp size={11} strokeWidth={2.6} fill={voted ? "currentColor" : "none"} aria-hidden="true" />
      {text}
    </div>
  );
}

const iconBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--color-text-muted)",
  cursor: "pointer",
  padding: 4,
  display: "inline-flex",
  borderRadius: "var(--radius)",
};

const posterStub: React.CSSProperties = {
  background: "var(--color-surface-2)",
  borderRadius: 4,
  flexShrink: 0,
};

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};

const muted: React.CSSProperties = { fontSize: 13, color: "var(--color-text-muted)", lineHeight: 1.5 };
