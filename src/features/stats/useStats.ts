import { keepAnswer, lastAnswer } from "../../lib/lastAnswers";
import { useCallback, useEffect, useMemo, useState } from "react";
import { call, isTauri } from "../../lib/transport";
import { errorMessage } from "../peticiones/types";
import type { Downloaded, MemberStats } from "./types";

export interface GroupAnswer {
  /** null: that server is older and has no statistics. */
  stats: MemberStats | null;
  error: string;
}

export interface UseStatsReturn {
  downloads: Downloaded[];
  /** By FTP account, once each server has answered. */
  groups: Map<number, GroupAnswer>;
  loading: boolean;
  error: string;
  refresh: () => Promise<void>;
  /** Appear with my name in that group, or not. Throws if it can't be saved. */
  setNamed: (accountId: number, named: boolean) => Promise<void>;
}

async function loadGroup(accountId: number): Promise<GroupAnswer> {
  try {
    return { stats: await call<MemberStats | null>("get_group_stats", { accountId }), error: "" };
  } catch (e) {
    return { stats: null, error: errorMessage(e) };
  }
}

/** `accounts`: FTP accounts with a Cuenta BoxTeam. A server that fails only
 *  loses its own figures. */
export function useStats(accounts: number[]): UseStatsReturn {
  const key = `stats:${accounts.join()}`;
  const [downloads, setDownloads] = useState<Downloaded[]>(() => lastAnswer("downloaded") ?? []);
  const [groups, setGroups] = useState<Map<number, GroupAnswer>>(() => lastAnswer(key) ?? new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const own = call<Downloaded[]>("get_download_stats")
      .then((list) => {
        if (!alive) return;
        keepAnswer("downloaded", list);
        setDownloads(list);
        setError("");
      })
      .catch((e: unknown) => alive && setError(errorMessage(e)));
    const group = Promise.all(accounts.map(async (id) => [id, await loadGroup(id)] as const)).then(
      (all) => {
        if (!alive) return;
        // One that failed is asked again, not shown failing from the start.
        if (all.every(([, answer]) => !answer.error)) keepAnswer(key, new Map(all));
        setGroups(new Map(all));
      },
    );
    void Promise.all([own, group]).finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [accounts, key, round]);

  const refresh = useCallback(async () => setRound((n) => n + 1), []);

  const setNamed = useCallback(async (accountId: number, named: boolean) => {
    await call<void>("set_stats_named", { accountId, named });
    const answer = await loadGroup(accountId);
    setGroups((old) => new Map(old).set(accountId, answer));
  }, []);

  return useMemo(
    () => ({ downloads, groups, loading, error, refresh, setNamed }),
    [downloads, groups, loading, error, refresh, setNamed],
  );
}

/** Whether my downloads add to the group's totals; null while it loads. */
export function useStatsShare(): { share: boolean | null; setShare: (on: boolean) => Promise<void> } {
  const [share, set] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    call<{ enabled: boolean }>("get_stats_share")
      .then((s) => alive && set(s.enabled))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const setShare = useCallback(async (on: boolean) => {
    await call<void>("set_stats_share", { enabled: on });
    set(on);
  }, []);
  return { share, setShare };
}

/** Saves the image of the year. False if the person cancelled. */
export async function saveImage(png: Blob, name: string): Promise<boolean> {
  if (isTauri()) {
    const bytes = Array.from(new Uint8Array(await png.arrayBuffer()));
    return call<boolean>("save_stats_image", { name, png: bytes });
  }
  const url = URL.createObjectURL(png);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
