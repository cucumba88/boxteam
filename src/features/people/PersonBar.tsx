import { X } from "lucide-react";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PersonPhoto from "./PersonPhoto";
import type { PersonRef } from "./types";
import "./people.css";

interface PersonBarProps {
  person: PersonRef;
  language: AppLanguage;
  onClear: () => void;
}

/** On a phone the filters are out of sight: this says whose titles these are. */
export default function PersonBar({ person, language, onClear }: PersonBarProps) {
  return (
    <div className="person-bar">
      <PersonPhoto photo={person.photo} size={36} />
      <span>{person.name}</span>
      <button type="button" onClick={onClear} aria-label={t(language, "people.clear", { name: person.name })}>
        <X size={16} strokeWidth={2.2} aria-hidden="true" />
      </button>
    </div>
  );
}
