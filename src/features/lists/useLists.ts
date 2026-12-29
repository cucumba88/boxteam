import { keepAnswer, lastAnswer } from "../../lib/lastAnswers";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../lib/transport";
import { announcePeticionesAccountChange } from "../peticiones/usePeticionesAccount";
import { errorMessage } from "../peticiones/types";
import type { ListCard, ListIndex, SharedList } from "./types";

/** Votes also come from Telegram. */
const REFRESH_MS = 60_000;

/** Loads with `load` now, every minute and on coming back to the window. An
 *  answer that arrives after a newer value is dropped. `key`: under which the
 *  last one is kept, to start with it next time. */
function useFresh<T>(key: string, load: (() => Promise<T>) | null) {
  const [value, setValue] = useState<T | undefined>(() => (load ? lastAnswer<T>(key) : undefined));
  const [error, setError] = useState("");
  const latest = useRef(0);

  const put = useCallback((next: T) => {
    latest.current++;
    keepAnswer(key, next);
    setValue(next);
    setError("");
  }, [key]);

  const refresh = useCallback(async () => {
    if (!load) return;
    const id = ++latest.current;
    try {
      const next = await load();
      if (id !== latest.current) return;
      keepAnswer(key, next);
      setValue(next);
      setError("");
    } catch (e) {
      if (id !== latest.current) return;
      const message = errorMessage(e);
      setError(message);
      // The session ended on the server: the rest of the app re-reads it.
      if (message.includes("Ajustes")) announcePeticionesAccountChange();
    }
  }, [key, load]);

  useEffect(() => {
    latest.current++;
    setValue(load ? lastAnswer<T>(key) : undefined);
    setError("");
    void refresh();
    const again = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    return () => {
      latest.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [key, load, refresh]);

  return { value, error, put, refresh };
}

/** `value`: undefined while loading; null when that server has no lists. */
export function useListIndex(accountId: number | null) {
  const load = useCallback(() => call<ListIndex | null>("get_lists", { accountId }), [accountId]);
  return useFresh(`lists:${accountId}`, accountId == null ? null : load);
}

/** The lists of every account; one that fails is left out. */
export function useAllLists(accounts: number[]) {
  const load = useCallback(async () => {
    const answers = await Promise.allSettled(accounts.map((accountId) => call<ListIndex | null>("get_lists", { accountId })));
    if (answers.length > 0 && answers.every((answer) => answer.status === "rejected")) throw (answers[0] as PromiseRejectedResult).reason;
    return answers.flatMap((answer, i): { accountId: number; card: ListCard }[] =>
      answer.status === "fulfilled" ? (answer.value?.lists ?? []).map((card) => ({ accountId: accounts[i], card })) : [],
    );
  }, [accounts]);
  return useFresh(`lists of ${accounts.join()}`, accounts.length === 0 ? null : load);
}

export function useList(accountId: number, id: number) {
  const load = useCallback(() => call<SharedList>("get_list", { accountId, id }), [accountId, id]);
  return useFresh(`list:${accountId}:${id}`, load);
}
