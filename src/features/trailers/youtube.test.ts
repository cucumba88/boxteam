import { describe, expect, it } from "vitest";
import { embedUrl, isPlayerError, watchUrl } from "./youtube";

describe("youtube", () => {
  it("builds the player and watch addresses", () => {
    expect(embedUrl("aqz-KE-bpKQ", "es")).toContain(
      "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?autoplay=1",
    );
    expect(embedUrl("aqz-KE-bpKQ", "en")).toContain("hl=en");
    expect(watchUrl("a&b")).toBe("https://www.youtube.com/watch?v=a%26b");
  });

  it("only takes onError as a playback failure", () => {
    expect(isPlayerError('{"event":"onError","info":150}')).toBe(true);
    expect(isPlayerError('{"event":"infoDelivery","info":{}}')).toBe(false);
    expect(isPlayerError("not json")).toBe(false);
    expect(isPlayerError("null")).toBe(false);
    expect(isPlayerError({ event: "onError" })).toBe(false);
  });
});
