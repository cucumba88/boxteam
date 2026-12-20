import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { accountMuted } from "../accounts/AccountRow";
import { PeticionesLogins } from "./PeticionesLogin";
import { usePeticionesLinks } from "./usePeticionesAccount";

/** Settings → FTP accounts on the web for those who aren't admins: their own
 *  sign-in on each one, without its connection. */
export default function MyFtpAccounts({ language }: { language: AppLanguage }) {
  const { links, loading } = usePeticionesLinks();
  if (loading) return null;
  if (links.length === 0) return <span style={accountMuted}>{t(language, "accounts.mineNone")}</span>;
  return <PeticionesLogins language={language} links={links} />;
}
