import { MAIN_ACCOUNT } from "../accounts/types";
import type { PeticionesProfile } from "./types";

const OPEN_EVENT = "boxteam:telegram-link";
const LATER_KEY = "boxteam.cuenta.telegramLater";

/** Each FTP account has its own link; the main one keeps the key it had. */
const laterKey = (accountId: number) => (accountId === MAIN_ACCOUNT ? LATER_KEY : `${LATER_KEY}.${accountId}`);

/** Opens the "link your Telegram" dialog from anywhere. */
export function openTelegramLink(accountId: number): void {
  window.dispatchEvent(new CustomEvent<number>(OPEN_EVENT, { detail: accountId }));
}

export function onOpenTelegramLink(open: (accountId: number) => void): () => void {
  const listener = (e: Event) => open((e as CustomEvent<number>).detail);
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

/** The dialog opens by itself once per sign-in: "Más tarde" leaves only the
 *  reminders in Peticiones and Ajustes. */
export function shouldPrompt(profile: PeticionesProfile | null, later: string | null): boolean {
  return Boolean(profile?.telegram_required && !profile.pending_approval && later !== profile.username);
}

export function postponedFor(accountId: number): string | null {
  try {
    return localStorage.getItem(laterKey(accountId));
  } catch {
    return null;
  }
}

export function postpone(accountId: number, username: string): void {
  try {
    localStorage.setItem(laterKey(accountId), username);
  } catch {
    /* storage off */
  }
}

/** A new sign-in asks again. */
export function forgetPostponed(accountId: number): void {
  try {
    localStorage.removeItem(laterKey(accountId));
  } catch {
    /* storage off */
  }
}
