/** A platform's countries: ISO 3166-1 codes, Spain first. When there are many,
 *  only the first ones, and `total` says how many there are. */
export interface Countries {
  countries: string[];
  total: number;
}

/** The same with the platform's name, as the request server sends it. */
export interface Place extends Countries {
  name: string;
}

const NAMES = {
  es: new Intl.DisplayNames(["es"], { type: "region" }),
  en: new Intl.DisplayNames(["en"], { type: "region" }),
};

export function countryName(code: string, es: boolean): string {
  try {
    return NAMES[es ? "es" : "en"].of(code) ?? code;
  } catch {
    return code;
  }
}

export function joinNames(names: string[], es: boolean): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} ${es ? "y" : "and"} ${names[names.length - 1]}` : (names[0] ?? "");
}

/** "España", "Japón y Corea del Sur", "España y 33 países más". "" = nobody says. */
export function countriesText({ countries, total }: Countries, es: boolean): string {
  if (countries.length === 0) return "";
  if (total <= countries.length) return joinNames(countries.map((c) => countryName(c, es)), es);
  return `${countryName(countries[0], es)} ${es ? `y ${total - 1} países más` : `and ${total - 1} more countries`}`;
}

/** The same, short: "España", "Japón +1". In Spain, the rest says nothing new. */
export function countriesShort({ countries, total }: Countries, es: boolean): string {
  if (countries.length === 0) return "";
  const first = countryName(countries[0], es);
  return countries[0] === "ES" || total < 2 ? first : `${first} +${total - 1}`;
}

/** What goes after each logo of a row: the country's code, once for the logos
 *  in a row that share it. */
export function countryCodes(places: Pick<Countries, "countries">[]): (string | null)[] {
  return places.map((p, i) => (p.countries[0] && p.countries[0] !== places[i + 1]?.countries[0] ? p.countries[0] : null));
}
