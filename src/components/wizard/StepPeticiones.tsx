import { useState } from "react";
import AppIcon from "../AppIcon";
import { openExternal } from "../ApiKeysGuideLink";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import type { PeticionesStatus } from "../../features/peticiones/types";
import { errorMessage } from "../../features/peticiones/types";
import {
  WizardFooter,
  WizardStatusPill,
  wizardField,
  wizardGhostBtn,
  wizardInput,
  wizardLabel,
  wizardSectionCard,
  wizardSubtext,
} from "./wizardUi";

/** Telegram bot that hands out accounts (`/peticiones` in a DM). */
export const PETICIONES_BOT = "@BoxTeamAppBot";
const PETICIONES_BOT_URL = "https://t.me/BoxTeamAppBot";

/** What the step hands back: the URL to save ("" = skipped) and who linked. */
export interface PeticionesChoice {
  peticiones_url: string;
  peticiones_user: string;
}

/**
 * Optional first-run step: request-server URL plus the user's own account.
 * "Comprobar y conectar" logs in for real (the backend keeps the session, not
 * the password), so a wrong address or password shows up here, not later.
 * The URL starts empty on purpose: the repo is public and the bot hands it out.
 */
export default function StepPeticiones({
  language,
  defaults,
  ftp,
  onNext,
  onBack,
  nextLabel,
  skipLabel,
  busy = false,
}: {
  language: AppLanguage;
  defaults: PeticionesChoice;
  /** Desktop: the FTP from the first step, to sign in with it. */
  ftp?: { ftp_host: string; ftp_port: number; ftp_user: string; ftp_pass: string };
  onNext: (choice: PeticionesChoice) => void;
  onBack?: () => void;
  /** Footer label once connected (default "Siguiente"). */
  nextLabel?: string;
  /** Footer label while not connected (default "Saltar este paso"). */
  skipLabel?: string;
  busy?: boolean;
}) {
  const [url, setUrl] = useState(defaults.peticiones_url);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [linked, setLinked] = useState<PeticionesChoice | null>(
    defaults.peticiones_url && defaults.peticiones_user ? defaults : null,
  );
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  const [byHand, setByHand] = useState(false);
  const ownFtp = ftp?.ftp_host && ftp.ftp_user && ftp.ftp_pass ? ftp : null;
  const withFtp = Boolean(ownFtp) && !byHand;

  const canCheck = withFtp ? !!url.trim() && !checking : !!url.trim() && !!username.trim() && !!password && !checking;

  const check = async () => {
    if (!canCheck) return;
    setChecking(true);
    setError("");
    try {
      const status =
        withFtp && ownFtp
          ? await call<PeticionesStatus>("connect_peticiones_ftp", {
              url: url.trim(),
              host: ownFtp.ftp_host,
              port: ownFtp.ftp_port,
              username: ownFtp.ftp_user,
              password: ownFtp.ftp_pass,
            })
          : await call<PeticionesStatus>("connect_peticiones", {
              url: url.trim(),
              username: username.trim(),
              password,
            });
      setPassword("");
      setUrl(status.server_url);
      setLinked({
        peticiones_url: status.server_url,
        peticiones_user: status.username ?? username.trim(),
      });
    } catch (e) {
      setError(errorMessage(e));
      // The FTP didn't work here (older server, another FTP): offer the form.
      if (withFtp) setByHand(true);
    } finally {
      setChecking(false);
    }
  };

  /** Drops a link made here, so a skipped step leaves nothing behind. */
  const forget = async () => {
    setLinked(null);
    setError("");
    await call("disconnect_peticiones").catch(() => undefined);
  };

  const skip = async () => {
    if (linked) await forget();
    onNext({ peticiones_url: "", peticiones_user: "" });
  };

  const howTo = t(language, "wizard.peticionesHowTo").split("{bot}");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (linked) onNext(linked);
        else void check();
      }}
      style={{ display: "grid", gap: 16 }}
    >
      <section style={wizardSectionCard}>
        {linked ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <WizardStatusPill tone="success">
              {t(language, "wizard.peticionesConnectedAs").replace("{user}", linked.peticiones_user)}
            </WizardStatusPill>
            <span style={{ ...wizardSubtext, overflowWrap: "anywhere", flex: "1 1 200px" }}>
              {linked.peticiones_url}
            </span>
            <button type="button" style={wizardGhostBtn()} onClick={() => void forget()}>
              {t(language, "wizard.peticionesChange")}
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 16 }}>
            <div style={wizardField}>
              <label style={wizardLabel} htmlFor="wiz-pet-url">
                {t(language, "wizard.peticionesUrl")}
              </label>
              <input
                id="wiz-pet-url"
                style={wizardInput}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError("");
                }}
                placeholder="https://peticiones.example.com"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            {!withFtp && (
            <div
              style={{
                display: "grid",
                gap: 12,
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
              }}
            >
              <div style={wizardField}>
                <label style={wizardLabel} htmlFor="wiz-pet-user">
                  {t(language, "wizard.peticionesUser")}
                </label>
                <input
                  id="wiz-pet-user"
                  style={wizardInput}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setError("");
                  }}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </div>
              <div style={wizardField}>
                <label style={wizardLabel} htmlFor="wiz-pet-pass">
                  {t(language, "wizard.peticionesPass")}
                </label>
                <input
                  id="wiz-pet-pass"
                  type="password"
                  style={wizardInput}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError("");
                  }}
                  autoComplete="current-password"
                />
              </div>
            </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="submit"
                style={wizardGhostBtn(!canCheck)}
                disabled={!canCheck}
              >
                <AppIcon
                  name={checking ? "refresh-cw" : "check"}
                  size={15}
                  strokeWidth={2.2}
                />
                {checking
                  ? t(language, "wizard.peticionesConnecting")
                  : withFtp && ownFtp
                    ? t(language, "wizard.peticionesFtp").replace("{user}", ownFtp.ftp_user)
                    : t(language, "wizard.peticionesConnect")}
              </button>
              {ownFtp && (
                <button
                  type="button"
                  style={wizardGhostBtn(checking)}
                  disabled={checking}
                  onClick={() => {
                    setByHand(!byHand);
                    setError("");
                  }}
                >
                  {t(language, byHand ? "wizard.peticionesBack" : "wizard.peticionesAdmin")}
                </button>
              )}
            </div>
            {withFtp && <span style={wizardSubtext}>{t(language, "wizard.peticionesFtpHelp")}</span>}
            <span style={wizardSubtext}>
              {howTo[0]}
              <button
                type="button"
                onClick={() => openExternal(PETICIONES_BOT_URL)}
                style={{
                  background: "none",
                  border: "none",
                  padding: 0,
                  font: "inherit",
                  color: "var(--color-primary)",
                  fontWeight: 600,
                  cursor: "pointer",
                  textDecoration: "underline",
                }}
              >
                {PETICIONES_BOT}
              </button>
              {howTo[1] ?? ""} {t(language, "wizard.peticionesLater")}
            </span>
          </div>
        )}
      </section>

      {error && (
        <div role="alert" style={{ ...wizardSubtext, color: "var(--color-danger)" }}>
          {error}
        </div>
      )}

      <WizardFooter
        language={language}
        onBack={onBack}
        nextType="button"
        nextBusy={busy}
        nextTone={nextLabel && linked ? "success" : "primary"}
        nextLabel={
          linked
            ? nextLabel
            : (skipLabel ?? t(language, "wizard.peticionesSkip"))
        }
        onNext={() => (linked ? onNext(linked) : void skip())}
      />
    </form>
  );
}
