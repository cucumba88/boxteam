import { describe, expect, it, vi } from "vitest";
import { createLibraryFreshness, type LibraryStatus } from "./libraryFreshness";

function setup(opts: { visible?: boolean } = {}) {
  let status: LibraryStatus | null = { running: false, library_rev: "a" };
  let visible = opts.visible ?? true;
  let t = 0;
  const loadItems = vi.fn(async () => {});
  const fetchStatus = vi.fn(async () => status);
  const f = createLibraryFreshness(
    { fetchStatus, loadItems, isVisible: () => visible, now: () => t },
    10_000,
  );
  return {
    f,
    loadItems,
    fetchStatus,
    setRev: (rev: string, running = false) => {
      status = { running, library_rev: rev };
    },
    setVisible: (v: boolean) => {
      visible = v;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("libraryFreshness", () => {
  it("the first answer only learns the fingerprint", async () => {
    const s = setup();
    await s.f.check();
    expect(s.loadItems).not.toHaveBeenCalled();
  });

  it("reloads when the fingerprint moved, and only then", async () => {
    const s = setup();
    await s.f.check();
    await s.f.check();
    expect(s.loadItems).not.toHaveBeenCalled();
    s.setRev("b");
    await s.f.check();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
    await s.f.check();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });

  it("leaves a running pass alone: its end reloads", async () => {
    const s = setup();
    await s.f.check();
    s.setRev("b", true);
    await s.f.check();
    expect(s.loadItems).not.toHaveBeenCalled();
  });

  it("a hidden tab marks the list stale and reloads once visible", async () => {
    const s = setup();
    await s.f.check();
    s.setVisible(false);
    s.setRev("b");
    await s.f.check();
    expect(s.loadItems).not.toHaveBeenCalled();
    s.setVisible(true);
    await s.f.onVisible();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });

  it("coming back into view checks at most once per gap", async () => {
    const s = setup();
    await s.f.onVisible();
    s.setRev("b");
    await s.f.onVisible();
    expect(s.fetchStatus).toHaveBeenCalledTimes(1);
    expect(s.loadItems).not.toHaveBeenCalled();
    s.advance(10_000);
    await s.f.onVisible();
    expect(s.fetchStatus).toHaveBeenCalledTimes(2);
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });

  it("reloadNow remembers the fingerprint so the next check is quiet", async () => {
    const s = setup();
    s.setRev("c");
    await s.f.reloadNow();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
    await s.f.check();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });

  it("concurrent triggers share one request", async () => {
    const s = setup();
    await Promise.all([s.f.check(), s.f.check(), s.f.onVisible()]);
    expect(s.fetchStatus).toHaveBeenCalledTimes(1);
  });
});

describe("libraryFreshness with a known status", () => {
  it("uses the status the caller passes instead of asking again", async () => {
    const s = setup();
    await s.f.check({ running: false, library_rev: "a" });
    await s.f.check({ running: false, library_rev: "z" });
    expect(s.fetchStatus).not.toHaveBeenCalled();
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });
});

describe("libraryFreshness ordering", () => {
  it("a reload asked for during a check still happens", async () => {
    const s = setup();
    s.setRev("b", true);
    const checking = s.f.check(); // sees the pass running, skips
    s.setRev("b");
    const reloading = s.f.reloadNow();
    await Promise.all([checking, reloading]);
    expect(s.loadItems).toHaveBeenCalledTimes(1);
  });
});
