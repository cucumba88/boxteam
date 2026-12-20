import { MAIN_ACCOUNT } from "../accounts/types";

const OPEN_EVENT = "boxteam:telegram-link";
const LATER_KEY = "boxteam.cuenta.telegramLater";

/** Each FTP account has its own link. */
const laterKey = (accountId: number) => (accountId === MAIN_ACCOUNT ? LATER_KEY : `${LATER_KEY}.${accountId}`);

/** Opens the "connect your Telegram" dialog from anywhere. */
export function openTelegramLink(accountId: number): void {
  window.dispatchEvent(new CustomEvent<number>(OPEN_EVENT, { detail: accountId }));
}

export function onOpenTelegramLink(open: (accountId: number) => void): () => void {
  const listener = (e: Event) => open((e as CustomEvent<number>).detail);
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

/** The dialog opens by itself once: after "Más tarde", or after signing out
 *  on purpose, only the buttons in Peticiones and Ajustes remain. */
export function isPostponed(accountId: number): boolean {
  try {
    return localStorage.getItem(laterKey(accountId)) != null;
  } catch {
    return true;
  }
}

export function postpone(accountId: number): void {
  try {
    localStorage.setItem(laterKey(accountId), "1");
  } catch {
    /* storage off */
  }
}

/** After signing in, a session that ends later asks again. */
export function forgetPostponed(accountId: number): void {
  try {
    localStorage.removeItem(laterKey(accountId));
  } catch {
    /* storage off */
  }
}
