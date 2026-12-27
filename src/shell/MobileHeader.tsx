import { useState, type ReactNode } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";
import IconButton from "../components/ui/IconButton";

interface MobileHeaderProps {
  language: AppLanguage;
  title: string;
  /** Library only: search and filters. */
  search?: { value: string; onChange: (value: string) => void };
  filters?: { count: number; onOpen: () => void };
  /** Buttons of the section (add, select…). */
  actions?: ReactNode;
  bell?: ReactNode;
}

/** The phone's single header row; the search box takes the title's place. */
export default function MobileHeader({ language, title, search, filters, actions, bell }: MobileHeaderProps) {
  const [open, setOpen] = useState(false);
  // A search kept from before must stay in sight, or the grid looks empty.
  const searching = !!search && (open || search.value !== "");
  const filtersLabel = t(language, "filter.filters");
  return (
    <header className="mobile-header">
      {searching ? (
        <div className="mobile-search">
          <Search size={15} strokeWidth={2.2} aria-hidden="true" />
          <input
            type="search"
            // Only when just opened: not when coming back to a kept search.
            autoFocus={open}
            value={search.value}
            onChange={(event) => search.onChange(event.target.value)}
            // The full hint does not fit; the label still has it.
            placeholder={language === "es" ? "Título, grupo o ID…" : "Title, group or ID…"}
            aria-label={t(language, "filter.searchPlaceholder")}
            enterKeyHint="search"
          />
          <button
            type="button"
            className="mobile-search-close"
            aria-label={t(language, "filter.clearSearch")}
            onClick={() => {
              search.onChange("");
              setOpen(false);
            }}
          >
            <X size={16} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <h1>{title}</h1>
      )}
      {search && !searching && (
        <IconButton size="lg" icon={Search} label={t(language, "filter.searchPlaceholder")} onClick={() => setOpen(true)} />
      )}
      {filters && (
        <span className="mobile-header-filters">
          <IconButton
            size="lg"
            icon={SlidersHorizontal}
            label={filters.count > 0 ? `${filtersLabel} (${filters.count})` : filtersLabel}
            onClick={filters.onOpen}
          />
          {filters.count > 0 && <span className="mobile-tabbar-count" aria-hidden="true">{filters.count}</span>}
        </span>
      )}
      {actions}
      {bell}
    </header>
  );
}
