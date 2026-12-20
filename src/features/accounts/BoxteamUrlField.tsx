import { useId } from "react";
import { formInputStandard } from "../../lib/formStyles";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";

/** Throws a clear message when there is no request server at `url`. An
 *  address already in use isn't asked again: its server may be down. */
export async function checkBoxteamUrl(url: string, previous = ""): Promise<void> {
  const address = url.trim();
  if (address && address !== previous.trim()) await call("test_peticiones_server", { url: address });
}

/** "Peticiones" of an FTP account: the address of its request server. */
export default function BoxteamUrlField({
  language,
  value,
  onChange,
}: {
  language: AppLanguage;
  value: string;
  onChange: (url: string) => void;
}) {
  const id = useId();
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <label htmlFor={id} style={{ fontSize: 13, fontWeight: 700, color: "var(--color-text)" }}>
        {t(language, "accounts.boxteamUrl")}{" "}
        <span style={{ fontWeight: 600, color: "var(--color-text-muted)" }}>({t(language, "accounts.optional")})</span>
      </label>
      <input
        id={id}
        inputMode="url"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="https://peticiones.example.com"
        style={formInputStandard}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span style={{ fontSize: 12, lineHeight: 1.5, color: "var(--color-text-muted)" }}>{t(language, "accounts.boxteamUrlHint")}</span>
    </div>
  );
}
