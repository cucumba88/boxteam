import { describe, expect, it } from "vitest";
import { itemPlatforms } from "./itemPlatforms";

const none = new Map();

describe("itemPlatforms", () => {
  it("says the country of each", () => {
    const item = { tmdb_watch_providers: [8, 63], tmdb_watch_countries: { 8: { countries: ["ES", "US", "GB"], total: 34 }, 63: { countries: ["ES"], total: 1 } } };
    expect(itemPlatforms(item, none, true).map((p) => p.label)).toEqual(["Netflix · España", "Filmin · España"]);
    expect(itemPlatforms(item, none, true)[0].title).toBe("Netflix (España y 33 países más)");
  });

  it("is Spain's for what was looked up before, and hides its niche ones", () => {
    expect(itemPlatforms({ tmdb_watch_providers: [8, 9999] }, none, true).map((p) => p.label)).toEqual(["Netflix · España"]);
  });

  it("shows any platform of a title that only other countries have", () => {
    const names = new Map([[84, { provider_id: 84, provider_name: "U-NEXT" }]]);
    const item = { tmdb_watch_providers: [15, 84], tmdb_watch_countries: { 15: { countries: ["US"], total: 1 }, 84: { countries: ["JP"], total: 1 } } };
    expect(itemPlatforms(item, names, true).map((p) => p.label)).toEqual(["Hulu · Estados Unidos", "U-NEXT · Japón"]);
  });
});
