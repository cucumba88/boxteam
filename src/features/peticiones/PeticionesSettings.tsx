import { useEffect, useId, useMemo, useState } from "react";
import { Activity, LogIn, LogOut, Send, ShieldCheck } from "lucide-react";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/ui/StatusBadge";
import { formInputStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { call } from "../../lib/transport";
import { useFtpAccounts } from "../accounts/accountsStore";
import AccountTag from "../accounts/AccountTag";
import { MAIN_ACCOUNT } from "../accounts/types";
import AccountNotice from "./AccountNotice";
import { openTelegramLink } from "./telegramPrompt";
import { errorMessage, isStaffRole, type PeticionesLoginOptions } from "./types";
import { usePeticionesAccount, usePeticionesLinks, type UsePeticionesAccountReturn } from "./usePeticionesAccount";
import { usePeticionesProfiles } from "./usePeticionesProfiles";

interface PeticionesSettingsProps {
  language: AppLanguage;
  /** Server URL in the Settings form (saved with the save bar). */
  url: string;
  onUrlChange: (url: string) => void;
  /** URL as last saved: the account links against this one. */
  savedUrl: string;
  /** May edit the shared URL (desktop, or web admin/editor). */
  canWrite: boolean;
  /** May probe a URL (desktop, or web admin). */
  canTest: boolean;
}

/** Settings → Cuenta BoxTeam: the shared server URL and the caller's own account. */
export default function PeticionesSettings({
  language,
  url,
  onUrlChange,
  savedUrl,
  canWrite,
  canTest,
}: PeticionesSettingsProps) {
  const es = language === "es";
  const account = usePeticionesAccount(MAIN_ACCOUNT);
  const { links } = usePeticionesLinks();
  const others = links.filter((l) => l.account_id !== MAIN_ACCOUNT);
  const ftpAccounts = useFtpAccounts();
  const [test, setTest] = useState<{ state: "idle" | "testing" | "ok" | "error"; text: string }>({
    state: "idle",
    text: "",
  });

  const runTest = async () => {
    setTest({ state: "testing", text: "" });
    try {
      const version = await account.testServer(url);
      setTest({ state: "ok", text: es ? `Servidor encontrado ${version}`.trim() : `Server found ${version}`.trim() });
    } catch (e) {
      setTest({ state: "error", text: errorMessage(e) });
    }
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={field}>
        <label htmlFor="settings-peticiones-url" style={label}>
          {es ? "Dirección del servidor" : "Server address"}
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            id="settings-peticiones-url"
            style={{ ...formInputStandard, flex: "1 1 240px", minWidth: 0 }}
            value={url}
            onChange={(e) => {
              onUrlChange(e.target.value);
              setTest({ state: "idle", text: "" });
            }}
            placeholder="https://peticiones.example.com"
            disabled={!canWrite}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
          />
          {canTest && (
            <Button icon={Activity} disabled={!url.trim() || test.state === "testing"} onClick={() => void runTest()}>
              {test.state === "testing" ? (es ? "Probando…" : "Testing…") : es ? "Probar" : "Test"}
            </Button>
          )}
        </div>
        {test.state === "ok" && <StatusBadge tone="success">{test.text}</StatusBadge>}
        {test.state === "error" && <div style={{ ...sub, color: "var(--color-danger)" }}>{test.text}</div>}
        <span style={sub}>
          {canWrite
            ? es
              ? "La comparte todo el que use esta BoxTeam. Déjala vacía para ocultar la pestaña Peticiones."
              : "Shared by everyone using this BoxTeam. Leave it empty to hide the Requests tab."
            : es
              ? "Solo un administrador puede cambiarla."
              : "Only an admin can change it."}
        </span>
      </div>

      <AccountCard
        language={language}
        account={account}
        accountId={MAIN_ACCOUNT}
        serverUrl={savedUrl}
        unsaved={url.trim() !== savedUrl.trim()}
      />
      {others.map((l) => (
        <OtherAccount key={l.account_id} language={language} accountId={l.account_id} serverUrl={l.server_url} />
      ))}
      {ftpAccounts.length > others.length + 1 && canTest && (
        <span style={sub}>
          {es
            ? "Cada cuenta FTP puede tener su propia dirección: se pone al editarla, en «Cuentas FTP»."
            : "Each FTP account can have its own address: set it when editing the account, in FTP accounts."}
        </span>
      )}
    </div>
  );
}

/** The caller's account on another FTP account's server. */
function OtherAccount({ language, accountId, serverUrl }: { language: AppLanguage; accountId: number; serverUrl: string }) {
  const account = usePeticionesAccount(accountId);
  return <AccountCard language={language} account={account} accountId={accountId} serverUrl={serverUrl} />;
}

/** Signing in and out on one FTP account's server, and its Telegram. */
function AccountCard({
  language,
  account,
  accountId,
  serverUrl,
  unsaved = false,
}: {
  language: AppLanguage;
  account: UsePeticionesAccountReturn;
  accountId: number;
  /** As saved, "" = none yet. */
  serverUrl: string;
  /** The form has another address than the saved one. */
  unsaved?: boolean;
}) {
  const es = language === "es";
  const fieldId = useId();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const connected = Boolean(account.status?.connected);
  const profile = usePeticionesProfiles(useMemo(() => (connected ? [accountId] : []), [connected, accountId])).get(accountId) ?? null;
  const [options, setOptions] = useState<PeticionesLoginOptions | null>(null);
  /** "Soy admin": shows the form next to the FTP button. */
  const [byHand, setByHand] = useState(false);

  useEffect(() => {
    setByHand(false);
    if (!serverUrl || connected) return;
    let alive = true;
    setOptions(null);
    call<PeticionesLoginOptions>("get_peticiones_login_options", { accountId })
      .catch(() => ({ ftp: false, own_ftp_user: null }))
      .then((o) => {
        if (alive) setOptions(o);
      });
    return () => {
      alive = false;
    };
  }, [serverUrl, connected, accountId]);

  const status = account.status;

  const connect = async () => {
    if (await account.connect(username, password)) {
      setPassword("");
    }
  };

  const loginHint = !options
    ? ""
    : options.own_ftp_user
      ? es ? "Usa la cuenta que te dio el owner." : "Use the account the owner gave you."
      : options.ftp
        ? es
          ? "Usa tu usuario y tu contraseña del FTP o, si eres admin, los de tu cuenta."
          : "Use your FTP user and password or, if you're an admin, your account's."
        : es
          ? "¿No tienes cuenta? Escribe /peticiones por privado al bot de Telegram."
          : "No account? Send /peticiones to the Telegram bot in a private chat.";

  return (
    <div
      style={{
        borderRadius: "var(--radius)",
        border: "1px solid color-mix(in srgb, var(--color-border) 72%, transparent)",
        background: "color-mix(in srgb, var(--color-surface-2) 78%, transparent)",
        padding: "0.9rem",
        display: "grid",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 14, fontWeight: 700, color: "var(--color-text)" }}>
            {es ? "Tu cuenta" : "Your account"}
            <AccountTag accountId={accountId} />
          </div>
          <div style={sub}>
            {es
              ? options?.ftp
                ? "Entras con tu usuario del FTP. Los admins usan su propia cuenta."
                : "Con ella pides títulos y votas. Cada persona usa la suya."
              : options?.ftp
                ? "You sign in with your FTP user. Admins use their own account."
                : "It lets you ask for titles and vote. Everyone uses their own."}
          </div>
        </div>
        {status?.connected && (
          <StatusBadge tone="success">
            {es ? "Conectado" : "Connected"}
          </StatusBadge>
        )}
      </div>

      {!serverUrl ? (
        <span style={sub}>
          {es ? "Primero guarda la dirección del servidor." : "Save the server address first."}
        </span>
      ) : status?.connected ? (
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
        <AccountNotice language={language} profile={profile} accountId={accountId} />
        {profile?.telegram_linked != null && !profile.telegram_required && !profile.pending_approval && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13.5, color: "var(--color-text)" }}>Telegram</span>
            {profile.telegram_linked ? (
              <StatusBadge tone="success">{es ? "Vinculado" : "Linked"}</StatusBadge>
            ) : (
              <>
                <StatusBadge>{es ? "Sin vincular" : "Not linked"}</StatusBadge>
                <div style={{ flex: 1 }} />
                <Button size="sm" icon={Send} onClick={() => openTelegramLink(accountId)}>
                  {es ? "Vincular" : "Link"}
                </Button>
              </>
            )}
          </div>
        )}
        </div>
      ) : !options ? (
        <span style={sub}>{es ? "Comprobando el servidor…" : "Checking the server…"}</span>
      ) : options.own_ftp_user && !byHand ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="primary"
              icon={LogIn}
              disabled={account.busy || unsaved}
              onClick={() => void account.connectFtp()}
            >
              {account.busy ? (es ? "Entrando…" : "Signing in…") : es ? "Entrar con mi FTP" : "Sign in with my FTP"}
            </Button>
            <Button variant="ghost" icon={ShieldCheck} disabled={account.busy} onClick={() => setByHand(true)}>
              {es ? "Soy admin" : "I'm an admin"}
            </Button>
          </div>
          <span style={sub}>
            {unsaved ? (
              es ? "Has cambiado la dirección: guarda los ajustes antes de entrar." : "You changed the address: save Settings before signing in."
            ) : (
              <>
                {es ? "Entrarás como " : "You'll sign in as "}
                <strong style={{ color: "var(--color-text)" }}>{options.own_ftp_user}</strong>
                {es
                  ? ", con el usuario y la contraseña que ya usa BoxTeam para el FTP."
                  : ", with the user and password BoxTeam already uses for the FTP."}
              </>
            )}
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
              {unsaved
                ? es
                  ? "Has cambiado la dirección: guarda los ajustes antes de conectar."
                  : "You changed the address: save Settings before connecting."
                : es
                  ? `${loginHint} BoxTeam guarda la sesión, no tu contraseña.`
                  : `${loginHint} BoxTeam keeps the session, not your password.`}
            </span>
            {options.own_ftp_user && (
              <Button variant="ghost" disabled={account.busy} onClick={() => setByHand(false)}>
                {es ? "Volver" : "Back"}
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              icon={LogIn}
              disabled={account.busy || unsaved || !username.trim() || !password}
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

const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };

const label: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};

const sub: React.CSSProperties = { fontSize: 12, lineHeight: 1.5, color: "var(--color-text-muted)" };
