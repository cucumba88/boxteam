import type { UploadItem } from "./types";

/** Uploads that haven't finished, in queue order: the ones the user can
 *  reorder, pause and resume. */
export function pendingUploads(uploads: UploadItem[]): UploadItem[] {
  return uploads.filter(
    (u) => u.status === "uploading" || u.status === "queued" || u.status === "paused",
  );
}

export function isFinished(u: UploadItem): boolean {
  return u.status === "done" || u.status === "error" || u.status === "cancelled";
}

/** Ids of `pending` with `id` moved to position `to` (clamped). Returns the
 *  same order when `id` isn't there. */
export function moveTo(pending: UploadItem[], id: number, to: number): number[] {
  const ids = pending.map((u) => u.id);
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const target = Math.max(0, Math.min(ids.length - 1, to));
  ids.splice(from, 1);
  ids.splice(target, 0, id);
  return ids;
}

export function sameOrder(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Apply a new order of the pending uploads to the full list the way the
 *  server does: they take the slots the pending items held, finished items
 *  keep their place. Used for an optimistic update before the server
 *  answers. */
export function applyOrder(uploads: UploadItem[], ids: number[]): UploadItem[] {
  const byId = new Map(uploads.map((u) => [u.id, u]));
  const queue = ids.map((id) => byId.get(id)).filter((u): u is UploadItem => !!u);
  let next = 0;
  return uploads.map((u) => (isFinished(u) ? u : (queue[next++] ?? u)));
}

/** 1-based place in line of each waiting upload (queued, in order, after
 *  the running ones). Running and paused uploads have no place. */
export function waitingPositions(pending: UploadItem[]): Map<number, number> {
  const out = new Map<number, number>();
  let n = 0;
  for (const u of pending) {
    if (u.status === "queued") out.set(u.id, ++n);
  }
  return out;
}

/** A run of the queue that moves as one: a show's episodes (queue mode keeps
 *  them together on the server) or a single upload. */
export interface QueueBlock {
  key: string;
  items: UploadItem[];
}

/** Split the pending uploads into blocks: consecutive episodes of the same
 *  show (same `series_key`) form one block, anything else is its own. */
export function queueBlocks(pending: UploadItem[]): QueueBlock[] {
  const blocks: QueueBlock[] = [];
  for (const u of pending) {
    const key = u.series_key ? `series:${u.series_key}` : `id:${u.id}`;
    const last = blocks[blocks.length - 1];
    if (u.series_key && last?.key === key) last.items.push(u);
    else blocks.push({ key, items: [u] });
  }
  return blocks;
}

/** Ids of every pending upload with block `key` moved to block position
 *  `to` (clamped). Returns the same order when `key` isn't there. */
export function moveBlock(blocks: QueueBlock[], key: string, to: number): number[] {
  const order = [...blocks];
  const from = order.findIndex((b) => b.key === key);
  if (from >= 0) {
    const target = Math.max(0, Math.min(order.length - 1, to));
    const [block] = order.splice(from, 1);
    order.splice(target, 0, block);
  }
  return order.flatMap((b) => b.items.map((u) => u.id));
}
