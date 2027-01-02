import { describe, expect, it } from "vitest";
import type { Place } from "../../utils/countries";
import {
  connectedLinks,
  errorMessage,
  filterRequests,
  isOpen,
  isStaffRole,
  isVoteFixed,
  agendaOf,
  daysToRelease,
  monthsTo,
  releaseLine,
  tabRequests,
  isLastVote,
  cardSummary,
  statusWord,
  premiereOf,
  premiereWhere,
  platformName,
  releaseCountdown,
  byRelease,
  isFuture,
  isReleased,
  isGuest,
  linksToOffer,
  mergeRequests,
  ownLinks,
  qualityBadges,
  platformIds,
  releaseText,
  requestKey,
  type Peticion,
  type PeticionesStatus,
} from "./types";

describe("peticiones helpers", () => {
  it("only admin and owner are staff", () => {
    expect(isStaffRole("admin")).toBe(true);
    expect(isStaffRole("owner")).toBe(true);
    expect(isStaffRole("user")).toBe(false);
    expect(isStaffRole(null)).toBe(false);
  });

  it("pending and accepted are open", () => {
    expect(isOpen("pending")).toBe(true);
    expect(isOpen("accepted")).toBe(true);
    expect(isOpen("uploaded")).toBe(false);
    expect(isOpen("rejected")).toBe(false);
  });

  it("splits one list into open, my votes and all, keeping the order", () => {
    const list = [
      { id: 1, status: "pending" as const, voted_by_me: false },
      { id: 2, status: "accepted" as const, voted_by_me: true },
      { id: 3, status: "uploaded" as const, voted_by_me: true },
      { id: 4, status: "rejected" as const, voted_by_me: false },
    ];
    const ids = (f: "open" | "mine" | "all") => filterRequests(list, f).map((r) => r.id);
    expect(ids("open")).toEqual([1, 2]);
    expect(ids("mine")).toEqual([2, 3]);
    expect(ids("all")).toEqual([1, 2, 3, 4]);
  });

  it("future: open and on no platform yet; older servers don't say", () => {
    const list = [
      { id: 1, status: "pending" as const, voted_by_me: false, release_state: "future" as const },
      { id: 2, status: "uploaded" as const, voted_by_me: false, release_state: "future" as const },
      { id: 3, status: "accepted" as const, voted_by_me: false, release_state: "stream" as const },
      { id: 4, status: "pending" as const, voted_by_me: false },
    ];
    expect(filterRequests(list, "future").map((r) => r.id)).toEqual([1]);
    expect(filterRequests(list, "open").map((r) => r.id)).toEqual([3, 4]);
    expect(isFuture({ status: "pending", release_state: null })).toBe(false);
  });

  it("says on the poster when a future one comes out, and never that being out means a platform has it", () => {
    const now = new Date(2026, 11, 29, 21);
    const say = (release_date: string | null, es = true) => {
      const { words, short } = releaseLine({ release_date }, es, now);
      return [words, short];
    };
    expect(say("2026-12-29")).toEqual([["Estreno hoy", undefined], "Hoy"]);
    expect(say("2026-12-30")).toEqual([["Estreno mañana", undefined], "Mañana"]);
    expect(say("2027-01-13")).toEqual([["Estreno en 15 días", undefined], "15 días"]);
    // The year is the piece that goes when there is no room.
    expect(say("2027-04-28")).toEqual([["Estreno 28 abr", "2027"], "28 abr"]);
    expect(say("2026-10-22")).toEqual([["Aún sin plataforma"], "Sin plataforma"]);
    expect(say(null)).toEqual([["Sin fecha de estreno"], "Sin fecha"]);
    expect(say("2026-10-22", false)).toEqual([["Not on any platform", "yet"], "No platform"]);
    expect(say("2027-01-13", false)).toEqual([["Out in 15 days", undefined], "15 days"]);
    expect(isReleased({ release_date: "2026-12-15" }, now)).toBe(true);
    expect(isReleased({ release_date: null }, now)).toBe(false);
  });

  it("says where a future one comes out when the server knows", () => {
    const now = new Date(2026, 11, 29, 21);
    const line = (release_date: string | null, premiere?: string[], es = true) => releaseLine({ release_date, premiere }, es, now);
    expect(line("2027-04-28", ["cinema"])).toMatchObject({ words: ["En cines 28 abr", "2027"], short: "Cines · 28 abr", logos: [], said: "En cines 28 abr 2027" });
    expect(line("2027-01-13", ["cinema"])).toMatchObject({ words: ["En cines en 15 días", undefined], short: "Cines · 15 días" });
    expect(line("2026-12-30", ["cinema"]).short).toBe("Cines · mañana");
    expect(line("2027-01-13", ["cinema"], false).words[0]).toBe("In cinemas in 15 days");
    // A platform is drawn as its logo: its name is only in what is said.
    expect(line("2027-01-13", ["Netflix"])).toMatchObject({ words: ["en 15 días", undefined], short: "15 días", logos: [{ name: "Netflix" }], said: "En Netflix en 15 días" });
    expect(line("2027-04-28", ["Netflix", "Max"])).toMatchObject({ words: ["28 abr", "2027"], logos: [{ name: "Netflix" }, { name: "Max" }], said: "En Netflix y Max 28 abr 2027" });
    // Out already: only that no platform has it. Unknown, empty or an older server: as before.
    expect(line("2026-12-15", ["cinema"])).toMatchObject({ words: ["Aún sin plataforma"], logos: [] });
    expect(line("2027-04-28", []).words).toEqual(["Estreno 28 abr", "2027"]);
    expect(line(null, ["cinema"]).words).toEqual(["Sin fecha de estreno"]);
    expect(premiereWhere({ premiere: ["cinema"] }, true)).toBe("En cines");
    expect(premiereWhere({ premiere: ["Netflix", "Max"] }, false)).toBe("On Netflix and Max");
    expect(premiereWhere({}, true)).toBeNull();
    expect(premiereOf({ premiere: [] })).toBeNull();
  });

  it("puts every request in one tab, and «Míos» narrows each", () => {
    const list = [
      { id: 1, status: "pending" as const, voted_by_me: false, release_state: "stream" as const, updated_at: 1 },
      { id: 2, status: "accepted" as const, voted_by_me: true, release_state: "future" as const, updated_at: 2 },
      { id: 3, status: "uploaded" as const, voted_by_me: true, release_state: null, updated_at: 9, uploaded_at: 3 },
      { id: 4, status: "rejected" as const, voted_by_me: false, release_state: "future" as const, updated_at: 5 },
      { id: 5, status: "pending" as const, voted_by_me: true, release_state: null, updated_at: 6 },
    ];
    const ids = (tab: "open" | "future" | "resolved", mine = false) => tabRequests(list, tab, mine).map((r) => r.id);
    expect(ids("open")).toEqual([1, 5]);
    expect(ids("future")).toEqual([2]);
    // Latest first: by when it was uploaded, else by its last change.
    expect(ids("resolved")).toEqual([4, 3]);
    expect([...ids("open"), ...ids("future"), ...ids("resolved")].sort()).toEqual([1, 2, 3, 4, 5]);
    expect(ids("open", true)).toEqual([5]);
    expect(ids("future", true)).toEqual([2]);
    expect(ids("resolved", true)).toEqual([3]);
  });

  it("says in words all a card shows", () => {
    const now = new Date(2026, 11, 29, 21);
    const r = { status: "pending" as const, votes: 3, votes_hd: 1, votes_uhd: 2, release_state: "stream" as const, release_date: "2024-03-01", platforms: ["Netflix", "Filmin"] };
    expect(cardSummary(r, true, true, now)).toBe("Pendiente · 3 votos · UHD 2, HD 1 · En Netflix y Filmin · Descarga automática activada");
    expect(cardSummary({ ...r, status: "accepted", votes: 1, votes_hd: 0, votes_uhd: 0, release_state: "future", release_date: "2027-04-28", platforms: [] }, true, false, now)).toBe(
      "Estreno 28 abr 2027 · Aceptada · 1 voto",
    );
    expect(cardSummary({ ...r, waiting: true, votes_hd: 0, votes_uhd: 0, platforms: [] }, true, false, now)).toBe("Por aprobar");
    expect(statusWord({ status: "rejected" }, false)).toBe("Rejected");
  });

  it("knows when taking a vote back withdraws the request", () => {
    const r = { status: "pending" as const, voted_by_me: true, votes: 1 };
    expect(isLastVote(r)).toBe(true);
    expect(isLastVote({ ...r, votes: 2 })).toBe(false);
    expect(isLastVote({ ...r, votes: 2, waiting: true })).toBe(true);
    expect(isLastVote({ ...r, status: "accepted" })).toBe(false);
    expect(isLastVote({ ...r, voted_by_me: false })).toBe(false);
  });

  it("counts days and months for the calendar", () => {
    const now = new Date(2026, 11, 29, 21);
    expect(daysToRelease({ release_date: "2027-01-13" }, now)).toBe(15);
    expect(daysToRelease({ release_date: "2026-12-24" }, now)).toBe(-5);
    expect(daysToRelease({ release_date: null }, now)).toBeNull();
    expect(monthsTo("2026-12", now)).toBe(0);
    expect(monthsTo("2027-01", now)).toBe(1);
    expect(monthsTo("2027-06", now)).toBe(6);
  });

  it("orders future ones by release, no date last", () => {
    const list = [{ release_date: null }, { release_date: "2027-04-28" }, { release_date: "2027-01-13" }];
    expect(byRelease(list).map((r) => r.release_date)).toEqual(["2027-01-13", "2027-04-28", null]);
  });

  it("counts the days to a release, or since", () => {
    const now = new Date(2026, 11, 29, 21);
    const say = (release_date: string | null) => releaseCountdown({ release_date }, true, now);
    expect(say("2027-04-28")).toBe("Se estrena en 120 días");
    expect(say("2026-12-30")).toBe("Se estrena mañana");
    expect(say("2026-12-29")).toBe("Se estrena hoy");
    expect(say("2026-12-28")).toBe("Se estrenó ayer");
    expect(say("2026-12-15")).toBe("Se estrenó hace 14 días");
    const cinema = (release_date: string) => releaseCountdown({ release_date, premiere: ["cinema"] }, true, now);
    expect(cinema("2027-04-28")).toBe("Se estrena en cines en 120 días");
    expect(cinema("2026-12-30")).toBe("Se estrena en cines mañana");
    expect(releaseCountdown({ release_date: "2027-01-13", premiere: ["Netflix"] }, true, now)).toBe("Se estrena en 15 días");
    expect(say(null)).toBe("Aún sin anunciar");
  });

  it("groups the calendar by month, then undated and released", () => {
    const now = new Date(2026, 11, 29, 21);
    const list = ["2026-12-15", null, "2027-04-28", "2027-01-20", "2026-10-22", "2027-01-13"].map((release_date) => ({ release_date }));
    expect(agendaOf(list, now).map((g) => [g.id, ...g.items.map((r) => r.release_date)])).toEqual([
      ["2027-01", "2027-01-13", "2027-01-20"],
      ["2027-04", "2027-04-28"],
      ["undated", null],
      ["released", "2026-10-22", "2026-12-15"],
    ]);
    expect(agendaOf([], now)).toEqual([]);
  });

  it("finds the platforms' logos by name", () => {
    const known = [{ id: 8, name: "Netflix" }, { id: 63, name: "Filmin" }, { id: 999, name: "Netflix" }];
    expect(platformIds(["filmin", "Netflix", "Tele Barrio"], known)).toEqual([63, 8]);
    expect(platformIds([], known)).toEqual([]);
  });

  it("has a logo for every place a premiere can be, before TMDB's list has loaded", async () => {
    const { PROVIDER_LIST } = await import("../../utils/providers");
    const names = ["Netflix", "Amazon Prime Video", "HBO Max", "Disney Plus", "Apple TV+", "Movistar Plus+", "SkyShowtime", "Filmin", "Hulu", "Peacock", "Paramount Plus", "Crunchyroll"];
    for (const name of names) expect(platformIds([name], PROVIDER_LIST), name).toHaveLength(1);
    expect(platformIds(names, PROVIDER_LIST)).toEqual([8, 9, 384, 337, 350, 149, 1773, 63, 15, 386, 531, 283]);
    // In words, the names people use.
    expect(platformName("Amazon Prime Video")).toBe("Prime Video");
    expect(platformName("Disney Plus")).toBe("Disney+");
    expect(platformName("Netflix")).toBe("Netflix");
    expect(premiereWhere({ premiere: ["Disney Plus", "Amazon Prime Video"] }, true)).toBe("En Disney+ y Prime Video");
  });

  it("says when it comes out, or where it is", () => {
    const now = new Date(2026, 11, 29);
    const say = (release_state: Peticion["release_state"], release_date: string | null, platforms: string[] = [], status: Peticion["status"] = "pending") =>
      releaseText({ status, release_state, release_date, platforms }, true, now);
    expect(say("future", "2027-03-12")).toBe("Se estrena el 12 de marzo de 2027. Todavía no se sabe cuándo llegará a una plataforma.");
    expect(say("future", "2026-12-04")).toBe("Se estrenó el 4 de diciembre de 2026 y aún no está en ninguna plataforma.");
    const at = (release_date: string, premiere: string[], es = true) => releaseText({ status: "accepted", release_state: "future", release_date, premiere }, es, now);
    expect(at("2027-01-13", ["Netflix"])).toBe("Se estrena en Netflix el 13 de enero de 2027.");
    expect(at("2027-04-28", ["cinema"])).toBe("Se estrena en cines el 28 de abril de 2027. Todavía no se sabe a qué plataforma llegará después.");
    expect(at("2026-12-29", ["cinema"])).toMatch(/^Se estrena en cines el 29 de diciembre/);
    expect(at("2026-12-15", ["cinema"])).toBe("Se estrenó en cines el 15 de diciembre de 2026 y aún no está en ninguna plataforma.");
    expect(at("2026-12-15", ["cinema"], false)).toBe("Came out in cinemas on 15 December 2026, not on any platform yet.");
    expect(say("future", null)).toBe("Aún no está en ninguna plataforma. Sin fecha de estreno.");
    expect(say("stream", "2026-10-02", ["Netflix", "Filmin"])).toBe("En Netflix y Filmin.");
    expect(say("rent", "2026-10-02", ["Apple TV"])).toBe("Para alquilar o comprar en Apple TV.");
    expect(say("none", "2004-01-30")).toBe("Ahora mismo no está en ninguna plataforma.");
    expect(say(null, null)).toBeNull();
    expect(say("future", "2027-03-12", [], "rejected")).toBeNull();
  });

  it("says the country of each platform, once when they share it", () => {
    const now = new Date(2026, 11, 29);
    const place = (name: string, countries: string[], total = countries.length) => ({ name, countries, total });
    const say = (platforms_at: Place[], es = true) =>
      releaseText({ status: "pending", release_state: "stream", release_date: null, platforms: platforms_at.map((p) => p.name), platforms_at }, es, now);
    expect(say([place("Netflix", ["ES", "US", "GB"], 34), place("Hulu", ["US"])])).toBe("En Netflix (España y 33 países más) y Hulu (Estados Unidos).");
    expect(say([place("Netflix", ["ES"]), place("Filmin", ["ES"])])).toBe("En Netflix y Filmin (España).");
    expect(say([place("Hulu", ["US"])], false)).toBe("On Hulu (United States).");
    const premiere_at = [place("Hulu", ["US"])];
    expect(releaseLine({ release_date: "2027-01-13", premiere: ["Hulu"], premiere_at }, true, now).said).toBe("En Hulu (Estados Unidos) en 15 días");
    expect(premiereOf({ premiere: ["cinema"], premiere_at: [place("cinema", [])] })?.cinema).toBe(true);
  });

  it("shows one quality when everyone agrees and the counts when they don't", () => {
    const labels = (votes_hd?: number, votes_uhd?: number) => qualityBadges({ votes_hd, votes_uhd }).map((b) => b.label);
    expect(labels(0, 3)).toEqual(["UHD"]);
    expect(labels(1, 0)).toEqual(["HD"]);
    expect(labels(1, 2)).toEqual(["UHD 2", "HD 1"]);
    expect(labels()).toEqual([]);
  });

  it("errors read the same on desktop (string) and web (Error)", () => {
    expect(errorMessage("falló")).toBe("falló");
    expect(errorMessage(new Error("falló"))).toBe("falló");
  });
});

