import { useBackClose } from "../../lib/backClose";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Folders, FolderSearch, Inbox, Save, Server, ShieldCheck, Upload } from "lucide-react";
import FtpPermissionsPanel from "../../components/FtpPermissionsPanel";
import FtpTlsFields from "../../components/FtpTlsFields";
import Toggle from "../../components/Toggle";
import { friendlyFtpError } from "../../components/wizard/wizardUi";
import Button from "../../components/ui/Button";
import { formInputStandard, formSelectStandard } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import type { FolderTypeValue } from "../../utils/folderTypes";
import { t } from "../../utils/i18n";
import TelegramSetupWizard from "../notifications/TelegramSetupWizard";
import { errorMessage } from "../peticiones/types";
import BoxteamUrlField from "./BoxteamUrlField";
import EditorBlock from "./EditorBlock";
import { readFolderTypes, withInferredTypes } from "./folderTypes";
import { ACCOUNT_COLORS, MAIN_ACCOUNT, type AccountColor, type FtpAccount } from "./types";
import { FtpConnectError, listRootFolders } from "./useAccountsAdmin";

const label: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--color-text-muted)",
};
const hint: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};
const row: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: 12,
};

const FOLDER_TYPES = [
  ["movie", "settings.movies"],
  ["classic", "settings.classics"],
  ["tv", "settings.tvShows"],
  ["classic_tv", "settings.classicTv"],
  ["documentary", "settings.documentaries"],
  ["mixed", "settings.mixed"],
] as const;

type SwitchKey = "allow_uploads" | "is_default" | "count_peticiones" | "notify_telegram";
const UPLOAD_SWITCHES = [
  ["allow_uploads", "accounts.allowUploads", "accounts.allowUploadsHint"],
  ["is_default", "accounts.default", "accounts.defaultHint"],
  ["notify_telegram", "accounts.telegram", "accounts.telegramHint"],
] as const;
const REQUEST_SWITCHES = [["count_peticiones", "accounts.peticiones", "accounts.peticionesHint"]] as const;

function Field({ text, children }: { text: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div style={{ display: "grid", gap: 6, minWidth: 0 }}>
      <label htmlFor={id} style={label}>{text}</label>
      {children(id)}
    </div>
  );
}

function errorText(language: AppLanguage, e: unknown): string {
  return e instanceof FtpConnectError
    ? `${friendlyFtpError(language, e.message)} (${e.message})`
    : errorMessage(e);
}

function foldersSummary(language: AppLanguage, count: number): string {
  if (count === 0) return t(language, "accounts.foldersNone");
  return count === 1 ? t(language, "accounts.foldersOne") : t(language, "accounts.foldersMany", { count: String(count) });
}

function uploadsSummary(language: AppLanguage, a: FtpAccount): string {
  return [
    t(language, a.allow_uploads ? "accounts.uploadsOn" : "accounts.uploadsOff"),
    ...(a.is_default ? [t(language, "accounts.defaultFlag")] : []),
    ...(a.notify_telegram ? [t(language, "accounts.announces")] : []),
  ].join(" · ");
}

