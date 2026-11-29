import { describe, expect, it } from "vitest";
import type { MediaItem } from "../../hooks/useIndexing";
import { joinServers, partitionByPresence, serversHolding } from "./presence";

const item = (id: number) => ({ id, ftp_path: `/m/${id}.mkv`, filename: `${id}.mkv` }) as MediaItem;

describe("serversHolding", () => {
  it("lists Plex before Emby and ignores unknown badges", () => {
    expect(serversHolding(undefined)).toEqual([]);
    expect(serversHolding({ embyInLibrary: true, plexInLibrary: true })).toEqual(["Plex", "Emby"]);
    expect(serversHolding({ embyInLibrary: true, plexInLibrary: false })).toEqual(["Emby"]);
    // The combined flag alone doesn't say which server: not enough to warn.
    expect(serversHolding({ inEmby: true })).toEqual([]);
  });
});

describe("partitionByPresence", () => {
  it("splits a season into episodes already on a server and missing ones", () => {
    const result = partitionByPresence([item(1), item(2), item(3)], {
      1: { plexInLibrary: true, embyInLibrary: false },
      2: { plexInLibrary: false, embyInLibrary: false },
      3: { plexInLibrary: false, embyInLibrary: true },
    });
    expect(result.present.map((i) => i.id)).toEqual([1, 3]);
    expect(result.missing.map((i) => i.id)).toEqual([2]);
    expect(result.servers).toEqual(["Plex", "Emby"]);
  });
});

describe("joinServers", () => {
  it("reads naturally in both languages", () => {
    expect(joinServers(["Plex"], "es")).toBe("Plex");
    expect(joinServers(["Plex", "Emby"], "es")).toBe("Plex y Emby");
    expect(joinServers(["Plex", "Emby"], "en")).toBe("Plex and Emby");
  });
});
