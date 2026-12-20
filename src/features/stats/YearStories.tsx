import { useEffect, useState, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Button from "../../components/ui/Button";
import { Poster } from "./Cover";
import { busiest, formatSize, formatWait, lastTitles, monthName, myPeriod, type Downloaded, type MyYear, type Period } from "./types";
import YearCard from "./YearCard";

interface Story {
  id: string;
  label: string;
  big: string;
  text?: string;
  posters?: { title: string; poster: string | null }[];
}

/** The year one fact at a time, at one's own pace; the last one is the image
 *  to keep. Click, arrows or the buttons. */
export default function YearStories({
  year,
  mine,
  downloads,
  group,
  genres,
  es,
}: {
  year: number;
  mine: MyYear;
  downloads: Downloaded[];
  group?: Period;
  genres: string[];
  es: boolean;
}) {
  const [at, setAt] = useState(0);
  const titles = lastTitles(String(year), downloads);
  const when = busiest(myPeriod(String(year), downloads).slots, es);
  const ofGenre = titles.filter((d) => d.genres.includes(mine.genres[0]?.id));
  const stories: Story[] = [];
  if (mine.files > 0) {
    stories.push({
      id: "size",
      label: es ? `En ${year} has descargado` : `In ${year} you downloaded`,
      big: formatSize(mine.bytes, es),
      text: es
        ? `${titles.length} ${titles.length === 1 ? "título" : "títulos"} en total`
        : `${titles.length} ${titles.length === 1 ? "title" : "titles"} in all`,
      posters: titles,
    });
  }
  if (genres.length > 0) {
    stories.push({
      id: "genre",
      label: es ? "Tu género del año" : "Your genre of the year",
      big: genres[0],
      text: genres[1] ? (es ? `Y después, ${genres[1].toLowerCase()}` : `Then ${genres[1].toLowerCase()}`) : undefined,
      posters: ofGenre,
    });
  }
  if (when) {
    stories.push({
      id: "when",
      label: es ? "Tu momento para descargar" : "Your time to download",
      big: when,
      text: mine.topMonth != null ? (es ? `Y tu mes, ${monthName(mine.topMonth, es, "long")}` : `Your month, ${monthName(mine.topMonth, es, "long")}`) : undefined,
    });
  }
  if (group?.enough && group.top.length > 0) {
    stories.push({
      id: "group",
      label: es ? "Lo más descargado del grupo" : "The group's most downloaded",
      big: group.top[0].title,
      text: es ? `${group.top[0].people} personas` : `${group.top[0].people} people`,
      posters: group.top.map((t) => ({ title: t.title, poster: t.poster_path })),
    });
  }
  if (mine.requested > 0) {
    stories.push({
      id: "requests",
      label: es ? "Has pedido" : "You asked for",
      big: es ? `${mine.requested} ${mine.requested === 1 ? "título" : "títulos"}` : `${mine.requested} ${mine.requested === 1 ? "title" : "titles"}`,
      text:
        mine.avgWait != null
          ? es ? `${mine.uploaded} ya subidos, en ${formatWait(mine.avgWait, es)} de media` : `${mine.uploaded} uploaded, in ${formatWait(mine.avgWait, es)} on average`
          : undefined,
    });
  }
  const last = stories.length;
  const go = (to: number) => setAt(Math.max(0, Math.min(last, to)));
  // On the whole page: a button that gets disabled loses the focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      if (e.target instanceof Element && e.target.closest("input, select, textarea, [role=dialog]")) return;
      const step = e.key === "ArrowRight" ? 1 : -1;
      setAt((now) => Math.max(0, Math.min(last, now + step)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);
  // A third to go back, the rest to go on, as in any stories.
  const onTap = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    go(at + (e.clientX - box.left < box.width / 3 ? -1 : 1));
  };
  const story = stories[at];
  return (
    <section className="stats-stories" aria-label={es ? `Tu ${year}` : `Your ${year}`}>
      <div className="stats-stories-bars" aria-hidden="true">
        {Array.from({ length: last + 1 }, (_, i) => (
          <i key={i} data-done={i <= at || undefined} />
        ))}
      </div>
      <div aria-live="polite" className="stats-stories-stage">
        {story ? (
          <div key={story.id} className="stats-story" data-story={story.id} onClick={onTap}>
            <span>{story.label}</span>
            <strong>{story.big}</strong>
            {story.text && <span>{story.text}</span>}
            {story.posters && story.posters.length > 0 && (
              <div className="stats-story-posters" aria-hidden="true">
                {story.posters.slice(0, 3).map((p) => (
                  <Poster key={p.title} title={p.title} poster={p.poster} />
                ))}
              </div>
            )}
          </div>
        ) : (
          <YearCard year={year} mine={mine} genres={genres} es={es} />
        )}
      </div>
      <div className="stats-stories-nav">
        <Button icon={ChevronLeft} disabled={at === 0} onClick={() => go(at - 1)}>
          {es ? "Anterior" : "Back"}
        </Button>
        <span className="stats-muted">
          {at + 1} / {last + 1}
        </span>
        <Button className="stats-next" icon={ChevronRight} disabled={at === last} onClick={() => go(at + 1)}>
          {es ? "Siguiente" : "Next"}
        </Button>
      </div>
    </section>
  );
}
