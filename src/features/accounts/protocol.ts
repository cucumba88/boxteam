import { call } from "../../lib/transport";

/** How to talk to a server. Mirrors the fields of `accounts::FtpAccount`. */
export interface Protocol {
  tls: boolean;
  tls_accept_invalid_certs: boolean;
  sftp: boolean;
  /** Fingerprint the SFTP server must show, "" = not connected to it yet. */
  sftp_host_key: string;
  /** Only in forms: find the best one when connecting. Never saved. */
  auto_protocol?: boolean;
}

export interface FtpServer extends Protocol {
  host: string;
  port: number;
  user: string;
  pass: string;
  root: string;
}

export type ProtocolChoice = "auto" | "ftps" | "sftp" | "ftp";

const FTP_PORT = 21;
const SFTP_PORT = 22;

export function protocolChoice(p: Protocol): ProtocolChoice {
  if (p.auto_protocol) return "auto";
  if (p.sftp) return "sftp";
  return p.tls ? "ftps" : "ftp";
}

/** What picking `choice` changes. The usual port follows the protocol; one the
 *  user set on purpose stays. */
export function chooseProtocol(choice: ProtocolChoice, port: number): Protocol & { port: number } {
  const usual =
    choice === "sftp" && port === FTP_PORT ? SFTP_PORT
    : (choice === "ftps" || choice === "ftp") && port === SFTP_PORT ? FTP_PORT
    : port;
  return {
    tls: choice === "ftps",
    tls_accept_invalid_certs: false,
    sftp: choice === "sftp",
    sftp_host_key: "",
    auto_protocol: choice === "auto",
    port: usual,
  };
}

/** Another host or port is another server: what was found for the old one no
 *  longer applies. */
export function moveServer(to: { host: string } | { port: number }) {
  return { ...to, tls: false, tls_accept_invalid_certs: false, sftp: false, sftp_host_key: "", auto_protocol: true };
}

/** The arguments of the connection commands. */
export function connectionArgs(s: FtpServer) {
  return {
    host: s.host.trim(),
    port: s.port,
    user: s.user,
    pass: s.pass,
    root: s.root.trim() || "/",
    tls: s.tls,
    tlsAcceptInvalidCerts: s.tls_accept_invalid_certs,
    sftp: s.sftp,
    sftpHostKey: s.sftp_host_key,
  };
}

/** Settles "automatic", and the identity of an SFTP server seen for the first
 *  time, by connecting. Anything already settled comes back as it is. */
export async function resolveProtocol<T extends FtpServer>(server: T): Promise<T> {
  const { auto_protocol, ...rest } = server;
  const settled = rest as T;
  if (!auto_protocol && !(server.sftp && !server.sftp_host_key)) return settled;
  const found = await call<Protocol & { root: string }>("detect_ftp_connection", connectionArgs(settled));
  return { ...settled, ...found };
}
