import { useState } from "react";
import { Activity, LogIn, LogOut } from "lucide-react";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/ui/StatusBadge";
import { formInputStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { errorMessage, isStaffRole } from "./types";
import { usePeticionesAccount } from "./usePeticionesAccount";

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

/** Settings → Peticiones: the shared server URL and the caller's own account. */
export default function PeticionesSettings({
  language,
  url,
  onUrlChange,
  savedUrl,
  canWrite,
  canTest,
}: PeticionesSettingsProps) {
  const es = language === "es";
  const account = usePeticionesAccount();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [test, setTest] = useState<{ state: "idle" | "testing" | "ok" | "error"; text: string }>({
    state: "idle",
    text: "",
  });

  const unsaved = url.trim() !== savedUrl.trim();
  const status = account.status;

  const runTest = async () => {
    setTest({ state: "testing", text: "" });
    try {
      const version = await account.testServer(url);
      setTest({ state: "ok", text: es ? `Servidor encontrado ${version}`.trim() : `Server found ${version}`.trim() });
    } catch (e) {
      setTest({ state: "error", text: errorMessage(e) });
    }
  };

  const connect = async () => {
    if (await account.connect(username, password)) {
      setPassword("");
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
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text)" }}>
              {es ? "Tu cuenta" : "Your account"}
            </div>
            <div style={sub}>
              {es
                ? "Tu usuario de peticiones (el que te dio el bot de Telegram). Cada persona usa el suyo."
                : "Your request account (the one the Telegram bot gave you). Everyone uses their own."}
            </div>
          </div>
          {status?.connected && (
            <StatusBadge tone="success">
              {es ? "Conectado" : "Connected"}
            </StatusBadge>
          )}
        </div>

        {!savedUrl ? (
          <span style={sub}>
            {es ? "Primero guarda la dirección del servidor." : "Save the server address first."}
          </span>
        ) : status?.connected ? (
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
                <label htmlFor="settings-peticiones-user" style={label}>
                  {es ? "Usuario" : "Username"}
                </label>
                <input
                  id="settings-peticiones-user"
                  style={formInputStandard}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </div>
              <div style={field}>
                <label htmlFor="settings-peticiones-pass" style={label}>
                  {es ? "Contraseña" : "Password"}
                </label>
                <input
                  id="settings-peticiones-pass"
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
                    ? "BoxTeam guarda la sesión, no tu contraseña."
                    : "BoxTeam keeps the session, not your password."}
              </span>
              <Button
                type="submit"
                variant="primary"
                icon={LogIn}
                disabled={account.busy || unsaved || !username.trim() || !password}
              >
                {account.busy ? (es ? "Conectando…" : "Connecting…") : es ? "Conectar" : "Connect"}
              </Button>
            </div>
          </form>
        )}
        {account.error && <div style={{ ...sub, color: "var(--color-danger)" }}>{account.error}</div>}
      </div>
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
