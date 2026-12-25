import type { SessionWorkspaceCache } from "./session-workspace-cache-types";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
} from "./session-workspace-types";

export interface TrimHeavyPayloadsResult {
  cache: SessionWorkspaceCache;
  trimmedMultiDiff: boolean;
}

function trimFileTab(
  fileTab: SessionWorkspaceFileTab | null,
): SessionWorkspaceFileTab | null {
  if (fileTab === null || (fileTab.content === null && !fileTab.isLoading)) {
    return fileTab;
  }
  return {
    ...fileTab,
    content: null,
    isLoading: false,
    needsRehydrate: true,
  };
}

function trimChangeTab(changeTab: SessionWorkspaceChangeTab | null): {
  changeTab: SessionWorkspaceChangeTab | null;
  trimmedMultiDiff: boolean;
} {
  if (changeTab === null) {
    return { changeTab, trimmedMultiDiff: false };
  }
  if (changeTab.mode === "file") {
    if (changeTab.diff === null && !changeTab.isLoading) {
      return { changeTab, trimmedMultiDiff: false };
    }
    return {
      changeTab: {
        ...changeTab,
        diff: null,
        isLoading: false,
        needsRehydrate: true,
      },
      trimmedMultiDiff: false,
    };
  }

  const hasHeavyFile = changeTab.multiDiff.files.some(
    (file) => file.diff !== null || file.isLoading,
  );
  if (!hasHeavyFile) {
    return { changeTab, trimmedMultiDiff: false };
  }
  return {
    changeTab: {
      ...changeTab,
      needsRehydrate: true,
      multiDiff: {
        ...changeTab.multiDiff,
        files: changeTab.multiDiff.files.map((file) => ({
          ...file,
          diff: null,
          isLoading: false,
          errorMessage: null,
        })),
      },
    },
    trimmedMultiDiff: true,
  };
}

/** 释放单个工作区缓存槽位中的大文件正文与 diff 载荷，保留路径与轻量 UI 元信息。 */
export function trimHeavySessionWorkspacePayloads(
  cache: SessionWorkspaceCache,
): TrimHeavyPayloadsResult {
  const nextFileTab = trimFileTab(cache.fileTab);
  const { changeTab: nextChangeTab, trimmedMultiDiff } = trimChangeTab(
    cache.changeTab,
  );
  if (nextFileTab === cache.fileTab && nextChangeTab === cache.changeTab) {
    return { cache, trimmedMultiDiff: false };
  }
  return {
    cache: {
      ...cache,
      fileTab: nextFileTab,
      changeTab: nextChangeTab,
    },
    trimmedMultiDiff,
  };
}
