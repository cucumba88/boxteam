import { call } from "../../lib/transport";
import { connectionArgs, resolveProtocol, type FtpServer } from "../../features/accounts/protocol";
import type { WizardConfig } from "./types";

/** The first server's part of the setup wizards' config. */
export type FtpFields = Pick<
  WizardConfig,
  | "ftp_host"
  | "ftp_port"
  | "ftp_user"
  | "ftp_pass"
  | "ftp_root"
  | "ftp_tls"
  | "ftp_tls_accept_invalid_certs"
  | "ftp_sftp"
  | "ftp_sftp_host_key"
>;

export function toServer(f: FtpFields): FtpServer {
  return {
    host: f.ftp_host,
    port: f.ftp_port,
    user: f.ftp_user,
    pass: f.ftp_pass,
    root: f.ftp_root,
    tls: f.ftp_tls,
    tls_accept_invalid_certs: f.ftp_tls_accept_invalid_certs,
    sftp: f.ftp_sftp,
    sftp_host_key: f.ftp_sftp_host_key,
  };
}

export function toFtpFields(s: FtpServer): FtpFields {
  return {
    ftp_host: s.host.trim(),
    ftp_port: s.port,
    ftp_user: s.user,
    ftp_pass: s.pass,
    ftp_root: s.root,
    ftp_tls: s.tls,
    ftp_tls_accept_invalid_certs: s.tls_accept_invalid_certs,
    ftp_sftp: s.sftp,
    ftp_sftp_host_key: s.sftp_host_key,
  };
}

/** Starts on automatic until a server has been set. */
export function serverForm(f: FtpFields): FtpServer {
  return { ...toServer(f), auto_protocol: !f.ftp_host };
}

/** Connects and returns the server with its connection type settled. */
export async function testServer(server: FtpServer): Promise<FtpServer> {
  const settled = await resolveProtocol(server);
  await call("test_ftp_connection", connectionArgs(settled));
  return settled;
}
