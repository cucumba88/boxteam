import { describe, expect, it } from "vitest";
import { countriesShort, countriesText, countryCodes } from "./countries";

const at = (countries: string[], total = countries.length) => ({ countries, total });

describe("countries", () => {
  it("names them, and only counts the rest", () => {
    expect(countriesText(at(["ES"]), true)).toBe("España");
    expect(countriesText(at(["JP", "KR"]), true)).toBe("Japón y Corea del Sur");
    expect(countriesText(at(["ES", "US", "GB"], 34), true)).toBe("España y 33 países más");
    expect(countriesText(at(["US"]), false)).toBe("United States");
    expect(countriesText(at([]), true)).toBe("");
  });

  it("says it short", () => {
    expect(countriesShort(at(["ES", "US", "GB"], 34), true)).toBe("España");
    expect(countriesShort(at(["US"]), true)).toBe("Estados Unidos");
    expect(countriesShort(at(["JP", "KR"]), true)).toBe("Japón +1");
  });

  it("puts a code once for the logos that share it", () => {
    expect(countryCodes([at(["ES"]), at(["ES", "US"]), at(["US"]), at([])])).toEqual([null, "ES", "US", null]);
  });
});
