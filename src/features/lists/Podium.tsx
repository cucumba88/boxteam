import { Trophy } from "lucide-react";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { Poster } from "./ListDialogs";
import { People } from "./People";
import { placeOf, type ListItem } from "./types";

export const votesText = (n: number, es: boolean) => (es ? `${n} ${n === 1 ? "voto" : "votos"}` : `${n} ${n === 1 ? "vote" : "votes"}`);

/** The end of a vote: the winner between the next two, or everyone who tied
 *  for first. `items` comes from `podium()`. */
export default function Podium({
  language,
  items,
  all,
  onOpen,
}: {
  language: AppLanguage;
  items: ListItem[];
  all: ListItem[];
  onOpen: (item: ListItem) => void;
}) {
  const es = language === "es";
  const tie = items.length > 1 && items.every((i) => i.votes === items[0].votes);
  const placeText = (place: number) => {
    if (place === 1) return es ? "Ganadora" : "Winner";
    return es ? `${place}.º puesto` : place === 2 ? "2nd place" : "3rd place";
  };
  return (
    <section className="lists-podium" data-tie={tie || undefined} aria-label={es ? "Resultado" : "Result"}>
      {tie && (
        <p className="lists-tie">
          <Trophy size={20} aria-hidden="true" />
          {es ? "Empate: premio compartido" : "It's a tie: shared prize"}
        </p>
      )}
      <ol>
        {items.map((item) => {
          const place = placeOf(all, item.votes);
          return (
            <li key={item.id} data-place={place}>
              {!tie && (
                <span className="lists-place">
                  {place === 1 && <Trophy size={20} aria-hidden="true" />}
                  {placeText(place)}
                </span>
              )}
              <button type="button" onClick={() => onOpen(item)}>
                <Poster path={item.poster_path} />
                <strong>{item.title}</strong>
              </button>
              <span className="lists-podium-votes">{votesText(item.votes, es)}</span>
              <People names={item.voters} label={es ? "Han votado" : "Voted by"} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
