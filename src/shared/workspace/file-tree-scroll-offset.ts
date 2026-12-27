import type { TreeApi } from "react-arborist";

import { evictLruEntries, touchLruEntry } from "./lru-map";
import type { WorkspaceFileTreeNode } from "./workspace-commands";

const MAX_FILE_TREE_SCROLL_OFFSETS = 200;
const fileTreeScrollOffsetCache = new Map<string, number>();

export function readFileTreeScrollOffset(cacheKey: string): number {
  const offset = fileTreeScrollOffsetCache.get(cacheKey);
  if (offset === undefined) {
    return 0;
  }
  touchLruEntry(fileTreeScrollOffsetCache, cacheKey, offset);
  return offset;
}

export function writeFileTreeScrollOffset(
  cacheKey: string,
  offset: number,
): void {
  touchLruEntry(fileTreeScrollOffsetCache, cacheKey, offset);
  evictLruEntries(
    fileTreeScrollOffsetCache,
    MAX_FILE_TREE_SCROLL_OFFSETS,
    () => false,
  );
}

export function resetFileTreeScrollOffsetCacheForTests(): void {
  fileTreeScrollOffsetCache.clear();
}

export function restoreFileTreeScrollOffset(
  treeApi: TreeApi<WorkspaceFileTreeNode> | undefined,
  offset: number,
): boolean {
  if (offset <= 0) {
    return true;
  }
  const list = treeApi?.list.current;
  if (list == null) {
    return false;
  }
  list.scrollTo(offset);
  const listEl = treeApi?.listEl.current;
  if (listEl == null) {
    return true;
  }
  return listEl.scrollHeight - listEl.clientHeight >= offset - 1;
}
