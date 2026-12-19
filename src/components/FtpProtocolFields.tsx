import { useId } from "react";
import Toggle from "./Toggle";
import { formSelectStandard } from "../lib/formStyles";
import { chooseProtocol, protocolChoice, type Protocol, type ProtocolChoice } from "../features/accounts/protocol";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";

type TextKey = Parameters<typeof t>[1];
type Value = Protocol & { port: number };

interface FtpProtocolFieldsProps {
  language: AppLanguage;
  value: Value;
  onChange: (next: Value) => void;
}

const CHOICES: [ProtocolChoice, TextKey, TextKey][] = [
  ["auto", "ftp.protocol.auto", "ftp.protocol.autoHint"],
  ["ftps", "ftp.protocol.ftps", "ftp.protocol.ftpsHint"],
  ["sftp", "ftp.protocol.sftp", "ftp.protocol.sftpHint"],
  ["ftp", "ftp.protocol.ftp", "ftp.protocol.ftpHint"],
];

const titleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--color-text)",
};

const hintStyle: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

/**
 * How to connect, shared by the desktop wizard, the web setup wizard and
 * Settings. New servers start on automatic; once connected it shows what was
 * found.
 */
export default function FtpProtocolFields({ language, value, onChange }: FtpProtocolFieldsProps) {
  const id = useId();
  const choice = protocolChoice(value);
  const hint = CHOICES.find(([c]) => c === choice)?.[2] ?? "ftp.protocol.autoHint";
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gap: 6 }}>
        <label htmlFor={id} style={titleStyle}>{t(language, "ftp.protocol")}</label>
        <select
          id={id}
          style={formSelectStandard}
          value={choice}
          aria-describedby={`${id}-hint`}
          onChange={(e) => onChange({ ...value, ...chooseProtocol(e.target.value as ProtocolChoice, value.port) })}
        >
          {CHOICES.map(([c, title]) => (
            <option key={c} value={c}>{t(language, title)}</option>
          ))}
        </select>
        <span id={`${id}-hint`} style={hintStyle}>{t(language, hint)}</span>
      </div>
      {choice === "ftps" && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div style={{ display: "grid", gap: 2 }}>
            <span style={titleStyle}>{t(language, "ftp.tlsInsecure")}</span>
            <span style={hintStyle}>{t(language, "ftp.tlsInsecureHint")}</span>
          </div>
          <Toggle label={t(language, "ftp.tlsInsecure")}
            checked={value.tls_accept_invalid_certs}
            onChange={(checked) => onChange({ ...value, tls_accept_invalid_certs: checked })}
          />
        </div>
      )}
    </div>
  );
}
