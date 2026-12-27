import { ArrowDownWideNarrow } from "lucide-react";
import { SORT_OPTIONS } from "../components/FilterChipRow";
import { t } from "../utils/i18n";
import type { Filters } from "../utils/filterUtils";
import type { AppLanguage } from "../utils/mediaLanguage";

const SHORT: Record<Filters["sort"], { es: string; en: string }> = {
  "release-desc": { es: "Estreno", en: "Release" },
  "added-desc": { es: "Añadido", en: "Added" },
  "rating-desc": { es: "Nota", en: "Rating" },
  "title-asc": { es: "Título", en: "Title" },
  "year-desc": { es: "Año", en: "Year" },
};

/** The order in one word; the system picker, invisible on top, has them in full. */
export default function PhoneSort({ language, value, onChange }: { language: AppLanguage; value: Filters["sort"]; onChange: (sort: Filters["sort"]) => void }) {
  return (
    <span className="phone-sort">
      <ArrowDownWideNarrow size={15} strokeWidth={2.2} aria-hidden="true" />
      <span aria-hidden="true">{SHORT[value]?.[language === "es" ? "es" : "en"]}</span>
      <select aria-label={t(language, "filter.sort")} value={value} onChange={(e) => onChange(e.target.value as Filters["sort"])}>
        {SORT_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {t(language, option.labelKey)}
          </option>
        ))}
      </select>
    </span>
  );
}
