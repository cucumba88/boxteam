import { useMemo } from "react";
import FilterPill from "../../components/FilterPill";
import type { MediaItem } from "../../hooks/useIndexing";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PersonPhoto from "./PersonPhoto";
import { countAmong } from "./titleKey";
import type { Person, PersonRef } from "./types";
import "./people.css";

const SHOWN = 8;

interface PeopleFoundProps {
  people: Person[];
  /** The whole library: a click shows all there is of someone. */
  items: MediaItem[];
  language: AppLanguage;
  onOpen: (person: PersonRef) => void;
}

/** Who the library search has found, above the titles. */
export default function PeopleFound({ people, items, language, onOpen }: PeopleFoundProps) {
  const found = useMemo(() => {
    const counted = countAmong(people, items);
    return [...counted.filter((f) => f.person.whole), ...counted.filter((f) => !f.person.whole)].slice(0, SHOWN);
  }, [people, items]);
  if (found.length === 0) return null;
  return (
    <div className="people-found" role="group" aria-label={t(language, "people.filter")}>
      {found.map(({ person, count }) => (
        <FilterPill
          key={person.id}
          icon={<PersonPhoto photo={person.photo} size={22} />}
          label={person.name}
          count={count}
          active={false}
          onClick={() => onOpen(person)}
        />
      ))}
    </div>
  );
}
