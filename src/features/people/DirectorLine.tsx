import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { Credit, PersonRef } from "./types";
import "./people.css";

interface DirectorLineProps {
  directors: Credit[];
  /** A series says who created it. */
  isSeries: boolean;
  language: AppLanguage;
  onOpenPerson: (person: PersonRef) => void;
}

/** «Dirección  Lance Oppenheim», each name a way to the rest of their titles. */
export default function DirectorLine({ directors, isSeries, language, onOpenPerson }: DirectorLineProps) {
  if (directors.length === 0) return null;
  return (
    <div className="director-line">
      <span>{t(language, isSeries ? "people.creators" : "people.directors")}</span>
      {directors.map((person) => (
        <button
          key={person.id}
          type="button"
          title={t(language, "people.seeTitles", { name: person.name })}
          onClick={() => onOpenPerson(person)}
        >
          {person.name}
        </button>
      ))}
    </div>
  );
}
