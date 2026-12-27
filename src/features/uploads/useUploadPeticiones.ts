import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PeticionesStatus, Peticion } from "../peticiones/types";

/** Open requests of the FTP account the files go to. null = that account has
 *  no request server; empty when the user isn't connected or it doesn't
 *  answer (the upload can still be marked by hand). */
export function useUploadPeticiones(accountId: number): Peticion[] | null {
  const [requests, setRequests] = useState<Peticion[] | null>(null);
  useEffect(() => {
    let alive = true;
    setRequests(null);
    void (async () => {
      try {
        const links = await invoke<PeticionesStatus[]>("list_peticiones_accounts");
        const link = links.find((l) => l.account_id === accountId && l.server_url);
        if (!link || !alive) return;
        setRequests([]);
        if (!link.connected) return;
        const open = await invoke<Peticion[]>("list_peticiones", {
          accountId,
          filter: "open",
        });
        if (alive) setRequests(open);
      } catch (e: unknown) {
        console.warn("No se han podido leer las peticiones:", e);
      }
    })();
    return () => {
      alive = false;
    };
  }, [accountId]);
  return requests;
}

/** Aired episodes of a requested season the library still lacks.
 *  undefined = checking, null = couldn't tell. */
export function useMissingEpisodes(
  accountId: number,
  request: Peticion | null,
  uhd: boolean,
): number[] | null | undefined {
  const tmdbId = request?.media_type === "tv" ? request.tmdb_id : null;
  const season = request?.season ?? null;
  const key = tmdbId !== null && season !== null ? `${accountId}:${tmdbId}:${season}:${uhd}` : "";
  const [answer, setAnswer] = useState<{ key: string; missing: number[] | null }>();
  useEffect(() => {
    if (!key) return;
    let alive = true;
    invoke<number[]>("get_peticion_missing_episodes", { accountId, tmdbId, season, uhd })
      .then((missing) => alive && setAnswer({ key, missing }))
      .catch(() => alive && setAnswer({ key, missing: null }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return null;
  return answer?.key === key ? answer.missing : undefined;
}
