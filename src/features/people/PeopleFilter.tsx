import { useMemo, useState } from "react";
import { X } from "lucide-react";
import FilterPill from "../../components/FilterPill";
import type { MediaItem } from "../../hooks/useIndexing";
import { formInputCompact } from "../../lib/formStyles";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PersonPhoto from "./PersonPhoto";
import { countAmong } from "./titleKey";
import type { Person } from "./types";
import { rememberPerson } from "./usePeople";

const SHOWN = 10;

interface PeopleFilterProps {
  /** Id of the chosen one, "" for nobody. */
  value: string;
  onChange: (id: string) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** Answer to `query`. Null while the first one loads. */
  people: Person[] | null;
  /** What the section shows: the counts are of this. */
  items: MediaItem[];
  language: AppLanguage;
}

/** Someone from the cast or the direction: the ones with the most titles, or
 *  whoever is typed. */
export default function PeopleFilter({ value, onChange, query, onQueryChange, people, items, language }: PeopleFilterProps) {
  const [focused, setFocused] = useState(false);
  const found = useMemo(() => countAmong(people ?? [], items).slice(0, SHOWN), [people, items]);
  return (
    <>
      <div style={{ position: "relative" }}>
        <input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={t(language, "people.searchPlaceholder")}
          aria-label={t(language, "people.searchPlaceholder")}
          style={{
            ...formInputCompact,
            paddingRight: 34,
            borderColor: focused ? "var(--color-primary)" : "var(--color-border)",
            transition: "border-color 0.15s ease",
          }}
        />
        {query && (
          <button
            type="button"
            className="people-search-clear"
            onClick={() => onQueryChange("")}
            aria-label={t(language, "filter.clearSearch")}
          >
            <X size={13} strokeWidth={2.2} aria-hidden="true" />
          </button>
        )}
      </div>
      {people != null && found.length === 0 ? (
        <div role="status" style={{ fontSize: 12.5, color: "var(--color-text-muted)" }}>
          {t(language, "people.nobody")}
        </div>
      ) : (
        <div className="filter-pills">
          {found.map(({ person, count }) => (
            <FilterPill
              key={person.id}
              icon={<PersonPhoto photo={person.photo} size={20} />}
              label={person.name}
              count={count}
              active={value === String(person.id)}
              onClick={() => {
                rememberPerson(person);
                onChange(value === String(person.id) ? "" : String(person.id));
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}
