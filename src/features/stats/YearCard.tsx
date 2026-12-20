import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { pushToast } from "../../components/Toaster";
import Button from "../../components/ui/Button";
import { errorMessage } from "../peticiones/types";
import { formatSize, type MyYear } from "./types";
import { saveImage } from "./useStats";
import { cardFigures, drawYear, toPng } from "./drawYear";

export default function YearCard({ year, mine, genres, es }: { year: number; mine: MyYear; genres: string[]; es: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const draw = () => canvas.current && drawYear(canvas.current, year, mine, { es, genres });
    draw();
    // The colours come from the theme.
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => theme.disconnect();
  }, [year, mine, genres, es]);

  const save = async () => {
    if (!canvas.current) return;
    setBusy(true);
    try {
      if (await saveImage(await toPng(canvas.current), `boxteam-${year}.png`)) {
        pushToast({ kind: "success", title: es ? "Imagen guardada" : "Image saved" });
      }
    } catch (e) {
      pushToast({ kind: "error", title: es ? "No se ha podido guardar" : "Could not save it", subject: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const spoken = [`${formatSize(mine.bytes, es)} ${es ? "descargados" : "downloaded"}`]
    .concat(cardFigures(mine, { es, genres }).map((f) => `${f.value} ${f.label}`))
    .join(", ");

  return (
    <div className="stats-year">
      <canvas ref={canvas} role="img" aria-label={`${year}: ${spoken}`} />
      <Button variant="primary" icon={Download} disabled={busy} onClick={() => void save()}>
        {es ? "Guardar como imagen" : "Save as image"}
      </Button>
      <p className="stats-muted">
        {es ? "La imagen no lleva tu nombre y se queda en tu dispositivo." : "The image doesn't carry your name and stays on your device."}
      </p>
    </div>
  );
}
