import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import Button from "../../components/ui/Button";
import ConfirmDialog from "../../components/ConfirmDialog";
import { formInputStandard } from "../../lib/formStyles";
import { apiBase, getToken } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";

interface WebBackupControlsProps {
  language: AppLanguage;
}

const mutedText: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return body?.error ?? `Error ${response.status}`;
}

function filenameFrom(response: Response): string {
  const header = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(header);
  return match?.[1] ?? "boxteam-library-backup.db";
}

/**
 * Settings → Sistema → Backups in web mode: download the library database
 * and restore one from a file. Both ask for the admin's password again,
 * because a backup carries every stored password and API key.
 */
export default function WebBackupControls({ language }: WebBackupControlsProps) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const authHeader = (): Record<string, string> => {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const exportBackup = async () => {
    setBusy("export");
    setMessage("");
    setError("");
    try {
      const response = await fetch(`${apiBase}/backup/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader() },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filenameFrom(response);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(t(language, "settings.backupExportSuccess"));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const importBackup = async () => {
    if (!pendingFile) return;
    setBusy("import");
    setImportError(null);
    try {
      const form = new FormData();
      // The server checks the password before it stores the file.
      form.append("password", password);
      form.append("file", pendingFile);
      const response = await fetch(`${apiBase}/backup/import`, {
        method: "POST",
        headers: authHeader(),
        body: form,
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      setPendingFile(null);
      setMessage(t(language, "settings.backupImportSuccess"));
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const noPassword = password.length === 0;

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <label
        htmlFor="settings-backup-password"
        style={{ fontSize: 12, fontWeight: 600, color: "var(--color-text)" }}
      >
        {t(language, "settings.backupPassword")}
      </label>
      <input
        id="settings-backup-password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        style={{ ...formInputStandard, maxWidth: 360 }}
      />
      <span style={mutedText}>{t(language, "settings.backupPasswordHint")}</span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        <Button
          icon={Download}
          onClick={() => void exportBackup()}
          disabled={noPassword || busy !== null}
        >
          {busy === "export"
            ? t(language, "settings.backupExporting")
            : t(language, "settings.exportBackup")}
        </Button>
        <Button
          icon={Upload}
          onClick={() => fileInput.current?.click()}
          disabled={noPassword || busy !== null}
        >
          {t(language, "settings.importBackup")}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".db,.sqlite,.sqlite3"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = "";
            if (file) {
              setMessage("");
              setError("");
              setImportError(null);
              setPendingFile(file);
            }
          }}
        />
      </div>
      {message && (
        <span style={{ ...mutedText, color: "var(--color-success)" }}>{message}</span>
      )}
      {error && (
        <span style={{ ...mutedText, color: "var(--color-danger)" }}>{error}</span>
      )}
      <ConfirmDialog
        open={pendingFile !== null}
        title={t(language, "settings.backupImportConfirmTitle")}
        description={t(language, "settings.backupImportConfirmDesc", {
          file: pendingFile?.name ?? "",
        })}
        removes={[t(language, "settings.backupImportReplaces")]}
        keeps={[
          t(language, "settings.backupImportKeepsAccess"),
          t(language, "settings.backupImportKeepsFtp"),
        ]}
        confirmLabel={t(language, "settings.importBackup")}
        cancelLabel={t(language, "common.cancel")}
        busyLabel={t(language, "settings.backupImporting")}
        busy={busy === "import"}
        error={importError}
        onConfirm={() => void importBackup()}
        onCancel={() => {
          setPendingFile(null);
          setImportError(null);
        }}
      />
    </div>
  );
}
