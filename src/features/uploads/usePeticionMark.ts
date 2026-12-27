import { useEffect, useState } from "react";
import type { Peticion } from "../peticiones/types";
import {
  findPeticion,
  holdReason,
  markOf,
  wantsUhd,
  type PeticionHold,
  type PeticionMark,
  type UploadTarget,
} from "./peticionMatch";
import { useMissingEpisodes } from "./useUploadPeticiones";

interface UsePeticionMarkOptions {
  accountId: number;
  requests: Peticion[];
  target: UploadTarget;
  /** A whole season folder, not a loose episode. */
  wholeSeason: boolean;
  /** Episodes going up now: this row's and the ones queued before it. */
  episodes: number[];
  onChange: (mark: PeticionMark | null) => void;
}

export interface PeticionMarkState {
  requests: Peticion[];
  detected: Peticion | null;
  checking: boolean;
  hold: PeticionHold | null;
  checked: boolean;
  setChecked: (on: boolean) => void;
  /** Request picked by hand when none was detected. */
  picked: number | null;
  setPicked: (id: number | null) => void;
}

/** Whether an upload answers a request. Lives in the row, not in the field,
 *  so collapsing the row doesn't forget what the user chose. */
export function usePeticionMark({
  accountId,
  requests,
  target,
  wholeSeason,
  episodes,
  onChange,
}: UsePeticionMarkOptions): PeticionMarkState {
  const detected = findPeticion(requests, target);
  const missing = useMissingEpisodes(
    accountId,
    detected,
    detected !== null && wantsUhd(detected),
  );
  const checking = missing === undefined;
  const hold =
    detected && !checking
      ? holdReason(detected, { uhd: target.uhd, wholeSeason, episodes }, missing)
      : null;

  // What the user said wins, until the row turns into another title.
  const subject = `${target.mediaType}:${target.tmdbId}:${target.season}`;
  const [manual, setManual] = useState<{ subject: string; on: boolean }>();
  const [picked, setPicked] = useState<number | null>(null);
  const choice = manual?.subject === subject ? manual.on : null;
  const checked = choice ?? (detected !== null && !checking && hold === null);

  const request = detected ?? requests.find((r) => r.id === picked) ?? null;
  const mark = checked ? markOf(request) : null;
  const markKey = JSON.stringify(mark);
  useEffect(() => {
    onChange(mark);
  }, [markKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    requests,
    detected,
    checking,
    hold,
    checked,
    setChecked: (on) => setManual({ subject, on }),
    picked,
    setPicked,
  };
}
