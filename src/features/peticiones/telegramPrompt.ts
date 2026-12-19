import type { PeticionesProfile } from "./types";

const OPEN_EVENT = "boxteam:telegram-link";
const LATER_KEY = "boxteam.cuenta.telegramLater";

/** Opens the "link your Telegram" dialog from anywhere. */
export function openTelegramLink(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onOpenTelegramLink(open: () => void): () => void {
  window.addEventListener(OPEN_EVENT, open);
  return () => window.removeEventListener(OPEN_EVENT, open);
}

/** The dialog opens by itself once per sign-in: "Más tarde" leaves only the
 *  reminders in Peticiones and Ajustes. */
export function shouldPrompt(profile: PeticionesProfile | null, later: string | null): boolean {
  return Boolean(profile?.telegram_required && !profile.pending_approval && later !== profile.username);
}

export function postponedFor(): string | null {
  try {
    return localStorage.getItem(LATER_KEY);
  } catch {
    return null;
  }
}

export function postpone(username: string): void {
  try {
    localStorage.setItem(LATER_KEY, username);
  } catch {
    /* storage off */
  }
}

/** A new sign-in asks again. */
export function forgetPostponed(): void {
  try {
    localStorage.removeItem(LATER_KEY);
  } catch {
    /* storage off */
  }
}
