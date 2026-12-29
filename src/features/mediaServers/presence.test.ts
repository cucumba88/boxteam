import { describe, expect, it } from "vitest";
import type { MediaItem } from "../../hooks/useIndexing";
import { askForBadges, joinServers, partitionByPresence, serversHolding, toBadgeQuery, type BadgeQuery } from "./presence";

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

describe("askForBadges", () => {
  const queries = (n: number) => Array.from({ length: n }, (_, i) => toBadgeQuery(item(i + 1)));
  const answer = (batch: BadgeQuery[]) => batch.map((q) => ({ id: q.id, downloaded: false, in_emby: false }));
  const run = async (n: number, fails: (batch: BadgeQuery[]) => boolean = () => false, wanted = () => true) => {
    const sizes: number[] = [];
    const ids: number[] = [];
    await askForBadges(
      queries(n),
      async (batch) => {
        sizes.push(batch.length);
        if (fails(batch)) throw new Error("502");
        return answer(batch);
      },
      (results) => ids.push(...results.map((r) => r.id)),
      wanted,
    );
    return { sizes, ids: ids.sort((a, b) => a - b) };
  };

  it("asks for every title once, in a few requests", async () => {
    expect((await run(35)).sizes).toEqual([6, 6, 6, 6, 6, 5]);
    const many = await run(200);
    expect(many.sizes).toHaveLength(17);
    expect(many.ids).toEqual(queries(200).map((q) => q.id));
    expect((await run(2)).sizes).toEqual([1, 1]);
    expect((await run(0)).sizes).toEqual([]);
  });

  it("a request that fails doesn't take the others with it", async () => {
    expect((await run(12, (b) => b[0].id === 1)).ids).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("leaves out an answer that isn't a list", async () => {
    const seen: unknown[] = [];
    await askForBadges(queries(3), async () => ({}) as never, (r) => seen.push(r), () => true);
    expect(seen).toEqual([]);
  });

  it("stops once nobody wants the answer", async () => {
    expect((await run(35, undefined, () => false)).sizes).toEqual([]);
  });
});
