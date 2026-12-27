import { describe, expect, it } from "vitest";
import { emptyReason } from "./emptyReason";

const now = { libraryEmpty: false, sectionCount: 5, searching: false, filtering: false, oneAccount: false };

describe("emptyReason", () => {
  it("never blames filters when the section itself is empty", () => {
    expect(emptyReason({ ...now, sectionCount: 0 })).toBe("section");
    expect(emptyReason({ ...now, sectionCount: 0, filtering: true, searching: true })).toBe("section");
  });
  it("tells apart searching, filtering and looking at one FTP", () => {
    expect(emptyReason({ ...now, searching: true })).toBe("search");
    expect(emptyReason({ ...now, searching: true, filtering: true })).toBe("filters");
    expect(emptyReason({ ...now, oneAccount: true })).toBe("account");
  });
  it("puts a library without files first", () => {
    expect(emptyReason({ ...now, libraryEmpty: true, sectionCount: 0, filtering: true })).toBe("library");
  });
});
