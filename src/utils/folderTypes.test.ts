import { describe, expect, it } from "vitest";
import { inferFolderType } from "./folderTypes";

describe("inferFolderType", () => {
  it("recognises folders of classic films", () => {
    for (const dir of [
      "Cine Clásico",
      "cine clasico",
      "Cine Cl\uFFFDsico",
      "Peliculas_clasicas 1080p",
      "Clásicos",
      "Classic Movies",
    ]) {
      expect(inferFolderType(dir), dir).toBe("classic");
    }
  });

  it("leaves other classics and the existing folders as they were", () => {
    expect(inferFolderType("Series clásicas")).toBe("tv");
    expect(inferFolderType("Peliculas y Series clasicas")).toBe("mixed");
    expect(inferFolderType("Documentales clasicos")).not.toBe("classic");
    expect(inferFolderType("Musica clasica")).toBe("");
    expect(inferFolderType("Peliculas y Series mas antiguas")).toBe("mixed");
    expect(inferFolderType("Peliculas BDRemux 1080p")).toBe("movie");
  });
});