describe("peticiones auto-download", () => {
  it("is offered for every request except rejected ones", async () => {
    const { canAutodl } = await import("./autodl");
    expect(canAutodl({ status: "pending" })).toBe(true);
    expect(canAutodl({ status: "accepted" })).toBe(true);
    expect(canAutodl({ status: "uploaded" })).toBe(true);
    expect(canAutodl({ status: "rejected" })).toBe(false);
  });

  it("remembers the ask modal's last choice as the default", async () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
    try {
      const { saveAutodlDefault, savedAutodlDefault } = await import("./autodl");
      expect(savedAutodlDefault()).toBe(false);
      saveAutodlDefault(true);
      expect(savedAutodlDefault()).toBe(true);
      saveAutodlDefault(false);
      expect(savedAutodlDefault()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: prev, configurable: true });
    }
  });
});

describe("peticiones auto-download profile", () => {
  it("keeps the remembered profile only while it exists", async () => {
    const { pickProfile } = await import("./autodl");
    expect(pickProfile([1, 2, 3], 2)).toBe(2);
    expect(pickProfile([1, 3], 2)).toBe(1);
    expect(pickProfile([4], null)).toBe(4);
    expect(pickProfile([], 2)).toBeNull();
  });

  it("puts the requests of several FTPs in one order, open ones first", () => {
    const r = (account_id: number, id: number, votes: number, created_at: number, status: Peticion["status"] = "pending") =>
      ({ account_id, id, votes, created_at, status }) as Peticion;
    const main = [r(1, 1, 5, 10), r(1, 2, 1, 30), r(1, 3, 9, 5, "uploaded")];
    const other = [r(2, 1, 5, 20), r(2, 2, 3, 1), r(2, 3, 0, 40, "rejected")];
    const keys = (sort: "votes" | "oldest" | "newest") => mergeRequests([main, other], sort).map(requestKey);
    expect(keys("votes")).toEqual(["1:1", "2:1", "2:2", "1:2", "1:3", "2:3"]);
    expect(keys("oldest")).toEqual(["2:2", "1:1", "2:1", "1:2", "1:3", "2:3"]);
    expect(keys("newest")).toEqual(["1:2", "2:1", "1:1", "2:2", "2:3", "1:3"]);
    // With one FTP the server's own order stays.
    expect(mergeRequests([main], "newest")).toBe(main);
    expect(mergeRequests([], "votes")).toEqual([]);
  });

  it("reads each server once and only where signed in", () => {
    const l = (account_id: number, server_url: string, connected: boolean): PeticionesStatus => ({
      account_id,
      server_url,
      connected,
      username: null,
      role: null,
    });
    const links = [l(1, "https://a", false), l(2, "https://a", true), l(3, "https://a", true), l(4, "https://b", true)];
    expect(connectedLinks(links).map((x) => x.account_id)).toEqual([2, 4]);
  });

  it("offers each server once, and not the ones already in use", () => {
    const l = (account_id: number, server_url: string, connected: boolean) => ({
      account_id,
      server_url,
      connected,
      username: null,
      role: null,
    });
    const links = [l(1, "https://a", false), l(2, "https://a", true), l(3, "https://b", false), l(4, "https://b", false)];
    expect(linksToOffer(links)).toEqual([3]);
    expect(linksToOffer([])).toEqual([]);
  });
});

