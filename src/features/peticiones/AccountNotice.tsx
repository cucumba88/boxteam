import { Clock, Send } from "lucide-react";
import Button from "../../components/ui/Button";
import type { AppLanguage } from "../../utils/mediaLanguage";
import AccountTag from "../accounts/AccountTag";
import { openTelegramLink } from "./telegramPrompt";
import type { PeticionesProfile } from "./types";

/** What still keeps this account from asking and voting, if anything. */
export default function AccountNotice({
  language,
  profile,
  accountId,
  showFtp = false,
}: {
  language: AppLanguage;
  profile: PeticionesProfile | null;
  accountId: number;
  /** Says which FTP it is about. */
  showFtp?: boolean;
}) {
  const es = language === "es";
  if (!profile || (!profile.pending_approval && !profile.telegram_required)) return null;
  const Icon = profile.pending_approval ? Clock : Send;
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        flexWrap: "wrap",
        padding: "10px 14px",
        borderRadius: "var(--radius)",
        background: "color-mix(in srgb, var(--color-primary) 12%, transparent)",
        color: "var(--color-text)",
        fontSize: 13,
        lineHeight: 1.5,
      }}
    >
      <Icon size={16} aria-hidden="true" style={{ color: "var(--color-primary)", flexShrink: 0 }} />
      {showFtp && <AccountTag accountId={accountId} />}
      <span style={{ flex: "1 1 200px" }}>
        {profile.pending_approval
          ? es
            ? "Un admin tiene que aprobar tu cuenta. Mientras tanto puedes mirar; el bot te avisará."
            : "An admin has to approve your account. You can look around meanwhile; the bot will tell you."
          : es
            ? "Vincula tu Telegram para pedir títulos y votar."
            : "Link your Telegram to ask for titles and vote."}
      </span>
      {!profile.pending_approval && (
        <Button size="sm" variant="primary" onClick={() => openTelegramLink(accountId)}>
          {es ? "Vincular Telegram" : "Link Telegram"}
        </Button>
      )}
    </div>
  );
}
