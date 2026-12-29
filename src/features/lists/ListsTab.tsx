import { forgetScroll, useScrollMemory } from "../../hooks/useScrollMemory";
import { useBackClose } from "../../lib/backClose";
import LoadFailed from "../../components/LoadFailed";
import { useEffect, useState } from "react";
import { List as ListIcon, Plus, Settings as SettingsIcon } from "lucide-react";
import Button from "../../components/ui/Button";
import { formSelectCompact } from "../../lib/formStyles";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useFtpAccounts } from "../accounts/accountsStore";
import PeticionAskModal from "../peticiones/PeticionAskModal";
import { usePeticiones } from "../peticiones/usePeticiones";
import type { Downloaded } from "../stats/types";
import { SkeletonCollages } from "../../components/Skeletons";
import { TransferEmpty } from "../transfers/TransferUI";
import { ListForm } from "./ListDialogs";
import ListPage from "./ListPage";
import { People } from "./People";
import { describeList, type ListItem, type SharedList } from "./types";
import { lastList, type OpenList } from "./lastOpenList";
import { useListIndex } from "./useLists";
import "./lists.css";

/** «Listas»: what the group wants to watch, made and voted together. */
export default function ListsTab({
  language,
  accounts,
  accountsLoading,
  accountsFailed,
  onRetryAccounts,
  libraryKeys,
  onOpenTitle,
  onOpenSettings,
}: {
  language: AppLanguage;
  /** FTP accounts signed in on their request server. */
  accounts: number[];
  accountsLoading: boolean;
  /** Why they could not be read, or "". */
  accountsFailed: string;
  onRetryAccounts: () => void;
  /** "movie:603" of every title on the FTP. */
  libraryKeys: Set<string>;
  onOpenTitle: (tmdbId: number, mediaType: "movie" | "tv") => void;
  onOpenSettings: () => void;
}) {
  const es = language === "es";
  const ftpAccounts = useFtpAccounts();
  const [open, setOpenState] = useState(lastList.open);
  const [chosen, setChosen] = useState<number | null>(open?.accountId ?? null);
  const [creating, setCreating] = useState(false);
  const scroller = useScrollMemory(open ? `list:${open.accountId}:${open.id}` : "lists");
  const [asking, setAsking] = useState<ListItem | null>(null);
  const [downloaded, setDownloaded] = useState<Set<string>>(new Set());
  const account = chosen != null && accounts.includes(chosen) ? chosen : (accounts[0] ?? null);
  const { value: index, error, refresh } = useListIndex(account);
  const peticiones = usePeticiones(accounts);

  const setOpen = (next: OpenList | null) => {
    lastList.open = next;
    if (next) forgetScroll(`list:${next.accountId}:${next.id}`);
    setOpenState(next);
  };

  const leaveList = () => {
    setOpen(null);
    void refresh();
  };
  useBackClose(leaveList, open !== null && open.accountId === account);

  useEffect(() => {
    let alive = true;
    call<Downloaded[]>("get_download_stats")
      .then((all) => alive && setDownloaded(new Set(all.map((d) => d.key))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (account == null && accountsFailed) {
    return <LoadFailed language={language} detail={accountsFailed} onRetry={onRetryAccounts} />;
  }
  if (account == null && accountsLoading) {
    return (
      <div className="lists-tab">
        <SkeletonCollages label={es ? "Cargando…" : "Loading…"} />
      </div>
    );
  }

  if (account == null) {
    return (
      <div className="lists-tab">
        <TransferEmpty
          icon={ListIcon}
          title={es ? "Conecta tu cuenta para ver las listas" : "Connect your account to see the lists"}
          body={es ? "Son listas que hace el grupo entre todos: se añaden títulos y se votan." : "The group makes them together: add titles and vote."}
          action={
            <Button variant="primary" icon={SettingsIcon} onClick={onOpenSettings}>
              {es ? "Ir a Ajustes" : "Open Settings"}
            </Button>
          }
        />
      </div>
    );
  }

  const create = async (name: string, until: string | null) => {
    const list = await call<SharedList>("create_list", { accountId: account, name, until });
    setOpen({ accountId: account, id: list.id });
  };

  return (
    <>
      {/* A box of its own for each list: swapping what is inside the same one
          shortens it first, and the browser moves it up before we can note
          where it was. */}
      <div key={open ? `${open.accountId}:${open.id}` : "all"} ref={scroller} className="lists-tab">
        {open && open.accountId === account ? (
          <ListPage
            key={open.id}
            language={language}
            accountId={account}
            id={open.id}
            telegram={index?.telegram ?? false}
            library={libraryKeys}
            downloaded={downloaded}
            requests={peticiones.requests}
            onBack={leaveList}
            onOpenTitle={onOpenTitle}
            onAsk={setAsking}
          />
        ) : (
          <>
            <header className="lists-head">
              <p>
                {es ? "Hechas entre todos. Cualquiera puede crear una, añadir títulos y votar." : "Made together. Anyone can create one, add titles and vote."}
              </p>
              <div className="lists-actions">
                {accounts.length > 1 && (
                  <select value={account} onChange={(e) => setChosen(Number(e.target.value))} aria-label="FTP" style={{ ...formSelectCompact, width: "auto" }}>
                    {accounts.map((id) => (
                      <option key={id} value={id}>
                        {ftpAccounts.find((a) => a.id === id)?.name ?? "FTP"}
                      </option>
                    ))}
                  </select>
                )}
                {index !== null && (
                  <Button variant="primary" icon={Plus} disabled={!index} onClick={() => setCreating(true)}>
                    {es ? "Nueva lista" : "New list"}
                  </Button>
                )}
              </div>
            </header>
            {error && index === undefined && <LoadFailed language={language} detail={error} onRetry={() => void refresh()} />}
            {error && index !== undefined && (
              <p role="alert" className="lists-note">
                {error}
              </p>
            )}
            {index === undefined && !error && <SkeletonCollages label={es ? "Cargando listas…" : "Loading lists…"} />}
            {index === null && (
              <TransferEmpty
                icon={ListIcon}
                title={es ? "Este grupo todavía no tiene listas" : "This group has no lists yet"}
                body={es ? "Saldrán solas cuando se actualice su servidor de peticiones." : "They'll show up once its request server is updated."}
              />
            )}
            {index?.lists.length === 0 && (
              <TransferEmpty
                icon={ListIcon}
                title={es ? "Aún no hay ninguna lista" : "No lists yet"}
                body={es ? "Crea la primera: para una noche de cine, las vacaciones, los peques…" : "Create the first one: a film night, the holidays, the kids…"}
              />
            )}
            <ul className="lists-cards">
              {index?.lists.map((l) => (
                <li key={l.id}>
                  <button type="button" data-closed={l.closed || undefined} onClick={() => setOpen({ accountId: account, id: l.id })}>
                    <span className="lists-collage" aria-hidden="true">
                      {Array.from({ length: 4 }, (_, i) =>
                        l.posters[i] ? <img key={i} src={`https://image.tmdb.org/t/p/w342${l.posters[i]}`} alt="" loading="lazy" /> : <span key={i} />,
                      )}
                    </span>
                    <span className="lists-card-text">
                      <strong>{l.name}</strong>
                      <small>{describeList(l, es)}</small>
                      <People names={l.people} label={es ? "Participan" : "Taking part"} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {creating && <ListForm es={es} onSave={create} onClose={() => setCreating(false)} />}
      {asking && (
        <PeticionAskModal
          language={language}
          accounts={accounts}
          search={peticiones.search}
          seasons={peticiones.seasons}
          onAsk={peticiones.ask}
          onDone={() => undefined}
          onClose={() => setAsking(null)}
          initial={{
            id: asking.tmdb_id,
            title: asking.title,
            media_type: asking.media_type,
            poster_path: asking.poster_path ?? undefined,
            release_date: asking.year ? String(asking.year) : undefined,
          }}
        />
      )}
    </>
  );
}
