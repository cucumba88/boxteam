import { useState } from "react";
import { UserRound } from "lucide-react";
import "./people.css";

interface PersonPhotoProps {
  photo: string | null;
  size: number;
}

/** Round photo of someone, or an outline when TMDB has none. Next to their
 *  name, so it says nothing to screen readers. */
export default function PersonPhoto({ photo, size }: PersonPhotoProps) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="person-photo" style={{ width: size, height: size }} aria-hidden="true">
      {photo && !broken ? (
        <img
          src={`https://image.tmdb.org/t/p/${size > 40 ? "w185" : "w45"}${photo}`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : (
        <UserRound size={Math.round(size * 0.5)} strokeWidth={1.6} />
      )}
    </span>
  );
}
