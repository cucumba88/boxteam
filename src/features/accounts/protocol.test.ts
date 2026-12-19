import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseProtocol, moveServer, protocolChoice, resolveProtocol, type FtpServer } from "./protocol";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../lib/transport", () => ({ call }));

const server: FtpServer = {
  host: " ftp.example.com ", port: 21, user: "ana", pass: "x", root: "",
  tls: false, tls_accept_invalid_certs: false, sftp: false, sftp_host_key: "",
};

describe("protocol", () => {
  beforeEach(() => call.mockReset());

  it("reads the choice back", () => {
    for (const choice of ["auto", "ftps", "sftp", "ftp"] as const) {
      expect(protocolChoice(chooseProtocol(choice, 21))).toBe(choice);
    }
  });

  it("moves between the usual ports only", () => {
    expect(chooseProtocol("sftp", 21).port).toBe(22);
    expect(chooseProtocol("ftps", 22).port).toBe(21);
    expect(chooseProtocol("sftp", 10015).port).toBe(10015);
    expect(chooseProtocol("auto", 22).port).toBe(22);
  });

  it("leaves an account that already connects alone", async () => {
    await expect(resolveProtocol(server)).resolves.toEqual(server);
    const sftp = { ...server, sftp: true, sftp_host_key: "SHA256:a" };
    await expect(resolveProtocol(sftp)).resolves.toEqual(sftp);
    expect(call).not.toHaveBeenCalled();
  });

  it("finds it out when automatic, and doesn't save that it was", async () => {
    call.mockResolvedValue({ tls: false, tls_accept_invalid_certs: false, sftp: true, sftp_host_key: "SHA256:a", root: "/home/ana" });
    const found = await resolveProtocol({ ...server, ...moveServer({ port: 22 }) });
    expect(call).toHaveBeenCalledWith("detect_ftp_connection", expect.objectContaining({ host: "ftp.example.com", port: 22, root: "/" }));
    expect(found).toMatchObject({ sftp: true, sftp_host_key: "SHA256:a", root: "/home/ana" });
    expect("auto_protocol" in found).toBe(false);
  });

  it("asks an SFTP server for its identity the first time", async () => {
    call.mockResolvedValue({ sftp: true, sftp_host_key: "SHA256:b", root: "/" });
    await resolveProtocol({ ...server, ...chooseProtocol("sftp", 21) });
    expect(call).toHaveBeenCalledWith("detect_ftp_connection", expect.objectContaining({ sftp: true, sftpHostKey: "" }));
  });
});
