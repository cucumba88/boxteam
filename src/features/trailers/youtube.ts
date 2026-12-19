import type { AppLanguage } from "../../utils/mediaLanguage";

/** YouTube's privacy-enhanced player (web mode frames it directly). */
export function embedUrl(key: string, language: AppLanguage): string {
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&hl=${language}`;
}

export function watchUrl(key: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(key)}`;
}

/** What to send the player so it starts reporting its events. */
export const LISTEN_MESSAGE = JSON.stringify({ event: "listening", id: 1, channel: "widget" });

/** True when a player message says the video can't be played: removed,
 *  embedding disabled, blocked in the country… */
export function isPlayerError(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    const message: unknown = JSON.parse(data);
    return (
      typeof message === "object" &&
      message !== null &&
      (message as { event?: unknown }).event === "onError"
    );
  } catch {
    return false;
  }
}
