import { describe, expect, it } from "vitest";
import type { Peticion } from "../peticiones/types";
import { plexOffer, type PlexTitle } from "./types";

const title = (extra: Partial<PlexTitle> = {}): PlexTitle => ({
  id: 1, media_type: "movie", title: "Dune", year: 2021, tmdb_id: 10, poster: null,
  has: false, followed: false, waiting: false, first: false, ...extra,
});
const request = (extra: Partial<Peticion>): Peticion =>
  ({ media_type: "movie", tmdb_id: 10, status: "pending", voted_by_me: false, ...extra }) as Peticion;

describe("plexOffer", () => {
  const action = (t: PlexTitle, canAsk = true, requests: Peticion[] = []) => plexOffer(t, canAsk, requests, "es").action;

  it("offers following what is there and asking for what is not", () => {
    expect(action(title({ has: true }))).toBe("follow");
    expect(action(title())).toBe("ask");
    expect(action(title(), false)).toBe("follow");
    expect(action(title({ followed: true }), false)).toBe("none");
  });

  it("asks for nothing it can't identify", () => {
    expect(action(title({ tmdb_id: null }))).toBe("search");
  });

  it("offers voting when someone already asked", () => {
    expect(action(title(), true, [request({})])).toBe("vote");
    expect(action(title(), true, [request({ voted_by_me: true })])).toBe("none");
    expect(action(title(), true, [request({ status: "rejected" })])).toBe("ask");
    expect(action(title(), true, [request({ media_type: "tv" })])).toBe("ask");
  });
});
