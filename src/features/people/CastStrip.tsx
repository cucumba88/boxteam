import { useEffect, useRef, useState } from "react";
import { ScrollArrow } from "../../components/PosterRow";
import { useIsMobile } from "../../hooks/useIsMobile";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import PersonPhoto from "./PersonPhoto";
import type { Credit, PersonRef } from "./types";
import "./people.css";

interface CastStripProps {
  /** Null while it loads. */
  cast: Credit[] | null;
  language: AppLanguage;
  onOpenPerson: (person: PersonRef) => void;
}

/** The cast of a title in a row: photo, name and character. */
export default function CastStrip({ cast, language, onOpenPerson }: CastStripProps) {
  const isMobile = useIsMobile();
  const photoSize = isMobile ? 72 : 84;
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const [hovered, setHovered] = useState(false);

  const updateEdges = () => {
    const el = scroller.current;
    if (!el) return;
    const start = el.scrollLeft <= 4;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setEdges((now) => (now.start === start && now.end === end ? now : { start, end }));
  };
  useEffect(updateEdges, [cast]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    el?.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
  };

  return (
    <div className="cast" onMouseEnter={() => { updateEdges(); setHovered(true); }} onMouseLeave={() => setHovered(false)}>
      <div ref={scroller} className="cast-scroller" onScroll={updateEdges} aria-busy={cast == null}>
        {cast == null
          ? Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="cast-person" aria-hidden="true">
                <span className="person-photo" style={{ width: photoSize, height: photoSize }} />
                <span className="cast-name">&nbsp;</span>
                <span className="cast-character">&nbsp;</span>
              </div>
            ))
          : cast.map((person) => (
              <button
                key={person.id}
                type="button"
                className="cast-person"
                title={t(language, "people.seeTitles", { name: person.name })}
                onClick={() => onOpenPerson(person)}
              >
                <PersonPhoto photo={person.photo} size={photoSize} />
                <span className="cast-name">{person.name}</span>
                {person.character && <span className="cast-character">{person.character}</span>}
              </button>
            ))}
      </div>
      {!isMobile && cast != null && (
        <>
          <ScrollArrow dir={-1} visible={hovered && !edges.start} onClick={() => page(-1)} label={t(language, "people.previous")} top={photoSize / 2 - 12} />
          <ScrollArrow dir={1} visible={hovered && !edges.end} onClick={() => page(1)} label={t(language, "people.more")} top={photoSize / 2 - 12} />
        </>
      )}
    </div>
  );
}
