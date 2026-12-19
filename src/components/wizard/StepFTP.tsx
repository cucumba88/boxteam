import { useState } from "react";
import AppIcon from "../AppIcon";
import FtpProtocolFields from "../FtpProtocolFields";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import WizardAccounts from "../../features/accounts/WizardAccounts";
import type { FtpAccount } from "../../features/accounts/types";
import { moveServer, type FtpServer } from "../../features/accounts/protocol";
import { serverForm, testServer, toFtpFields } from "./ftpForm";
import type { WizardConfig } from "./types";
import {
  WizardFooter,
  WizardStatusPill,
  friendlyFtpError,
  wizardField,
  wizardGhostBtn,
  wizardInput,
  wizardLabel,
  wizardSectionCard,
  wizardSubtext,
} from "./wizardUi";

const responsivePairGrid: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  gap: 12,
};

export default function StepFTP({
  defaults,
  extraAccounts,
  onExtraAccounts,
  language,
  onNext,
  onBack,
  transitioning = false,
}: {
  defaults: WizardConfig;
  /** Accounts besides the first one. */
  extraAccounts: FtpAccount[];
  onExtraAccounts: (accounts: FtpAccount[]) => void;
  language: AppLanguage;
  onNext: (p: Partial<WizardConfig>) => void;
  onBack: () => void;
  transitioning?: boolean;
}) {
  const [form, setForm] = useState(() => serverForm(defaults));
  const [status, setStatus] = useState<
    "idle" | "testing" | "ok" | "error" | "stale"
  >(defaults.ftp_host ? "ok" : "idle");
  const [errorMsg, setErrorMsg] = useState("");

  // Any edit after a test invalidates it: the user must re-test before
  // moving on, otherwise "Conectado" would vouch for credentials that were
  // never checked.
  const update = (patch: Partial<FtpServer>) => {
    setForm((f) => ({ ...f, ...patch }));
    setStatus((s) => (s === "ok" || s === "error" ? "stale" : s));
  };

  const set =
    (key: "user" | "pass" | "root") =>
    (e: React.ChangeEvent<HTMLInputElement>) =>
      update({ [key]: e.target.value });

  const test = async () => {
    setStatus("testing");
    setErrorMsg("");
    try {
      setForm(await testServer(form));
      setStatus("ok");
    } catch (e: unknown) {
      setErrorMsg(String(e));
      setStatus("error");
    }
  };

  const canTest = form.host.trim() !== "" && form.user.trim() !== "";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (status === "ok") onNext(toFtpFields(form));
        else if (canTest && status !== "testing") void test();
      }}
      style={{ display: "grid", gap: 16 }}
    >
      <section style={wizardSectionCard}>
        <div style={{ display: "grid", gap: 14 }}>
          <div
            style={{
              ...responsivePairGrid,
              gridTemplateColumns: "minmax(0, 1fr) 110px",
            }}
          >
            <div style={wizardField}>
              <label style={wizardLabel} htmlFor="wiz-ftp-host">
                {t(language, "wizard.host")}
              </label>
              <input
                id="wiz-ftp-host"
                style={wizardInput}
                value={form.host}
                onChange={(e) => update(moveServer({ host: e.target.value }))}
                placeholder="192.168.1.100"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                required
              />
            </div>
            <div style={wizardField}>
              <label style={wizardLabel} htmlFor="wiz-ftp-port">
                {t(language, "wizard.port")}
              </label>
              <input
                id="wiz-ftp-port"
                style={wizardInput}
                type="number"
                min={1}
                max={65535}
                value={form.port}
                onChange={(e) => update(moveServer({ port: Number(e.target.value) || 21 }))}
              />
            </div>
          </div>

          <div style={responsivePairGrid}>
            <div style={wizardField}>
              <label style={wizardLabel} htmlFor="wiz-ftp-user">
                {t(language, "wizard.username")}
              </label>
              <input
                id="wiz-ftp-user"
                style={wizardInput}
                value={form.user}
                onChange={set("user")}
                autoComplete="username"
                spellCheck={false}
                required
              />
            </div>
            <div style={wizardField}>
              <label style={wizardLabel} htmlFor="wiz-ftp-pass">
                {t(language, "wizard.password")}
              </label>
              <input
                id="wiz-ftp-pass"
                style={wizardInput}
                type="password"
                value={form.pass}
                onChange={set("pass")}
                autoComplete="current-password"
              />
            </div>
          </div>

          <div style={wizardField}>
            <label style={wizardLabel} htmlFor="wiz-ftp-root">
              {t(language, "wizard.rootPath")}
            </label>
            <input
              id="wiz-ftp-root"
              style={wizardInput}
              value={form.root}
              onChange={set("root")}
              placeholder="/"
              spellCheck={false}
            />
            <span style={wizardSubtext}>{t(language, "wizard.rootPathHelp")}</span>
          </div>

          <FtpProtocolFields language={language} value={form} onChange={update} />

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              style={wizardGhostBtn(status === "testing" || !canTest)}
              onClick={test}
              disabled={status === "testing" || !canTest}
            >
              <AppIcon name="activity" size={15} strokeWidth={2.1} />
              {status === "testing"
                ? t(language, "common.testing")
                : t(language, "wizard.testConnection")}
            </button>
            {status === "ok" && (
              <WizardStatusPill tone="success">
                {t(language, "common.connected")}
              </WizardStatusPill>
            )}
            {status === "stale" && (
              <span style={wizardSubtext}>{t(language, "wizard.retestNeeded")}</span>
            )}
          </div>
        </div>
      </section>

      {status === "error" && (
        <div
          role="alert"
          style={{
            ...wizardSectionCard,
            boxShadow: "none",
            border:
              "1px solid color-mix(in srgb, var(--color-danger) 40%, transparent)",
            background:
              "color-mix(in srgb, var(--color-danger) 8%, var(--color-surface))",
            display: "grid",
            gap: 4,
          }}
        >
          <div
            style={{ fontSize: 13, fontWeight: 700, color: "var(--color-danger)" }}
          >
            {friendlyFtpError(language, errorMsg)}
          </div>
          {errorMsg && (
            <div style={wizardSubtext}>
              {t(language, "wizard.ftpErrorDetail")}: {errorMsg}
            </div>
          )}
        </div>
      )}

      <WizardAccounts
        language={language}
        main={{ host: form.host, port: form.port, user: form.user, root: form.root }}
        mainReady={status === "ok"}
        accounts={extraAccounts}
        onChange={onExtraAccounts}
      />

      <WizardFooter
        language={language}
        onBack={onBack}
        nextType="submit"
        nextDisabled={status !== "ok"}
        nextBusy={transitioning}
        nextLabel={transitioning ? t(language, "common.loading") : undefined}
      />
    </form>
  );
}
