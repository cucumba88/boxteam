import { useId, useMemo, useState } from "react";
import { LogIn, LogOut, Send } from "lucide-react";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/ui/StatusBadge";
import { formInputStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { useFtpAccounts } from "../accounts/accountsStore";
import { accountCard } from "../accounts/AccountRow";
import { AccountDot } from "../accounts/AccountTag";
import { openTelegramLink } from "./telegramPrompt";
import { GUEST_WAITS, isStaffRole, type PeticionesStatus } from "./types";
import { usePeticionesAccount } from "./usePeticionesAccount";
import { useTelegramLogin } from "./useTelegramLogin";
import { usePeticionesProfiles } from "./usePeticionesProfiles";

/** Every FTP account with a request server and the caller's sign-in there:
 *  the setup wizard, and Settings for those who can't edit the accounts. */
export function PeticionesLogins({ language, links }: { language: AppLanguage; links: PeticionesStatus[] }) {
  const accounts = useFtpAccounts();
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {links.map((l) => {
        const ftp = accounts.find((a) => a.id === l.account_id);
        return (
          <div key={l.account_id} data-ftp-account={l.account_id} style={accountCard}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <AccountDot color={ftp?.color ?? "violet"} size={12} />
              <span style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text)", overflowWrap: "anywhere" }}>
                {ftp?.name ?? "FTP"}
              </span>
            </div>
            <PeticionesLogin language={language} accountId={l.account_id} serverUrl={l.server_url} />
          </div>
        );
      })}
    </div>
  );
}

/** "Peticiones" in an FTP account's card: the caller signs in and out of its
 *  request server, and links Telegram. */
