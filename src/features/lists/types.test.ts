import { describe, expect, it } from "vitest";
import type { Peticion } from "../peticiones/types";
import { dayText, describeList, itemState, personTone, placeOf, podium, type ListItem } from "./types";

const today = new Date(2026, 11, 21);
const item = (media_type: "movie" | "tv", tmdb_id: number) => ({ media_type, tmdb_id }) as ListItem;

describe("lists", () => {
  it("says when a list ends", () => {
    expect(dayText("2026-12-31", true, today)).toBe("31 de diciembre");
    expect(dayText("2027-01-06", true, today)).toBe("6 de enero de 2027");
  });

  it("describes a list", () => {
    const l = { titles: 6, votes: 18, created_by: "ana", until: "2026-12-31", closed: false };
    expect(describeList(l, true, today)).toBe("6 títulos, 18 votos. La creó ana. Hasta el 31 de diciembre.");
    expect(describeList({ ...l, titles: 1, votes: 1, until: null }, true, today)).toBe("1 título, 1 voto. La creó ana.");
    expect(describeList({ ...l, titles: 0, votes: 0, created_by: null, until: null, closed: true }, true, today)).toBe("Sin títulos todavía. Cerrada.");
  });

  it("says when a closed list ended", () => {
    const l = { titles: 2, votes: 3, created_by: null, until: "2026-12-20", closed: true };
    expect(describeList(l, true, today)).toBe("2 títulos, 3 votos. Votación cerrada el 20 de diciembre.");
  });

  it("puts the most voted on the podium, and shares a tie", () => {
    const on = (...votes: number[]) => podium(votes.map((v) => ({ votes: v }))).map((i) => i.votes);
    expect(on(7, 5, 4, 3)).toEqual([7, 5, 4]);
    expect(on(6, 6, 4)).toEqual([6, 6]);
    expect(on(2, 2, 2, 2, 1)).toEqual([2, 2, 2, 2]);
    expect(on(7, 5, 5, 3)).toEqual([7, 5, 5]);
    expect(on(7, 5, 5, 5)).toEqual([7]);
    expect(on(7, 5, 3, 3)).toEqual([7, 5]);
    expect(on(4, 0, 0)).toEqual([4]);
    expect(on(0, 0)).toEqual([]);
    expect(on()).toEqual([]);
    expect([6, 6, 4, 0].map((v) => placeOf([{ votes: 6 }, { votes: 6 }, { votes: 4 }, { votes: 0 }], v))).toEqual([1, 1, 3, 4]);
  });

  it("knows what each title is for me", () => {
    const library = new Set(["movie:1", "movie:2", "tv:1"]);
    const downloaded = new Set(["movie:1", "tv:1"]);
    const requests = [
      { media_type: "movie", tmdb_id: 3, status: "pending" },
      { media_type: "movie", tmdb_id: 4, status: "rejected" },
    ] as Peticion[];
    const state = (i: ListItem) => itemState(i, library, downloaded, requests);
    expect(state(item("movie", 1))).toBe("downloaded");
    expect(state(item("movie", 2))).toBe("ftp");
    expect(state(item("tv", 1))).toBe("ftp");
    expect(state(item("movie", 3))).toBe("requested");
    expect(state(item("movie", 4))).toBe("missing");
    expect(state(item("tv", 3))).toBe("missing");
  });

  it("keeps a person's colour", () => {
    expect(personTone("Ana")).toBe(personTone("ana"));
    expect(personTone("ñandú")).toBeLessThan(6);
  });
});
