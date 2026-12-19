import { useCallback, useMemo } from "react";
import { pushToast } from "../../components/Toaster";
import { openTelegramLink } from "./telegramPrompt";
import { canAsk } from "./types";
import type { PeticionesProfiles } from "./usePeticionesProfiles";

export interface UseWhenLinkedReturn {
  /** Runs `action` if that FTP's account (or, without one, any of them) may
   *  ask and vote. If not, it offers to link Telegram or says what's missing. */
  whenLinked: (action: () => void, accountId?: number) => void;
  /** The FTP accounts to ask through. */
  ready: number[];
}

/** Asking and voting go through here. */
export function useWhenLinked(accounts: number[], profiles: PeticionesProfiles, es: boolean): UseWhenLinkedReturn {
  const ready = useMemo(() => accounts.filter((id) => canAsk(profiles.get(id))), [accounts, profiles]);
  const whenLinked = useCallback(
    (action: () => void, accountId?: number) => {
      if (accountId != null ? ready.includes(accountId) : ready.length > 0) {
        action();
        return;
      }
      const blocked = accountId != null ? [accountId] : accounts;
      const unlinked = blocked.find((id) => profiles.get(id)?.telegram_required && !profiles.get(id)?.pending_approval);
      if (unlinked != null) openTelegramLink(unlinked);
      else {
        pushToast({
          kind: "info",
          title: es ? "Un admin tiene que aprobar tu cuenta antes" : "An admin has to approve your account first",
          subject: es ? "El bot de Telegram te avisará." : "The Telegram bot will tell you.",
        });
      }
    },
    [accounts, profiles, ready, es],
  );
  return { whenLinked, ready };
}
