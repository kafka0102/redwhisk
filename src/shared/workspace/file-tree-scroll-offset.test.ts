import { describe, expect, it, vi } from "vitest";
import type { TreeApi } from "react-arborist";

import type { WorkspaceFileTreeNode } from "./workspace-commands";
import {
  readFileTreeScrollOffset,
  resetFileTreeScrollOffsetCacheForTests,
  restoreFileTreeScrollOffset,
  writeFileTreeScrollOffset,
} from "./file-tree-scroll-offset";

describe("file-tree-scroll-offset", () => {
  it("reads back the last written offset for a cache key", () => {
    resetFileTreeScrollOffsetCacheForTests();
    writeFileTreeScrollOffset("/repo", 240);
    writeFileTreeScrollOffset("/other", 80);

    expect(readFileTreeScrollOffset("/repo")).toBe(240);
    expect(readFileTreeScrollOffset("/other")).toBe(80);
    expect(readFileTreeScrollOffset("/missing")).toBe(0);
  });

  it("clears cached offsets in tests", () => {
    writeFileTreeScrollOffset("/repo", 240);
    resetFileTreeScrollOffsetCacheForTests();
    expect(readFileTreeScrollOffset("/repo")).toBe(0);
  });

  it("restores pixel offset through the arborist list api", () => {
    const scrollTo = vi.fn();
    const treeApi = {
      list: { current: { scrollTo } },
      listEl: { current: { scrollHeight: 1200, clientHeight: 400 } },
    } as unknown as TreeApi<WorkspaceFileTreeNode>;

    expect(restoreFileTreeScrollOffset(treeApi, 360)).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith(360);
  });

  it("keeps restore pending when the list is not ready or too short", () => {
    expect(restoreFileTreeScrollOffset(undefined, 120)).toBe(false);

    const shortTreeApi = {
      list: { current: { scrollTo: vi.fn() } },
      listEl: { current: { scrollHeight: 200, clientHeight: 180 } },
    } as unknown as TreeApi<WorkspaceFileTreeNode>;
    expect(restoreFileTreeScrollOffset(shortTreeApi, 120)).toBe(false);

    const readyWithoutListEl = {
      list: { current: { scrollTo: vi.fn() } },
      listEl: { current: null },
    } as unknown as TreeApi<WorkspaceFileTreeNode>;
    expect(restoreFileTreeScrollOffset(readyWithoutListEl, 120)).toBe(true);
    expect(restoreFileTreeScrollOffset(readyWithoutListEl, 0)).toBe(true);
  });

  it("caps cached offsets at 200 and refreshes LRU order on read and write hits", () => {
    resetFileTreeScrollOffsetCacheForTests();
    for (let index = 1; index <= 200; index += 1) {
      writeFileTreeScrollOffset(`/repo-${index}`, index);
    }

    // Read hit refreshes /repo-1 so /repo-2 becomes oldest
    expect(readFileTreeScrollOffset("/repo-1")).toBe(1);
    writeFileTreeScrollOffset("/repo-201", 201);
    expect(readFileTreeScrollOffset("/repo-1")).toBe(1);
    expect(readFileTreeScrollOffset("/repo-2")).toBe(0);

    // Write hit refreshes /repo-3 so /repo-4 becomes oldest
    writeFileTreeScrollOffset("/repo-3", 333);
    writeFileTreeScrollOffset("/repo-202", 202);
    expect(readFileTreeScrollOffset("/repo-3")).toBe(333);
    expect(readFileTreeScrollOffset("/repo-4")).toBe(0);
    expect(readFileTreeScrollOffset("/repo-202")).toBe(202);
  });
});
