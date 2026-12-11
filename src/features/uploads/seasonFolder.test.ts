import { describe, expect, it } from "vitest";
import { buildSeasonFolderName, planSeasonFolder } from "./seasonFolder";

const CAT = "/Series HD 1080p/Temporadas en emisión";
const STD = "Percy Jackson y los dioses del Olimpo (2023) S03 WEB-DL 1080p {tmdb-103540}";
const OLD = "Percy Jackson y los dioses del Olimpo (2023) S03 WEB DL 1080p";

describe("buildSeasonFolderName", () => {
  it("ends with the show's TMDB id tag", () => {
    expect(
      buildSeasonFolderName("Percy Jackson y los dioses del Olimpo", "2023", 3, "WEB-DL", "1080p", 103540),
    ).toBe(STD);
  });

  it("has no tag without a TMDB match", () => {
    expect(buildSeasonFolderName("Show", "2020", 1, "WEB-DL", "1080p", null)).toBe(
      "Show (2020) S01 WEB-DL 1080p",
    );
  });
});

describe("planSeasonFolder", () => {
  it("uses the standard folder when the season has none yet", () => {
    expect(planSeasonFolder({ tvBase: CAT, standardName: STD, existing: null, renameExisting: true })).toEqual({
      dest: `${CAT}/${STD}`,
      rename: null,
    });
  });

  it("renames an old folder to the standard name and uploads into it", () => {
    expect(
      planSeasonFolder({
        tvBase: CAT,
        standardName: STD,
        existing: { parent: `${CAT}/`, name: OLD },
        renameExisting: true,
      }),
    ).toEqual({ dest: `${CAT}/${STD}`, rename: { parent: CAT, from: OLD, to: STD } });
  });

  it("keeps the old folder as it is when renaming is off", () => {
    expect(
      planSeasonFolder({ tvBase: CAT, standardName: STD, existing: { parent: CAT, name: OLD }, renameExisting: false }),
    ).toEqual({ dest: `${CAT}/${OLD}`, rename: null });
  });

  it("does nothing to a folder that already has the standard name", () => {
    expect(
      planSeasonFolder({ tvBase: CAT, standardName: STD, existing: { parent: CAT, name: STD }, renameExisting: true }),
    ).toEqual({ dest: `${CAT}/${STD}`, rename: null });
  });
});
