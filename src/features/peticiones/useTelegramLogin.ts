import { useEffect, useState } from "react";
import { call } from "../../lib/transport";
import type { PeticionesLoginOptions } from "./types";

/** Whether that FTP account's server takes «Conectar Telegram». null while
 *  asking; false on older servers and when it can't be reached. */
export function useTelegramLogin(accountId: number | null, serverUrl = ""): boolean | null {
  const [telegram, setTelegram] = useState<boolean | null>(null);
  useEffect(() => {
    setTelegram(null);
    if (accountId == null) return;
    let alive = true;
    call<PeticionesLoginOptions>("get_peticiones_login_options", { accountId })
      .catch(() => ({ telegram: false }))
      .then((o) => {
        if (alive) setTelegram(o.telegram);
      });
    return () => {
      alive = false;
    };
  }, [accountId, serverUrl]);
  return telegram;
}
