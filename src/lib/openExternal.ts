import { isTauri } from "./transport";

/** Opens a web page in the user's browser, from the app or from the web UI. */
export function openExternal(url: string): void {
  if (isTauri()) {
    import("@tauri-apps/plugin-opener")
      .then(({ openUrl }) => openUrl(url))
      .catch((e) => console.error("[openExternal] failed", url, e));
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
