import { describe, expect, it } from "vitest";
import {
  parseQualityFromFilename,
  releaseName,
  releaseTagBlock,
  resolveQueuedQuality,
  tmdbIdTag,
  withTmdbIdTag,
  type ReleaseTags,
} from "./quality";

const detected = {
  resolution: "720p",
  codec: "AVC",
  encoder: null,
  bitDepth: null,
  hdr: null,
  audioCodec: "AAC",
};

describe("resolveQueuedQuality", () => {
  it("uses the resolution picked in the form over the detected one", () => {
    const q = resolveQueuedQuality(
      {
        resolution: "1080p",
        codec: "AVC",
        encoder: "",
        bitDepth: "",
        hdr: "",
        audioCodec: "AAC",
      },
      detected,
    );
    expect(q.resolution).toBe("1080p");
    expect(q.codec).toBe("AVC");
    expect(q.hdr).toBeNull();
  });

  it("treats an emptied dropdown as no value", () => {
    const q = resolveQueuedQuality(
      { resolution: "", codec: "", encoder: "", bitDepth: "", hdr: "", audioCodec: "" },
      detected,
    );
    expect(q).toEqual({
      resolution: null,
      codec: null,
      encoder: null,
      bitDepth: null,
      hdr: null,
      audioCodec: null,
    });
  });

  it("queues the encoder and bit depth picked in the form", () => {
    const q = resolveQueuedQuality(
      { resolution: "1080p", codec: "HEVC", encoder: "x265", bitDepth: "10", hdr: "", audioCodec: "EAC3" },
      detected,
    );
    expect(q.encoder).toBe("x265");
    expect(q.bitDepth).toBe(10);
  });

  it("falls back to detection when the form never reported a choice", () => {
    expect(resolveQueuedQuality(undefined, detected)).toEqual(detected);
  });
});

describe("tmdbIdTag", () => {
  it("writes the Plex-style tag for a real id", () => {
    expect(tmdbIdTag(1234567)).toBe("{tmdb-1234567}");
  });

  it("writes nothing without a usable id, so the current matching applies", () => {
    expect(tmdbIdTag(undefined)).toBe("");
    expect(tmdbIdTag(null)).toBe("");
    expect(tmdbIdTag(0)).toBe("");
    expect(tmdbIdTag(-3)).toBe("");
    expect(tmdbIdTag(1.5)).toBe("");
  });

  it("appends the tag to a name with a space", () => {
    expect(withTmdbIdTag("Atrapadas en Bolivia (2025) S01 WEB-DL 1080p", 321)).toBe(
      "Atrapadas en Bolivia (2025) S01 WEB-DL 1080p {tmdb-321}",
    );
    expect(withTmdbIdTag("Serie S01", undefined)).toBe("Serie S01");
  });
});

const tags = (over: Partial<ReleaseTags> = {}): ReleaseTags => ({
  source: "BDRip",
  resolution: "1080p",
  codec: "HEVC",
  encoder: "x265",
  bitDepth: "10",
  hdr: "",
  languages: ["SPA", "ENG"],
  audioTracks: [
    { codec: "EAC3", channels: "5.1" },
    { codec: "AC3", channels: "5.1" },
  ],
  subs: true,
  ...over,
});

describe("standard upload name", () => {
  it("puts encoder and bit depth right after the codec", () => {
    expect(releaseTagBlock(tags())).toBe(
      "BDRIP.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1.AC3 5.1.SUBS",
    );
  });

  it("leaves out 8-bit and an unknown encoder", () => {
    expect(releaseTagBlock(tags({ codec: "AVC", encoder: "", bitDepth: "8" }))).toBe(
      "BDRIP.1080P.AVC.SPA.ENG.EAC3 5.1.AC3 5.1.SUBS",
    );
  });

  it("names a movie with year, tags, Dolby Vision and the TMDB id", () => {
    expect(
      releaseName({
        title: "Late Fame",
        year: "2026",
        tags: tags({ hdr: "DV+HDR10" }),
        tmdbId: 42,
      }),
    ).toBe(
      "Late Fame (2026.BDRIP.1080P.HEVC.X265.10BIT.HDR10.SPA.ENG.EAC3 5.1.AC3 5.1.SUBS)[Dolby Vision] {tmdb-42}",
    );
  });

  it("names an episode like a movie, with the episode tag before the block", () => {
    expect(
      releaseName({
        title: "Tulsa King",
        year: "2022",
        episodeTag: "S04E01",
        tags: tags({ source: "WEB-DL", subs: false }),
      }),
    ).toBe(
      "Tulsa King (2022) S04E01 (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1.AC3 5.1)",
    );
  });

  it("ends an episode with the show's TMDB id tag", () => {
    expect(
      releaseName({
        title: "Tulsa King",
        year: "2022",
        episodeTag: "S04E01",
        tags: tags({ source: "WEB-DL", subs: false, hdr: "DV" }),
        tmdbId: 153312,
      }),
    ).toBe(
      "Tulsa King (2022) S04E01 (WEB-DL.1080P.HEVC.X265.10BIT.SPA.ENG.EAC3 5.1.AC3 5.1)[Dolby Vision] {tmdb-153312}",
    );
  });

  it("drops characters that are not valid in file names", () => {
    expect(
      releaseName({ title: "Dune: Parte dos", year: "2024", tags: tags({ hdr: "HDR10+" }) }),
    ).toBe("Dune Parte dos (2024.BDRIP.1080P.HEVC.X265.10BIT.HDR10+.SPA.ENG.EAC3 5.1.AC3 5.1.SUBS)");
  });

  it("reads encoder and bit depth back from a name", () => {
    const q = parseQualityFromFilename("Late.Fame.2026.1080p.BluRay.x265.10bit-GRP.mkv");
    expect(q.encoder).toBe("x265");
    expect(q.bitDepth).toBe("10");
    expect(parseQualityFromFilename("Show S01E01 HEVC 10 bits.mkv").bitDepth).toBe("10");
    expect(parseQualityFromFilename("Dune (2021.WEB-DL.2160P.HEVC).mkv").encoder).toBe("");
  });
});
