import { useCallback } from "react";
import { pushToast } from "../../components/Toaster";
import { openTelegramLink } from "./telegramPrompt";
import type { PeticionesProfile } from "./types";

/** Asking and voting go through here: without Telegram it offers to link it,
 *  and while the account waits for an admin it says so. */
export function useWhenLinked(profile: PeticionesProfile | null, es: boolean): (action: () => void) => void {
  return useCallback(
    (action: () => void) => {
      if (profile?.pending_approval) {
        pushToast({
          kind: "info",
          title: es ? "Un admin tiene que aprobar tu cuenta antes" : "An admin has to approve your account first",
          subject: es ? "El bot de Telegram te avisará." : "The Telegram bot will tell you.",
        });
      } else if (profile?.telegram_required) openTelegramLink();
      else action();
    },
    [profile, es],
  );
}
