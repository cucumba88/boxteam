import { formatSize, formatWait, monthName, type MyYear } from "./types";

/** Portrait, the shape phones share. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const PAD = 84;

export interface CardText {
  es: boolean;
  /** Names of the favourite genres, most first. */
  genres: string[];
}

/** What the card says, as text: for screen readers and to draw it. */
export function cardFigures(y: MyYear, { es, genres }: CardText): { value: string; label: string }[] {
  const n = (value: number, one: string, many: string) => ({ value: String(value), label: value === 1 ? one : many });
  const list = [
    n(y.movies, es ? "película" : "movie", es ? "películas" : "movies"),
    es ? n(y.tv, "serie", "series") : n(y.tv, "series", "series"),
    n(y.requested, es ? "petición hecha" : "request made", es ? "peticiones hechas" : "requests made"),
    n(y.votes, es ? "voto a otras" : "vote for others", es ? "votos a otras" : "votes for others"),
  ];
  if (y.avgWait != null) list.push({ value: formatWait(y.avgWait, es), label: es ? "de espera media" : "average wait" });
  if (y.topMonth != null) list.push({ value: monthName(y.topMonth, es, "long"), label: es ? "tu mes con más descargas" : "your busiest month" });
  if (genres.length > 0) list.push({ value: genres.slice(0, 2).join(es ? " y " : " and "), label: es ? "lo que más te gusta" : "your favourites" });
  return list;
}

/** Draws the year on `canvas` with the theme's colours. No name on it: whoever
 *  saves it decides where it goes. */
export function drawYear(canvas: HTMLCanvasElement, year: number, y: MyYear, text: CardText): void {
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const g = canvas.getContext("2d");
  if (!g) return;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(`--color-${name}`).trim();
  const family = getComputedStyle(document.body).fontFamily;
  const write = (s: string, x: number, at: number, size: number, weight: number, fill: string, max = CARD_WIDTH - 2 * PAD) => {
    g.fillStyle = fill;
    let px = size;
    do g.font = `${weight} ${px}px ${family}`;
    while (g.measureText(s).width > max && (px -= 2) > 20);
    g.fillText(s, x, at);
  };

  g.fillStyle = color("surface");
  g.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  g.fillStyle = color("primary");
  g.fillRect(0, 0, CARD_WIDTH, 14);

  const { es } = text;
  write(es ? `Mi ${year} en BoxTeam` : `My ${year} on BoxTeam`, PAD, 150, 54, 700, color("text"));
  write(formatSize(y.bytes, es), PAD, 340, 168, 800, color("text"));
  write(es ? "descargados" : "downloaded", PAD, 400, 40, 500, color("text-muted"));

  // Twelve columns: the shape of the year.
  const base = 620;
  const slot = (CARD_WIDTH - 2 * PAD) / 12;
  const most = Math.max(1, ...y.bytesByMonth);
  y.bytesByMonth.forEach((bytes, i) => {
    const x = PAD + i * slot + slot / 2;
    const height = bytes > 0 ? Math.max(6, (bytes / most) * 150) : 0;
    g.fillStyle = color("primary");
    g.beginPath();
    g.roundRect(x - 20, base - height, 40, height, height > 12 ? [8, 8, 0, 0] : 0);
    g.fill();
    g.textAlign = "center";
    write(monthName(i, es), x, base + 40, 24, 500, color("text-muted"));
    g.textAlign = "left";
  });
  g.fillStyle = color("border");
  g.fillRect(PAD, base, CARD_WIDTH - 2 * PAD, 2);

  const half = (CARD_WIDTH - 2 * PAD) / 2;
  let row = 780;
  let left = true;
  const figures = cardFigures(y, text);
  figures.forEach((f, i) => {
    // The last one alone, or a long one, takes the whole width.
    const wide = left && i === figures.length - 1;
    const x = left ? PAD : PAD + half;
    const max = wide ? half * 2 : half - 30;
    write(f.value, x, row, 68, 700, color("text"), max);
    write(f.label, x, row + 46, 32, 500, color("text-muted"), max);
    if (!left || wide) row += 156;
    left = !left;
  });
}

export function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG"))), "image/png");
  });
}
