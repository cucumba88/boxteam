import { Film, FolderSearch, RefreshCw, Search, Settings as SettingsIcon, SlidersHorizontal, type LucideIcon } from "lucide-react";
import Button from "../../components/ui/Button";
import { TransferEmpty } from "../transfers/TransferUI";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { EmptyReason } from "./emptyReason";

/** What the library shows when there is nothing to show, and the way out. */
export default function LibraryEmpty({
  language,
  reason,
  section,
  sectionIcon,
  query,
  account,
  canConfigure,
  busy,
  onRefresh,
  onOpenSettings,
  onSeeAll,
  onClearSearch,
  onClearFilters,
  onAllAccounts,
}: {
  language: AppLanguage;
  reason: EmptyReason;
  /** "Series clásicas"; null in Todo. */
  section: string | null;
  sectionIcon?: LucideIcon;
  query: string;
  /** Name of the only FTP being looked at. */
  account: string;
  canConfigure: boolean;
  busy: boolean;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onSeeAll: () => void;
  onClearSearch: () => void;
  onClearFilters: () => void;
  onAllAccounts: () => void;
}) {
  const es = language === "es";
  const what = section?.toLocaleLowerCase() ?? (es ? "títulos" : "titles");

  if (reason === "library") {
    return (
      <TransferEmpty
        icon={FolderSearch}
        title={es ? "Tu biblioteca está vacía" : "Your library is empty"}
        body={
          es
            ? "Actualízala para buscar películas y series en el FTP. La primera vez puede tardar unos minutos."
            : "Refresh it to look for films and series on the FTP. The first time can take a few minutes."
        }
        action={
          <div className="empty-actions">
            <Button variant="primary" icon={RefreshCw} onClick={onRefresh} disabled={busy}>
              {busy ? (es ? "Actualizando…" : "Refreshing…") : es ? "Actualizar" : "Refresh"}
            </Button>
            {canConfigure && (
              <Button icon={SettingsIcon} onClick={onOpenSettings}>
                {es ? "Ajustes" : "Settings"}
              </Button>
            )}
          </div>
        }
      />
    );
  }
  if (reason === "search") {
    return (
      <TransferEmpty
        icon={Search}
        title={es ? `Nada coincide con «${query}»` : `Nothing matches “${query}”`}
        body={
          section
            ? es ? `Has buscado solo en ${what}. Prueba en toda la biblioteca o con otro título.` : `You searched only in ${what}. Try the whole library or another title.`
            : es ? "Prueba con otro título, o con menos palabras." : "Try another title, or fewer words."
        }
        action={
          <div className="empty-actions">
            {section && (
              <Button variant="primary" onClick={onSeeAll}>
                {es ? "Buscar en todo" : "Search everything"}
              </Button>
            )}
            <Button onClick={onClearSearch}>{es ? "Borrar búsqueda" : "Clear search"}</Button>
          </div>
        }
      />
    );
  }
  if (reason === "filters") {
    return (
      <TransferEmpty
        icon={SlidersHorizontal}
        title={es ? "Nada con esos filtros" : "Nothing with those filters"}
        body={es ? "Quita alguno para ver más títulos." : "Remove some to see more titles."}
        action={<Button variant="primary" onClick={onClearFilters}>{es ? "Quitar filtros" : "Clear filters"}</Button>}
      />
    );
  }
  if (reason === "account") {
    return (
      <TransferEmpty
        icon={sectionIcon ?? Film}
        title={es ? `No hay ${what} en ${account}` : `No ${what} on ${account}`}
        body={es ? "Estás viendo solo este FTP." : "You are looking at this FTP only."}
        action={<Button variant="primary" onClick={onAllAccounts}>{es ? "Ver todos los FTP" : "See every FTP"}</Button>}
      />
    );
  }
  return (
    <TransferEmpty
      icon={sectionIcon ?? Film}
      title={es ? `Aún no hay ${what}` : `No ${what} yet`}
      body={
        es
          ? `Saldrán aquí en cuanto haya en el FTP.${canConfigure ? " Si ya las hay, revisa en Ajustes el tipo de sus carpetas." : ""}`
          : `They will show up here once the FTP has some.${canConfigure ? " If it already does, check the type of their folders in Settings." : ""}`
      }
      action={
        <div className="empty-actions">
          <Button variant="primary" onClick={onSeeAll}>{es ? "Ver toda la biblioteca" : "See the whole library"}</Button>
          {canConfigure && <Button icon={SettingsIcon} onClick={onOpenSettings}>{es ? "Ajustes" : "Settings"}</Button>}
        </div>
      }
    />
  );
}
