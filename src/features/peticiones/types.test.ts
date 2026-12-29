import { describe, expect, it } from "vitest";
import {
  connectedLinks,
  errorMessage,
  filterRequests,
  isOpen,
  isStaffRole,
  isVoteFixed,
  agendaOf,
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
  releaseShort,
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

  it("says on the poster when a future one comes out", () => {
    const now = new Date(2026, 11, 29, 21);
    const say = (release_date: string | null) => releaseShort({ release_date }, true, now);
    expect(say("2026-12-30")).toBe("Se estrena mañana");
    expect(say("2027-01-13")).toBe("Se estrena en 15 días");
    expect(say("2027-04-28")).toBe("Estreno: 28 abr 2027");
    expect(say("2026-12-29")).toBe("Estrenada, sin plataforma");
    expect(say(null)).toBe("Sin fecha de estreno");
    expect(isReleased({ release_date: "2026-12-15" }, now)).toBe(true);
    expect(isReleased({ release_date: null }, now)).toBe(false);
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

  it("says when it comes out, or where it is", () => {
    const now = new Date(2026, 11, 29);
    const say = (release_state: Peticion["release_state"], release_date: string | null, platforms: string[] = [], status: Peticion["status"] = "pending") =>
      releaseText({ status, release_state, release_date, platforms }, true, now);
    expect(say("future", "2027-03-12")).toBe("Se estrena el 12 de marzo de 2027.");
    expect(say("future", "2026-12-04")).toBe("Se estrenó el 4 de diciembre de 2026 y aún no está en ninguna plataforma.");
    expect(say("future", null)).toBe("Aún no está en ninguna plataforma. Sin fecha de estreno.");
    expect(say("stream", "2026-10-02", ["Netflix", "Filmin"])).toBe("En Netflix y Filmin.");
    expect(say("rent", "2026-10-02", ["Apple TV"])).toBe("Para alquilar o comprar en Apple TV.");
    expect(say("none", "2004-01-30")).toBe("Ahora mismo no está en ninguna plataforma.");
    expect(say(null, null)).toBeNull();
    expect(say("future", "2027-03-12", [], "rejected")).toBeNull();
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
