export interface OpenList {
  accountId: number;
  id: number;
}

/** The list last open, to come back to it after opening one of its titles.
 *  Setting it before going to «Listas» opens that one. */
export const lastList: { open: OpenList | null } = { open: null };
