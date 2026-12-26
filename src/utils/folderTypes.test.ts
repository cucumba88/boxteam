import { describe, expect, it } from "vitest";
import names from "./folderNames.fixture.json";
import { classicFolderType, inferFolderType } from "./folderTypes";

describe("classicFolderType", () => {
  for (const [kind, dirs] of Object.entries(names)) {
    it(`gives "${kind}"`, () => {
      for (const dir of dirs) expect(classicFolderType(dir), dir).toBe(kind);
    });
  }
});

describe("inferFolderType", () => {
  it("puts classics before the other types", () => {
    expect(inferFolderType("Peliclas Clasicas")).toBe("classic");
    expect(inferFolderType("Series Clasicas")).toBe("classic_tv");
  });

  it("allows a typo in the other types too", () => {
    expect(inferFolderType("Peliclas BDrip 1080p")).toBe("movie");
    expect(inferFolderType("Seires HD 1080p")).toBe("tv");
    expect(inferFolderType("Documetales 4K")).toBe("documentary");
  });

  it("leaves the existing folders as they were", () => {
    expect(inferFolderType("Peliculas y Series mas antiguas")).toBe("mixed");
    expect(inferFolderType("Peliculas BDRemux 1080p")).toBe("movie");
    expect(inferFolderType("Series 4K 2160p")).toBe("tv");
    expect(inferFolderType("Documentales 4K 2160p - HD 1080p")).toBe("documentary");
    expect(inferFolderType("P-Peticiones")).toBe("mixed");
    expect(inferFolderType("Musica clasica")).toBe("");
    expect(inferFolderType("Backup")).toBe("");
  });
});
