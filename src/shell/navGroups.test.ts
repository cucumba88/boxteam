import { describe, expect, it } from "vitest";
import { TABS, type TabId } from "../utils/tabs";
import { DEFAULT_MENU, parseMenu, type MenuPrefs } from "./menuPrefs";
import { isKind, mobileNav, moveInOrder, phoneOrder, pickMode, sidebarGroups, startCustom, type NavEntry } from "./navGroups";

const all = TABS.map((tab) => tab.id);
const without = (...ids: TabId[]) => all.filter((id) => !ids.includes(id));
const ids = (visible: TabId[]) => sidebarGroups(visible).map((g) => g.entries.map((e) => e.id));

describe("sidebarGroups", () => {
  it("has eight entries with everything on", () => {
    expect(ids(all)).toEqual([
      ["home", "library", "discover"],
      ["peticiones", "lists", "stats"],
      ["watchlist", "transfers"],
    ]);
  });

  it("keeps the statistics and has no group without a request server", () => {
    expect(ids(without("peticiones", "lists"))).toEqual([
      ["home", "library", "discover"],
      ["watchlist", "stats", "transfers"],
    ]);
  });

  it("calls transfers downloads when there are no uploads", () => {
    expect(ids(without("uploads"))[2]).toEqual(["watchlist", "downloads"]);
  });
});

const FULL: MenuPrefs = { ...DEFAULT_MENU, mode: "full" };
const custom = (patch: Partial<MenuPrefs> = {}): MenuPrefs => ({ ...DEFAULT_MENU, ...startCustom("compact", DEFAULT_MENU), ...patch });
const names = (entries: NavEntry[]) => entries.map((entry) => entry.id);

describe("full menu", () => {
  it("gives every section its own entry", () => {
    const entries = sidebarGroups(all, FULL).flatMap((g) => g.entries);
    expect(entries).toHaveLength(all.length);
    expect(entries.every((entry) => entry.tabs.length === 1)).toBe(true);
  });

  it("keeps the phone bar and lists the kinds in «Más»", () => {
    const { bar, more } = mobileNav(all, FULL);
    expect(names(bar)).toEqual(names(mobileNav(all).bar));
    expect(names(more)).toEqual(["home", ...all.filter(isKind), "watchlist", "lists", "stats", "uploads"]);
  });
});

describe("«Inicio» on the phone", () => {
  it("only takes a place in the bar when it is the first page", () => {
    expect(names(mobileNav(all).bar)).toEqual(["library", "discover", "peticiones", "downloads"]);
    expect(names(mobileNav(without("peticiones")).bar)).toEqual(["library", "discover", "watchlist", "downloads"]);
    expect(names(mobileNav(all).more)[0]).toBe("home");
    const chosen = mobileNav(all, DEFAULT_MENU, true);
    expect(names(chosen.bar)).toEqual(["home", "library", "discover", "downloads"]);
    expect(names(chosen.more)[0]).toBe("peticiones");
    expect(names(mobileNav(all, custom(), true).bar)).toEqual(names(chosen.bar));
  });

  it("leaves alone a bar sorted by hand", () => {
    const menu = custom({ phoneOrder: ["all", "peticiones", "lists", "stats", "home"] });
    expect(names(mobileNav(all, menu, true).bar)).toEqual(["library", "peticiones", "lists", "stats"]);
  });
});

describe("custom menu", () => {
  it("starts from the menu on screen", () => {
    const compact = sidebarGroups(all, custom())[0].entries;
    expect(names(compact)).toEqual(["home", "library", "discover", "peticiones", "lists", "stats", "watchlist", "downloads", "uploads"]);
    const full = sidebarGroups(all, custom(startCustom("full", DEFAULT_MENU)))[0].entries;
    expect(full).toHaveLength(all.length);
    expect(names(mobileNav(all, custom()).bar)).toEqual(names(mobileNav(all).bar));
  });

  it("choosing the one already on changes nothing", () => {
    expect(pickMode("full", FULL)).toEqual({});
    expect(pickMode("compact", FULL)).toEqual({ mode: "compact" });
    expect(pickMode("custom", FULL).hidden).toEqual([]);
  });

  it("keeps what was chosen when coming back to it", () => {
    expect(startCustom("full", custom({ hidden: ["stats"] }))).toEqual({ mode: "custom" });
  });

  it("puts what is taken out in «Más», and the kinds in the library", () => {
    const entries = sidebarGroups(all, custom({ hidden: ["classic", "stats", "lists"] }))[0].entries;
    const more = entries[entries.length - 1];
    expect(more.id).toBe("more");
    expect(names(more.children ?? [])).toEqual(["lists", "stats"]);
    expect(entries.find((entry) => entry.id === "library")?.tabs).toEqual(["all", "classic"]);
  });

  it("the first four of the phone order are the bar", () => {
    const menu = custom({ phoneOrder: ["uploads", "all", "movie", "stats"] });
    const { bar, more } = mobileNav(all, menu);
    expect(names(bar)).toEqual(["uploads", "library", "movie", "stats"]);
    expect(bar[1].tabs).not.toContain("movie");
    expect(more).toHaveLength(all.length - 4);
    // Uploads gone for now: the next one takes its place, and it comes back.
    expect(names(mobileNav(without("uploads"), menu).bar)).toEqual(["library", "movie", "stats", "discover"]);
  });

  it("moves over the sections this install doesn't show", () => {
    const shown = without("peticiones", "lists");
    const order = phoneOrder(shown, custom({ phoneOrder: ["all", "peticiones", "lists", "stats"] }));
    expect(moveInOrder(order, shown, "stats", -1).slice(0, 4)).toEqual(["stats", "peticiones", "lists", "all"]);
    expect(moveInOrder(order, shown, "all", -1)).toBe(order);
  });
});

describe("parseMenu", () => {
  it("ignores what it doesn't know", () => {
    expect(parseMenu(null)).toEqual(DEFAULT_MENU);
    expect(parseMenu("{oops")).toEqual(DEFAULT_MENU);
    expect(parseMenu(JSON.stringify({ mode: "x", order: ["tv", "nope", "all", "tv"], hidden: ["all", "stats"], phoneOrder: 3 }))).toEqual({
      mode: "compact",
      order: ["tv", "all"],
      hidden: ["stats"],
      phoneOrder: [],
    });
  });
});

describe("every visible section can be reached", () => {
  const installs = [all, without("uploads"), without("peticiones", "lists"), without("peticiones", "lists", "uploads")];
  const menus = [DEFAULT_MENU, FULL, custom(), custom({ hidden: all.filter((id) => id !== "all") }), custom({ phoneOrder: ["uploads", "tv", "lists"] })];
  it.each(installs.flatMap((visible) => menus.map((menu) => [visible, menu] as const)))("%#", (visible, menu) => {
    const desktop = sidebarGroups(visible, menu).flatMap((g) => g.entries.flatMap((e) => e.tabs));
    const { bar, more } = mobileNav(visible, menu);
    const phone = new Set([...bar, ...more].flatMap((e) => e.tabs));
    expect([...desktop].sort()).toEqual([...visible].sort());
    expect([...phone].sort()).toEqual([...visible].sort());
    expect(bar).toHaveLength(4);
  });
});
