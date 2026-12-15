import { describe, expect, it } from "vitest";
import { localCopyOf, needsDownload } from "./localCopy";

describe("localCopyOf", () => {
  it("is active while pending, queued or downloading", () => {
    expect(localCopyOf(undefined, undefined, true)).toBe("active");
    expect(localCopyOf({ status: "queued" }, { downloaded: true })).toBe("active");
    expect(localCopyOf({ status: "downloading" }, undefined)).toBe("active");
  });

  it("trusts a finished download over a stale badge", () => {
    expect(localCopyOf({ status: "done" }, { downloaded: false, sizeMismatch: true })).toBe(
      "complete",
    );
  });

  it("flags a local copy with the wrong size as broken", () => {
    expect(localCopyOf(undefined, { downloaded: false, sizeMismatch: true })).toBe("broken");
    // A failed attempt doesn't hide what the disk check found.
    expect(localCopyOf({ status: "error" }, { sizeMismatch: true })).toBe("broken");
  });

  it("uses the disk check when there is no history", () => {
    expect(localCopyOf(undefined, { downloaded: true })).toBe("complete");
    expect(localCopyOf({ status: "cancelled" }, { downloaded: false })).toBe("none");
    expect(localCopyOf(undefined, undefined)).toBe("none");
    // Paused: the download button is offered and resumes it.
    expect(localCopyOf({ status: "paused" }, undefined)).toBe("none");
  });
});

describe("needsDownload", () => {
  it("includes broken copies in bulk downloads", () => {
    expect(needsDownload("none")).toBe(true);
    expect(needsDownload("broken")).toBe(true);
    expect(needsDownload("complete")).toBe(false);
    expect(needsDownload("active")).toBe(false);
  });
});
