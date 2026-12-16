import { describe, expect, it } from "vitest";
import { errorMessage, filterRequests, isOpen, isStaffRole, qualityBadges } from "./types";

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
});
