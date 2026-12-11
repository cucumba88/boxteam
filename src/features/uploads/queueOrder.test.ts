import { describe, expect, it } from "vitest";
import {
  applyOrder,
  moveTo,
  pendingUploads,
  sameOrder,
  waitingPositions,
} from "./queueOrder";
import type { UploadItem } from "./types";

function up(id: number, status: UploadItem["status"]): UploadItem {
  return {
    id,
    status,
    local_path: `/l/${id}.mkv`,
    ftp_dest_path: "/f",
    filename: `${id}.mkv`,
    bytes_total: 100,
    bytes_done: 0,
  };
}

const list = [
  up(1, "done"),
  up(2, "uploading"),
  up(3, "queued"),
  up(4, "error"),
  up(5, "paused"),
  up(6, "queued"),
];

describe("pendingUploads", () => {
  it("keeps running, waiting and paused uploads in queue order", () => {
    expect(pendingUploads(list).map((u) => u.id)).toEqual([2, 3, 5, 6]);
  });
});

describe("moveTo", () => {
  const pending = pendingUploads(list);
  it("moves to the front, the back and one step", () => {
    expect(moveTo(pending, 6, 0)).toEqual([6, 2, 3, 5]);
    expect(moveTo(pending, 2, 99)).toEqual([3, 5, 6, 2]);
    expect(moveTo(pending, 3, 2)).toEqual([2, 5, 3, 6]);
    expect(moveTo(pending, 3, 0)).toEqual([3, 2, 5, 6]);
  });
  it("clamps and ignores unknown ids", () => {
    expect(moveTo(pending, 5, -4)).toEqual([5, 2, 3, 6]);
    expect(moveTo(pending, 42, 0)).toEqual([2, 3, 5, 6]);
  });
  it("leaves the order alone when moved onto itself", () => {
    expect(sameOrder(moveTo(pending, 3, 1), [2, 3, 5, 6])).toBe(true);
  });
});

describe("applyOrder", () => {
  it("reorders pending uploads in their slots and keeps history in place", () => {
    const next = applyOrder(list, [6, 5, 3, 2]);
    expect(next.map((u) => u.id)).toEqual([1, 6, 5, 4, 3, 2]);
    expect(next[0].status).toBe("done");
    expect(next[3].status).toBe("error");
  });
  it("is what the server does for an untouched queue", () => {
    expect(applyOrder(list, [2, 3, 5, 6])).toEqual(list);
  });
});

describe("waitingPositions", () => {
  it("numbers only the waiting ones, in order", () => {
    const pos = waitingPositions(pendingUploads(list));
    expect([...pos.entries()]).toEqual([
      [3, 1],
      [6, 2],
    ]);
  });
});

describe("sameOrder", () => {
  it("compares element by element", () => {
    expect(sameOrder([1, 2], [1, 2])).toBe(true);
    expect(sameOrder([1, 2], [2, 1])).toBe(false);
    expect(sameOrder([1], [1, 2])).toBe(false);
  });
});
