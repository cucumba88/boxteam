/** Config collected by the desktop first-run wizard (mirrors `save_config`). */
export interface WizardConfig {
  ftp_host: string;
  ftp_port: number;
  ftp_user: string;
  ftp_pass: string;
  ftp_root: string;
  ftp_tls: boolean;
  ftp_tls_accept_invalid_certs: boolean;
  ftp_sftp: boolean;
  ftp_sftp_host_key: string;
  tmdb_api_key: string;
  default_language: "es" | "en";
  download_folder: string;
  folder_types: string;
  max_concurrent_downloads: number;
  emby_url: string;
  emby_api_key: string;
  plex_url: string;
  plex_token: string;
  auto_check_updates: boolean;
  updater_endpoint: string;
  updater_pubkey: string;
  /** Request server ("" = the optional Peticiones step was skipped). */
  peticiones_url: string;
}
