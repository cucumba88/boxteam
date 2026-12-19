import { useState } from "react";
import { Play } from "lucide-react";
import Button, { type ButtonSize } from "../../components/ui/Button";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { usePrefs } from "../../utils/userPrefs";
import TrailerDialog from "./TrailerDialog";
import type { TrailerMediaType } from "./types";
import { useTrailer } from "./useTrailer";

interface TrailerButtonProps {
  mediaType: TrailerMediaType;
  tmdbId: number;
  title: string;
  language: AppLanguage;
  size?: ButtonSize;
  block?: boolean;
}

/** "Tráiler" button of a title. Renders nothing when it has no trailer or
 *  trailers are turned off in Settings. */
export default function TrailerButton({
  mediaType,
  tmdbId,
  title,
  language,
  size = "lg",
  block = false,
}: TrailerButtonProps) {
  const { showTrailers } = usePrefs();
  const trailer = useTrailer(mediaType, tmdbId, language, showTrailers);
  const [open, setOpen] = useState(false);

  if (!trailer) return null;
  return (
    <>
      <Button icon={Play} size={size} block={block} onClick={() => setOpen(true)}>
        {t(language, "trailer.button")}
      </Button>
      {open && (
        <TrailerDialog
          trailer={trailer}
          title={title}
          language={language}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
