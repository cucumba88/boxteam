import { describe, expect, it } from "vitest";
import type { MediaItem } from "../hooks/useIndexing";
import { compareVersionQuality, sortVersionsByQuality } from "./versionQuality";

let nextId = 1;
function version(fields: Partial<MediaItem>): MediaItem {
  const id = nextId++;
  return {
    id,
    ftp_path: `/Peliculas/v${id}.mkv`,
    filename: `v${id}.mkv`,
    media_type: "movie",
    ...fields,
  };
}

describe("compareVersionQuality", () => {
  it("puts 4K Dolby Vision above newer 1080p versions", () => {
    const uhd = version({
      resolution: "2160P",
      hdr: "DV+HDR10+",
      release_type: "WEB-DL",
      bit_depth: 10,
      indexed_at: "2026-11-01T10:00:00Z",
    });
    const micro = version({
      resolution: "1080P",
      release_type: "WEB-DL Micro",
      indexed_at: "2026-11-02T10:00:00Z",
    });
    const hevc = version({
      resolution: "1080P",
      release_type: "WEB-DL",
      bit_depth: 10,
      indexed_at: "2026-12-03T10:00:00Z",
    });
    expect(sortVersionsByQuality([micro, hevc, uhd]).map((v) => v.id)).toEqual([
      uhd.id,
      hevc.id,
      micro.id,
    ]);
  });

  it("ranks resolution before HDR", () => {
    const sdr4k = version({ resolution: "2160p" });
    const dv1080 = version({ resolution: "1080p", hdr: "DV+HDR10" });
    expect(compareVersionQuality(sdr4k, dv1080)).toBeLessThan(0);
  });

  it("ranks Dolby Vision above HDR10+ above HDR10 above SDR", () => {
    const res = { resolution: "2160P" };
    const order = [
      version({ ...res, hdr: "DV+HDR10+" }),
      version({ ...res, hdr: "DV+HDR10" }),
      version({ ...res, hdr: "DV" }),
      version({ ...res, hdr: "HDR10+" }),
      version({ ...res, hdr: "HDR10" }),
      version({ ...res, hdr: "HLG" }),
      version({ ...res }),
    ];
    expect(sortVersionsByQuality([...order].reverse())).toEqual(order);
  });

  it("understands the old HDR10+DV spelling as Dolby Vision", () => {
    const old = version({ resolution: "2160P", hdr: "HDR10+DV" });
    const hdr10plus = version({ resolution: "2160P", hdr: "HDR10+" });
    expect(compareVersionQuality(old, hdr10plus)).toBeLessThan(0);
  });

  it("breaks ties by source, then bit depth, then size", () => {
    const res = { resolution: "1080P" };
    const remux = version({ ...res, release_type: "BDREMUX" });
    const webdl10 = version({ ...res, release_type: "WEB-DL", bit_depth: 10 });
    const webdlBig = version({ ...res, release_type: "WEB-DL", size_bytes: 9e9 });
    const webdlSmall = version({ ...res, release_type: "WEB-DL", size_bytes: 4e9 });
    const micro = version({ ...res, release_type: "WEB-DL Micro" });
    const order = [remux, webdl10, webdlBig, webdlSmall, micro];
    expect(sortVersionsByQuality([...order].reverse())).toEqual(order);
  });

  it("returns 0 for equal versions so callers keep their own tie-break", () => {
    expect(
      compareVersionQuality(
        version({ resolution: "1080P", release_type: "WEB-DL" }),
        version({ resolution: "1080P", release_type: "WEB-DL" }),
      ),
    ).toBe(0);
  });
});
