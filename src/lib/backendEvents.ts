import { connectWs, isTauri } from "./transport";

/** Runs `reload` when the backend emits `name` (an event without content that
 *  says something changed), and on the web also after reconnecting. */
export function onBackendChange(name: string, reload: () => void): () => void {
  if (!isTauri()) return connectWs((event) => event === name && reload(), reload);
  let stop: (() => void) | null = null;
  let stopped = false;
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen(name, reload))
    .then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    });
  return () => {
    stopped = true;
    stop?.();
  };
}
