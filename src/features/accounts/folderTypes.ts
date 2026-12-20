import { inferFolderType, type FolderTypeValue } from "../../utils/folderTypes";

/** Folder types of an extra account. Unlike the main one, nothing is assumed
 *  about its folders: there are no defaults and no name is dropped. */
export function readFolderTypes(raw: string): Record<string, FolderTypeValue> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, FolderTypeValue>)
      : {};
  } catch {
    return {};
  }
}

/** Adds the folders that aren't there yet and whose name says what they hold. */
export function withInferredTypes(raw: string, dirs: string[]): string {
  const types = { ...readFolderTypes(raw) };
  for (const dir of dirs) {
    const inferred = types[dir] ? "" : inferFolderType(dir);
    if (inferred) types[dir] = inferred;
  }
  return JSON.stringify(types);
}
