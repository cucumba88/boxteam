import { useEffect, useState } from "react";
import { Send, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import AccountTag from "../accounts/AccountTag";
import { closeStrip, isStripClosed, openTelegramLink } from "./telegramPrompt";
import { linksWithoutTelegram, type PeticionesLoginOptions, type PeticionesStatus } from "./types";
import { usePeticionesProfiles } from "./usePeticionesProfiles";
import "./telegramReminder.css";

/** The first FTP account with a request server where the caller still has no
 *  Telegram, or null. Without a request server there is nothing to link. */
export function useTelegramPending(links: PeticionesStatus[], connected: number[]): number | null {
  const profiles = usePeticionesProfiles(connected);
  const key = linksWithoutTelegram(links, profiles).join(",");
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    setPending(null);
    let alive = true;
    void (async () => {
      for (const accountId of key ? key.split(",").map(Number) : []) {
        const { telegram } = await call<PeticionesLoginOptions>("get_peticiones_login_options", { accountId }).catch(() => ({
          telegram: false,
        }));
        if (!alive) return;
        if (telegram) return setPending(accountId);
      }
    })();
    return () => {
      alive = false;
    };
  }, [key]);
  return pending;
}

/** A thin line on every page until Telegram is linked. Closing it hides it
 *  for a week; the bell keeps its dot. */
export default function TelegramReminder({
  language,
  accountId,
  showFtp,
}: {
  language: AppLanguage;
  accountId: number;
  showFtp: boolean;
}) {
  const es = language === "es";
  const [closed, setClosed] = useState(() => isStripClosed(accountId));
  if (closed) return null;
  return (
    <div className="telegram-strip" role="region" aria-label={es ? "Conecta tu Telegram" : "Connect your Telegram"}>
      <Send size={15} aria-hidden="true" className="telegram-strip-icon" />
      <span className="telegram-strip-text">
        {es ? "Conecta tu Telegram para pedir títulos y recibir avisos." : "Connect your Telegram to request titles and get notices."}
      </span>
      {showFtp && <AccountTag accountId={accountId} />}
      <Button size="sm" onClick={() => openTelegramLink(accountId)}>
        {es ? "Conectar" : "Connect"}
      </Button>
      <IconButton
        size="sm"
        variant="ghost"
        icon={X}
        label={es ? "Recordármelo en una semana" : "Remind me in a week"}
        onClick={() => {
          closeStrip(accountId);
          setClosed(true);
        }}
      />
    </div>
  );
}
