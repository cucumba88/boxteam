import { describe, expect, it } from "vitest";
import { searchByPeople } from "./searchByPeople";
import type { Person } from "./types";

const film = (tmdb_id: number, name: string) => ({ tmdb_id, tmdb_type: "movie", media_type: "movie" as const, name });
const person = (name: string, whole: boolean, ...ids: number[]): Person => ({
  id: ids[0], name, photo: null, whole, titles: ids.map((id) => `movie:${id}`),
});
const library = [film(1, "Gravity"), film(2, "Heat"), film(3, "Monster"), film(2, "Heat 4K")];
const run = (q: string, people: Person[] | null) => {
  const found = searchByPeople(library, (i) => i.name.includes(q), people);
  return [found.items.map((i) => i.name), found.byText];
};

describe("searchByPeople", () => {
  it("puts titles before the ones that match by someone", () => {
    expect(run("Heat", [person("Heat Smith", true, 1, 2)])).toEqual([["Heat", "Heat 4K", "Gravity"], 2]);
  });

  it("does not split a title of which one file matches", () => {
    expect(run("4K", [person("4K Smith", true, 2, 3)])).toEqual([["Heat 4K", "Monster"], 1]);
  });

  it("leaves out names that only start that way when something else matches", () => {
    expect(run("Heat", [person("Heather Locke", false, 3)])).toEqual([["Heat", "Heat 4K"], 2]);
    expect(run("Bullo", [person("Sandra Bullock", false, 1)])).toEqual([["Gravity"], 0]);
  });

  it("works while there is no answer", () => {
    expect(run("Heat", null)).toEqual([["Heat", "Heat 4K"], 2]);
  });
});