function SwitchRow({
  title,
  text,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  text: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
      <div style={{ display: "grid", gap: 2 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text)" }}>{title}</span>
        <span style={hint}>{text}</span>
      </div>
      <Toggle label={title} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** Add or edit one account, in blocks: connection, folders, uploads, requests
 *  and permissions. Editing shows them closed, each with what it has set. */
export default function AccountEditor({
  account,
  draft = false,
  language,
  onSave,
  onClose,
}: {
  account: FtpAccount;
  /** In the setup wizard: not stored yet, and its uses wait for Settings. */
  draft?: boolean;
  language: AppLanguage;
  onSave: (account: FtpAccount) => Promise<void>;
  onClose: () => void;
}) {
  useBackClose(() => !busy && onClose());
  const [form, setForm] = useState(account);
  const [dirs, setDirs] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"dirs" | "save" | null>(null);
  const [error, setError] = useState("");
  const [ownChannel, setOwnChannel] = useState(account.telegram_chat_id !== "" || account.telegram_bot_token !== "");
  const titleId = useId();
  const isMain = form.id === MAIN_ACCOUNT;
  const isNew = account.id === 0 && !account.name;
  const patch = (values: Partial<FtpAccount>) => setForm((f) => ({ ...f, ...values }));
  const ready = form.name.trim() !== "" && form.host.trim() !== "" && form.user.trim() !== "";

  useEffect(() => {
    // Capture phase: Escape closes this, not Settings or the dialog below.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // The Telegram guide opens on top and closes first.
      const top = [...document.querySelectorAll('[aria-modal="true"]')].pop();
      if (top?.getAttribute("aria-labelledby") !== titleId) return;
      e.stopPropagation();
      if (!busy) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, onClose, titleId]);

  const types = readFolderTypes(form.folder_types);
  const folders = dirs ?? Object.keys(types);

  const loadFolders = async () => {
    setBusy("dirs");
    setError("");
    try {
      const found = await listRootFolders(form);
      setDirs(found);
      setForm((f) => ({ ...f, folder_types: withInferredTypes(f.folder_types, found) }));
    } catch (e: unknown) {
      setError(errorText(language, e));
    } finally {
      setBusy(null);
    }
  };

  const setType = (dir: string, value: string) => {
    const next = { ...types };
    if (value) next[dir] = value as FolderTypeValue;
    else delete next[dir];
    patch({ folder_types: JSON.stringify(next) });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // React events leave the portal: the wizard step is a form too.
    event.stopPropagation();
    if (!ready || busy) return;
    setBusy("save");
    setError("");
    try {
      await onSave(form);
      onClose();
    } catch (e: unknown) {
      setError(errorText(language, e));
      setBusy(null);
    }
  };

  const toggle = (key: SwitchKey, on: boolean) =>
    // Where uploads go by default has to be an account that takes them.
    patch(key === "allow_uploads" && !on ? { allow_uploads: false, is_default: false } : { [key]: on });

  const switchRow = ([key, title, text]: (typeof UPLOAD_SWITCHES | typeof REQUEST_SWITCHES)[number]) => (
    <SwitchRow
      key={key}
      title={t(language, title)}
      text={t(language, text)}
      checked={form[key]}
      // The default moves by picking another account, not by having none.
      disabled={key === "is_default" && (!form.allow_uploads || (isMain && account.is_default))}
      onChange={(on) => toggle(key, on)}
    />
  );

  return createPortal(
    <div className="modal-overlay">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(e) => void submit(e)}
        style={{
          width: "100%",
          maxWidth: 560,
          maxHeight: "calc(100dvh - 2.5rem)",
          display: "flex",
          flexDirection: "column",
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: "var(--radius-lg)",
          overflow: "hidden",
        }}
      >
        <h2 id={titleId} style={{ margin: 0, padding: "16px 20px", fontSize: 16, fontWeight: 700, color: "var(--color-text)", borderBottom: "1px solid var(--color-border)" }}>
          {t(language, isNew ? "accounts.add" : "accounts.edit")}
        </h2>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "grid", gap: 12, alignContent: "start" }}>
          <div style={{ ...row, marginBottom: 4 }}>
            <Field text={t(language, "accounts.name")}>
              {(id) => (
                <input id={id} autoFocus={isNew} maxLength={40} style={formInputStandard} value={form.name}
                  placeholder={t(language, "accounts.namePlaceholder")}
                  onChange={(e) => patch({ name: e.target.value })} />
              )}
            </Field>
            <div style={{ display: "grid", gap: 6, alignContent: "start" }}>
              <span style={label}>{t(language, "accounts.color")}</span>
              <div role="radiogroup" aria-label={t(language, "accounts.color")} style={{ display: "flex", gap: 8, minHeight: 42, alignItems: "center" }}>
                {(Object.keys(ACCOUNT_COLORS) as AccountColor[]).map((color) => (
                  <button
                    key={color}
                    type="button"
                    role="radio"
                    aria-checked={form.color === color}
                    aria-label={t(language, `accounts.color.${color}`)}
                    title={t(language, `accounts.color.${color}`)}
                    onClick={() => patch({ color })}
                    style={{
                      width: 26,
                      height: 26,
                      padding: 0,
                      borderRadius: "50%",
                      border: "3px solid var(--color-surface)",
                      outline: form.color === color ? `2px solid ${ACCOUNT_COLORS[color]}` : "none",
                      background: ACCOUNT_COLORS[color],
                      cursor: "pointer",
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          <EditorBlock
            icon={Server}
            title={t(language, "accounts.blockConnection")}
            summary={
              form.host.trim() && form.user.trim()
                ? `${form.user.trim()}@${form.host.trim()}:${form.port} · ${t(language, form.tls ? "accounts.encrypted" : "accounts.notEncrypted")}`
                : t(language, "accounts.connectionMissing")
            }
            warn={!isNew && (!form.host.trim() || !form.user.trim())}
            defaultOpen={isNew}
          >
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 96px", gap: 12 }}>
              <Field text={t(language, "settings.host")}>
                {(id) => <input id={id} style={formInputStandard} value={form.host} onChange={(e) => patch({ host: e.target.value })} />}
              </Field>
              <Field text={t(language, "settings.port")}>
                {(id) => (
                  <input id={id} type="number" min={1} max={65535} style={formInputStandard} value={form.port || ""}
                    onChange={(e) => patch({ port: Math.min(65535, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })} />
                )}
              </Field>
            </div>
            <div style={row}>
              <Field text={t(language, "settings.username")}>
                {(id) => <input id={id} autoComplete="off" style={formInputStandard} value={form.user} onChange={(e) => patch({ user: e.target.value })} />}
              </Field>
              <Field text={t(language, "settings.password")}>
                {(id) => <input id={id} type="password" autoComplete="new-password" style={formInputStandard} value={form.pass} onChange={(e) => patch({ pass: e.target.value })} />}
              </Field>
            </div>
            <Field text={t(language, "settings.rootPath")}>
              {(id) => <input id={id} placeholder="/" style={formInputStandard} value={form.root} onChange={(e) => patch({ root: e.target.value })} />}
            </Field>
            <FtpTlsFields
              language={language}
              value={{ ftp_tls: form.tls, ftp_tls_accept_invalid_certs: form.tls_accept_invalid_certs }}
              onChange={(v) => patch({ tls: v.ftp_tls, tls_accept_invalid_certs: v.ftp_tls_accept_invalid_certs })}
            />
          </EditorBlock>

          <EditorBlock
            icon={Folders}
            title={t(language, "accounts.blockFolders")}
            summary={foldersSummary(language, folders.filter((dir) => types[dir]).length)}
            defaultOpen={isNew}
          >
            <div style={{ display: "grid", gap: 8 }}>
              <span style={hint}>{t(language, "accounts.foldersHint")}</span>
              <div>
                <Button size="sm" variant="secondary" icon={FolderSearch} disabled={!ready || busy != null} onClick={() => void loadFolders()}>
                  {t(language, busy === "dirs" ? "accounts.connecting" : "accounts.loadFolders")}
                </Button>
              </div>
              {dirs?.length === 0 && <span style={hint}>{t(language, "accounts.noFolders")}</span>}
              {folders.map((dir) => (
                <label key={dir} style={{ ...row, gridTemplateColumns: "minmax(0, 1fr) minmax(130px, 225px)", alignItems: "center" }}>
                  <span style={{ fontSize: 13, color: "var(--color-text)", overflowWrap: "anywhere" }}>{dir}</span>
                  <select style={formSelectStandard} value={types[dir] ?? ""} onChange={(e) => setType(dir, e.target.value)}>
                    <option value="">{t(language, "settings.ignore")}</option>
                    {FOLDER_TYPES.map(([value, key]) => (
                      <option key={value} value={value}>{t(language, key)}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </EditorBlock>

          {!draft && (
            <EditorBlock icon={Upload} title={t(language, "accounts.blockUploads")} summary={uploadsSummary(language, form)}>
              {UPLOAD_SWITCHES.map(switchRow)}
              {isMain && <span style={hint}>{t(language, "accounts.mainElsewhere")}</span>}
              {!isMain && form.notify_telegram && (
                <SwitchRow
                  title={t(language, "accounts.ownChannel")}
                  text={t(language, "accounts.ownChannelHint")}
                  checked={ownChannel}
                  onChange={(on) => {
                    setOwnChannel(on);
                    if (!on) patch({ telegram_bot_token: "", telegram_chat_id: "" });
                  }}
                />
              )}
              {!isMain && form.notify_telegram && ownChannel && (
                <TelegramSetupWizard
                  language={language}
                  token={form.telegram_bot_token}
                  chatId={form.telegram_chat_id}
                  accountId={form.id || undefined}
                  onTokenChange={(value) => patch({ telegram_bot_token: value })}
                  onChatIdChange={(value) => patch({ telegram_chat_id: value })}
                />
              )}
            </EditorBlock>
          )}

          <EditorBlock
            icon={Inbox}
            title={t(language, "accounts.blockRequests")}
            summary={form.peticiones_url.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "") || t(language, "accounts.requestsNone")}
          >
            <BoxteamUrlField language={language} value={form.peticiones_url} onChange={(peticiones_url) => patch({ peticiones_url })} />
            {!draft && REQUEST_SWITCHES.map(switchRow)}
          </EditorBlock>

          {form.id !== 0 && (
            <EditorBlock icon={ShieldCheck} title={t(language, "accounts.blockPermissions")} summary={t(language, "accounts.permissionsSummary")}>
              <FtpPermissionsPanel language={language} accountId={form.id} />
            </EditorBlock>
          )}
        </div>

        {error && (
          <div role="alert" style={{ padding: "10px 20px", fontSize: 13, color: "var(--color-danger)", overflowWrap: "anywhere" }}>
            {error}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "14px 20px", borderTop: "1px solid var(--color-border)" }}>
          <Button variant="ghost" onClick={onClose} disabled={busy === "save"}>{t(language, "common.cancel")}</Button>
          <Button type="submit" variant="primary" icon={Save} disabled={!ready || busy != null}>
            {t(language, busy === "save" ? "common.saving" : "common.save")}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
