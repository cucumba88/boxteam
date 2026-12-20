import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeStrip, forgetPostponed, isPostponed, isStripClosed, postpone, REMIND_EVERY_MS } from "./telegramPrompt";

describe("postponing the Telegram prompt", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it("is kept per FTP account until they sign in", () => {
    expect(isPostponed(1)).toBe(false);
    postpone(1);
    expect(isPostponed(1)).toBe(true);
    expect(isPostponed(2)).toBe(false);
    forgetPostponed(1);
    expect(isPostponed(1)).toBe(false);
  });

  it("brings the closed reminder back after a week, per FTP account", () => {
    const t = 1_800_000_000_000;
    expect(isStripClosed(1, t)).toBe(false);
    closeStrip(1, t);
    expect(isStripClosed(1, t + REMIND_EVERY_MS - 1)).toBe(true);
    expect(isStripClosed(2, t)).toBe(false);
    expect(isStripClosed(1, t + REMIND_EVERY_MS)).toBe(false);
    expect(isStripClosed(1, t - 1000)).toBe(false);
  });

  it("never opens by itself when nothing can be remembered", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("off");
      },
    });
    expect(isPostponed(1)).toBe(true);
  });
});
