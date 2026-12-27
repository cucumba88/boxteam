// What «Inicio» can show. Kept with the personal options (`home`).

/** The summary on top, then the rows of posters. */
export const HOME_CARDS = ["since", "downloads", "requests"] as const;
export const HOME_ROWS = ["followed", "recent", "foryou", "released", "lists", "list"] as const;
export type HomeBlock = (typeof HOME_CARDS)[number] | (typeof HOME_ROWS)[number];

/** They come from a request server. */
export const GROUP_BLOCKS: HomeBlock[] = ["requests", "lists", "list"];

const ALL: HomeBlock[] = [...HOME_CARDS, ...HOME_ROWS];

export interface HomePrefs {
  /** Every block, in order; cards and rows never mix on the page. */
  blocks: { id: HomeBlock; on: boolean }[];
  /** «Una lista tuya»: which one. */
  list: { account: number; id: number } | null;
}

export const DEFAULT_HOME: HomePrefs = {
  blocks: ALL.map((id) => ({ id, on: !["released", "lists", "list"].includes(id) })),
  list: null,
};

/** What was stored, without anything this version doesn't know and with what
 *  a later version added. */
export function homeOf(raw: unknown): HomePrefs {
  const stored = (raw && typeof raw === "object" ? raw : {}) as { blocks?: unknown; list?: unknown };
  const blocks: HomePrefs["blocks"] = [];
  for (const entry of Array.isArray(stored.blocks) ? (stored.blocks as unknown[]) : []) {
    const { id, on } = (entry ?? {}) as { id?: unknown; on?: unknown };
    const known = ALL.find((block) => block === id);
    if (known && !blocks.some((block) => block.id === known)) blocks.push({ id: known, on: on === true });
  }
  const missing = DEFAULT_HOME.blocks.filter(({ id }) => !blocks.some((block) => block.id === id));
  const list = (stored.list ?? {}) as { account?: unknown; id?: unknown };
  return {
    blocks: [...blocks, ...missing],
    list: typeof list.account === "number" && typeof list.id === "number" ? { account: list.account, id: list.id } : null,
  };
}

/** One place up or down among the `group` ones. */
export function moveBlock(blocks: HomePrefs["blocks"], group: readonly HomeBlock[], id: HomeBlock, by: 1 | -1): HomePrefs["blocks"] {
  const inGroup = blocks.filter((block) => group.includes(block.id));
  const from = inGroup.find((block) => block.id === id);
  const to = from && inGroup[inGroup.indexOf(from) + by];
  if (!to) return blocks;
  return blocks.map((block) => (block === from ? to : block === to ? from : block));
}
