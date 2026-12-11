import { describe, expect, it } from "vitest";
import {
  applyOrder,
  moveBlock,
  moveTo,
  pendingUploads,
  queueBlocks,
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

describe("queue blocks (queue mode)", () => {
  const ep = (id: number, show: string): UploadItem => ({ ...up(id, "queued"), series_key: show });
  const pending = [ep(1, "tmdb:7"), ep(2, "tmdb:7"), up(3, "queued"), ep(4, "tmdb:9"), ep(5, "tmdb:9"), up(6, "queued")];

  it("groups a show's consecutive episodes and leaves the rest alone", () => {
    const blocks = queueBlocks(pending);
    expect(blocks.map((b) => b.items.map((u) => u.id))).toEqual([[1, 2], [3], [4, 5], [6]]);
  });

  it("never merges two separate uploads without a show", () => {
    expect(queueBlocks([up(1, "queued"), up(2, "queued")])).toHaveLength(2);
  });

  it("moves a whole show", () => {
    const blocks = queueBlocks(pending);
    expect(moveBlock(blocks, "series:tmdb:9", 0)).toEqual([4, 5, 1, 2, 3, 6]);
    expect(moveBlock(blocks, "series:tmdb:7", 1)).toEqual([3, 1, 2, 4, 5, 6]);
    expect(moveBlock(blocks, "series:tmdb:7", 99)).toEqual([3, 4, 5, 6, 1, 2]);
  });

  it("keeps the order for an unknown block", () => {
    expect(moveBlock(queueBlocks(pending), "id:42", 0)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
