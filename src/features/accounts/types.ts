/** Mirrors `accounts::FtpAccountSummary`: what every signed-in user may see. */
export interface FtpAccountSummary {
  id: number;
  name: string;
  color: AccountColor;
  allow_uploads: boolean;
  is_default: boolean;
}

/** Mirrors `accounts::FtpAccount`. On the web `pass` comes masked. */
export interface FtpAccount extends FtpAccountSummary {
  host: string;
  port: number;
  user: string;
  pass: string;
  root: string;
  tls: boolean;
  tls_accept_invalid_certs: boolean;
  sftp: boolean;
  sftp_host_key: string;
  /** Only in forms, see `protocol.ts`. */
  auto_protocol?: boolean;
  folder_types: string;
  count_peticiones: boolean;
  notify_telegram: boolean;
  /** Its own request server, "" = none. The main account's, like its channel,
   *  is edited in its Settings section and ignored here. */
  peticiones_url: string;
  /** Own announcement channel, "" = the main one. Masked on the web. */
  telegram_bot_token: string;
  telegram_chat_id: string;
  last_indexed_at: string | null;
  last_error: string | null;
}

/** The first account: its connection is the one in the app config. */
export const MAIN_ACCOUNT = 1;

/** Palette keys stored in the database, drawn with the theme's colours. */
export const ACCOUNT_COLORS = {
  violet: "var(--color-primary)",
  teal: "var(--color-teal)",
  orange: "var(--color-account-orange)",
  blue: "var(--color-info)",
  green: "var(--color-account-green)",
  red: "var(--color-danger)",
} as const;

export type AccountColor = keyof typeof ACCOUNT_COLORS;

export function accountColor(color: string): string {
  return ACCOUNT_COLORS[color as AccountColor] ?? ACCOUNT_COLORS.violet;
}