describe("asking through an admin's account", () => {
  const link = (account_id: number, extra: Partial<PeticionesStatus> = {}): PeticionesStatus => ({
    account_id, server_url: `https://${account_id}.example`, connected: true, username: null, role: "user", ...extra,
  });
  const through = { username: "jefe", approval: true };

  it("counts as connected, but not as their own, and offers no sign-in", () => {
    const links = [link(1, { through }), link(2)];
    expect(connectedLinks(links).map((l) => l.account_id)).toEqual([1, 2]);
    expect(ownLinks(links).map((l) => l.account_id)).toEqual([2]);
    expect(linksToOffer(links)).toEqual([]);
  });

  it("never offers a guest to sign in, not even when nobody lends an account", () => {
    const links = [link(1, { connected: false, guest: true })];
    expect(linksToOffer(links)).toEqual([]);
    expect(isGuest(links)).toBe(true);
    expect(isGuest([...links, link(2)])).toBe(false);
    expect(isGuest([])).toBe(false);
  });

  it("fixes the vote only once an admin has said yes", () => {
    expect(isVoteFixed({ voted_by_me: true }, through)).toBe(true);
    expect(isVoteFixed({ voted_by_me: true, waiting: true }, through)).toBe(false);
    expect(isVoteFixed({ voted_by_me: false }, through)).toBe(false);
    expect(isVoteFixed({ voted_by_me: true }, { ...through, approval: false })).toBe(false);
    expect(isVoteFixed({ voted_by_me: true }, undefined)).toBe(false);
  });
});
