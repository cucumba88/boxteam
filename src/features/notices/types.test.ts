import { describe, expect, it } from "vitest";
import { arrivedSince, noticeAge, noticeTarget, noticeText, noticeTitle, type Notice, type NoticeData } from "./types";

function notice(kind: string, data: NoticeData = {}, extra: Partial<Notice> = {}): Notice {
  return { id: 1, kind, title: "The Bear", data, created_at: 0, read: false, ...extra };
}

describe("noticeText", () => {
  const what = (kind: string, data?: NoticeData) => noticeText(notice(kind, data), "es").what;

  it("says what a followed title got", () => {
    const tv = { media_type: "tv" as const, season: 4 };
    expect(what("followed", { ...tv, episodes: [3] })).toBe("Episodio nuevo · T4 E3");
    expect(what("followed", { ...tv, episodes: [3, 4] })).toBe("2 episodios nuevos · Temporada 4");
    expect(what("followed", { ...tv, episodes: [] })).toBe("Contenido nuevo · Temporada 4");
    expect(what("followed", { ...tv, episodes: [3], version: true, resolutions: ["2160P"] })).toBe("Versión nueva en 2160p · T4 E3");
    expect(what("followed", { media_type: "movie", season: null })).toBe("Ya está disponible");
  });

  it("counts downloads of one title", () => {
    expect(what("download_done", { count: 1 })).toBe("Descarga terminada");
    expect(what("download_done", { count: 8 })).toBe("8 descargas terminadas");
    expect(noticeText(notice("download_failed", { error: "Sin espacio" }), "es").detail).toBe("Sin espacio");
  });

  it("shows something for kinds from a newer version", () => {
    expect(what("otro")).toBe("Aviso");
    expect(noticeTarget(notice("otro"))).toBeNull();
  });
});

describe("notices", () => {
  it("go where they belong", () => {
    const request = notice("request_note", { account_id: 2, request_id: 7, season: 1 });
    expect(noticeTarget(request)).toEqual({ to: "request", key: "2:7" });
    expect(noticeTitle(request, "es")).toBe("The Bear · T1");
    expect(noticeTarget(notice("followed", { tmdb_id: 5, media_type: "tv" }))).toEqual({ to: "title", tmdbId: 5, mediaType: "tv" });
    expect(noticeTarget(notice("download_failed", { account_id: 1, ftp_path: "/a" }))).toEqual({ to: "downloads" });
  });

  it("of the Plex list go to what they ask or did", () => {
    const asked = notice("plex_asked", { account_id: 1, request_id: 4, season: 2 });
    expect(noticeTarget(asked)).toEqual({ to: "request", key: "1:4" });
    expect(noticeTitle(asked, "es")).toBe("The Bear · T2");
    expect(noticeTarget(notice("plex_followed", { tmdb_id: 5, media_type: "tv" }))).toEqual({ to: "title", tmdbId: 5, mediaType: "tv" });
    expect(noticeTarget(notice("plex_new", { tmdb_id: 5, media_type: "tv" }))).toEqual({ to: "plex" });
    expect(noticeTarget(notice("plex_ended"))).toEqual({ to: "plex_settings" });
  });

  it("of who asks through an admin's account", () => {
    const waiting = notice("household_waiting", { account_id: 1, season: 2, who: "marta@example.com" });
    expect(noticeText(waiting, "es").what).toBe("marta quiere pedir un título");
    expect(noticeTarget(waiting)).toEqual({ to: "approvals" });
    expect(noticeTitle(waiting, "es")).toBe("The Bear · T2");
    expect(noticeTarget(notice("household_approved", { account_id: 1, request_id: 4 }))).toEqual({ to: "request", key: "1:4" });
    const no = notice("household_rejected", { account_id: 1, request_id: -3, text: "Ya la vimos" });
    expect(noticeTarget(no)).toEqual({ to: "request", key: "1:-3" });
    expect(noticeText(no, "es").detail).toBe("Ya la vimos");
  });

  it("only count as just arrived when unread and newer", () => {
    const list = [notice("a", {}, { id: 9 }), notice("a", {}, { id: 8, read: true }), notice("a", {}, { id: 7 }), notice("a", {}, { id: 3 })];
    expect(arrivedSince(list, 3).map((n) => n.id)).toEqual([7, 9]);
  });

  it("say how old they are", () => {
    const at = (s: number) => noticeAge(1_000_000 - s, 1_000_000, "es");
    expect([at(5), at(300), at(7200), at(90_000), at(3 * 86_400)]).toEqual(["ahora", "hace 5 min", "hace 2 h", "ayer", "hace 3 días"]);
  });
});
