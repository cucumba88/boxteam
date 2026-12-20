import { useEffect } from "react";
import { refreshFtpAccounts } from "../../features/accounts/accountsStore";
import { PeticionesLogins } from "../../features/peticiones/PeticionesLogin";
import TelegramLinkPrompt from "../../features/peticiones/TelegramLinkPrompt";
import { postpone } from "../../features/peticiones/telegramPrompt";
import { usePeticionesLinks } from "../../features/peticiones/usePeticionesAccount";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { WizardFooter, wizardSubtext } from "./wizardUi";

/** Last first-run step, with everything saved: «Conectar Telegram» on each
 *  FTP account that has a request server. Optional. */
export default function StepPeticiones({ language, onFinish }: { language: AppLanguage; onFinish: () => void }) {
  const { links } = usePeticionesLinks();
  useEffect(() => {
    void refreshFtpAccounts();
  }, []);

  const finish = () => {
    // Left for later here: the main screen doesn't ask again.
    for (const l of links) if (!l.connected) postpone(l.account_id);
    onFinish();
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <PeticionesLogins language={language} links={links} />
      <span style={wizardSubtext}>{t(language, "wizard.peticionesLater")}</span>
      <TelegramLinkPrompt language={language} links={links} auto={false} />
      <WizardFooter language={language} nextTone="success" nextLabel={t(language, "wizard.peticionesFinish")} onNext={finish} />
    </div>
  );
}