export default function PeticionesLogin({
  language,
  accountId,
  serverUrl,
}: {
  language: AppLanguage;
  accountId: number;
  /** As saved, "" = none. */
  serverUrl: string;
}) {
  const account = usePeticionesAccount(accountId);
  const es = language === "es";
  const fieldId = useId();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const through = account.status?.through;
  /** With an account of their own, and not an admin's. */
  const connected = Boolean(account.status?.connected) && !through;
  const profile = usePeticionesProfiles(useMemo(() => (connected ? [accountId] : []), [connected, accountId])).get(accountId) ?? null;
  /** An admin asks for them: nothing to sign in to. */
  const guest = Boolean(account.status?.guest);
  const telegram = useTelegramLogin(serverUrl && !account.loading && !connected && !guest ? accountId : null, serverUrl);
  /** Accounts from before Telegram sign-in, and staff: the form instead of the button. */
  const [byHand, setByHand] = useState(false);

  const status = account.status;

  const connect = async () => {
    if (await account.connect(username, password)) {
      setPassword("");
    }
  };

  const loginHint = telegram
    ? ""
    : es
      ? "¿No tienes cuenta? Escribe /peticiones por privado al bot de Telegram. "
      : "No account? Send /peticiones to the Telegram bot in a private chat. ";

  return (
    <div
      data-peticiones-login={accountId}
      style={{ display: "grid", gap: 10, paddingTop: 12, borderTop: "1px solid color-mix(in srgb, var(--color-border) 60%, transparent)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--color-text)" }}>{es ? "Peticiones" : "Requests"}</span>
        {connected && <StatusBadge tone="success">{es ? "Conectado" : "Connected"}</StatusBadge>}
        {serverUrl && <span style={{ ...sub, overflowWrap: "anywhere" }}>{serverUrl.replace(/^https?:\/\//, "")}</span>}
      </div>

      {through && (
        <span style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--color-text)" }}>
          {es ? "Pides en nombre de " : "You ask in the name of "}
          <strong>{through.username}</strong>
          {through.approval ? (es ? ", con aprobación." : ", with approval.") : "."}
        </span>
      )}

      {!serverUrl ? (
        <span style={sub}>
          {es ? "Sin dirección. Si este FTP tiene peticiones, ponla al editar la cuenta." : "No address. If this FTP has requests, set it when editing the account."}
        </span>
      ) : guest ? (
        !through && <span style={sub}>{es ? GUEST_WAITS.es : GUEST_WAITS.en}</span>
      ) : status && connected ? (
        <div style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13.5, color: "var(--color-text)", overflowWrap: "anywhere" }}>
            {es ? "Entras como " : "Signed in as "}
            <strong>{status.username}</strong>
            {isStaffRole(status.role) && (
              <span style={{ color: "var(--color-text-muted)" }}>
                {" "}
                · {status.role === "owner" ? "owner" : "admin"}
              </span>
            )}
          </span>
          <div style={{ flex: 1 }} />
          <Button variant="ghost" icon={LogOut} disabled={account.busy} onClick={() => void account.disconnect()}>
            {es ? "Desconectar" : "Disconnect"}
          </Button>
        </div>
        {profile?.telegram_linked != null && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13.5, color: "var(--color-text)" }}>Telegram</span>
            {profile.telegram_linked ? (
              <StatusBadge tone="success">{es ? "Vinculado" : "Linked"}</StatusBadge>
            ) : (
              <>
                <StatusBadge>{es ? "Sin vincular" : "Not linked"}</StatusBadge>
                <div style={{ flex: 1 }} />
                {isStaffRole(profile.role) ? (
                  <span style={{ fontSize: 13, color: "var(--color-text-muted)" }}>
                    {es ? "Vincúlalo en el panel, en «Mi cuenta»." : "Link it in the dashboard, under “Mi cuenta”."}
                  </span>
                ) : (
                  <Button size="sm" icon={Send} onClick={() => openTelegramLink(accountId)}>
                    {es ? "Vincular" : "Link"}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        </div>
      ) : telegram == null ? (
        <span style={sub}>{es ? "Comprobando el servidor…" : "Checking the server…"}</span>
      ) : telegram && !byHand ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div>
            <Button variant="primary" icon={Send} onClick={() => openTelegramLink(accountId)}>
              {es ? "Conectar Telegram" : "Connect Telegram"}
            </Button>
          </div>
          <span style={sub}>
            {es ? "Lo confirmas una vez en Telegram y listo. " : "Confirm once in Telegram and that's it. "}
            <button type="button" style={quietLink} onClick={() => setByHand(true)}>
              {es ? "Ya tengo usuario y contraseña" : "I already have a username and password"}
            </button>
          </span>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
          style={{ display: "grid", gap: 12 }}
        >
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))" }}>
            <div style={field}>
              <label htmlFor={`${fieldId}-user`} style={label}>
                {es ? "Usuario" : "Username"}
              </label>
              <input
                id={`${fieldId}-user`}
                style={formInputStandard}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            <div style={field}>
              <label htmlFor={`${fieldId}-pass`} style={label}>
                {es ? "Contraseña" : "Password"}
              </label>
              <input
                id={`${fieldId}-pass`}
                type="password"
                style={formInputStandard}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ ...sub, flex: "1 1 220px" }}>
              {es
                ? `${loginHint}BoxTeam guarda la sesión, no tu contraseña.`
                : `${loginHint}BoxTeam keeps the session, not your password.`}
            </span>
            {telegram && (
              <Button variant="ghost" disabled={account.busy} onClick={() => setByHand(false)}>
                {es ? "Volver" : "Back"}
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              icon={LogIn}
              disabled={account.busy || !username.trim() || !password}
            >
              {account.busy ? (es ? "Entrando…" : "Connecting…") : es ? "Entrar" : "Sign in"}
            </Button>
          </div>
        </form>
      )}
      {account.error && <div style={{ ...sub, color: "var(--color-danger)" }}>{account.error}</div>}
    </div>
  );
}

/** For the way in that few need: there, without competing with the button. */
export const quietLink: React.CSSProperties = {
  padding: "4px 0",
  border: 0,
  background: "none",
  font: "inherit",
  color: "inherit",
  textDecoration: "underline",
  textUnderlineOffset: 3,
  cursor: "pointer",
};

const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };

const label: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};

const sub: React.CSSProperties = { fontSize: 12, lineHeight: 1.5, color: "var(--color-text-muted)" };
