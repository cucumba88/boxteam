import { describe, expect, it } from "vitest";
import { TABS, type TabId } from "../utils/tabs";
import { mobileNav, sidebarGroups } from "./navGroups";

const all = TABS.map((tab) => tab.id);
const without = (...ids: TabId[]) => all.filter((id) => !ids.includes(id));
const ids = (visible: TabId[]) => sidebarGroups(visible).map((g) => g.entries.map((e) => e.id));

describe("sidebarGroups", () => {
  it("has seven entries with everything on", () => {
    expect(ids(all)).toEqual([
      ["library", "discover"],
      ["peticiones", "lists", "stats"],
      ["watchlist", "transfers"],
    ]);
  });

  it("keeps the statistics and has no group without a request server", () => {
    expect(ids(without("peticiones", "lists"))).toEqual([
      ["library", "discover"],
      ["watchlist", "stats", "transfers"],
    ]);
  });

  it("calls transfers downloads when there are no uploads", () => {
    expect(ids(without("uploads"))[2]).toEqual(["watchlist", "downloads"]);
  });
});

describe("every visible section can be reached", () => {
  it.each([[all], [without("uploads")], [without("peticiones", "lists")], [without("peticiones", "lists", "uploads")]])(
    "%#",
    (visible) => {
      const desktop = sidebarGroups(visible).flatMap((g) => g.entries.flatMap((e) => e.tabs));
      const { bar, more } = mobileNav(visible);
      const phone = [...bar, ...more].flatMap((e) => e.tabs);
      expect([...desktop].sort()).toEqual([...visible].sort());
      expect([...phone].sort()).toEqual([...visible].sort());
      expect(bar).toHaveLength(4);
    },
  );
});
