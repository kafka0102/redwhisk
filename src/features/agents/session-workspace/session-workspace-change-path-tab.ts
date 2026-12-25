import type {
  SessionCacheUpdater,
  SessionWorkspaceCache,
} from "./session-workspace-cache-types";
import {
  readProjectWorktreeDiff,
  type WorkspaceChangedFile,
} from "./session-workspace-commands";
import { openWorkspaceFileTab } from "./session-workspace-file-tab";
import {
  isSingleFileChangeTab,
  type SessionWorkspaceSingleFileChangeTab,
} from "./session-workspace-types";

export interface OpenWorkspaceChangePathTabOptions {
  projectId: number;
  sessionId: number;
  readSessionId?: number | null;
  filePath: string;
  updateSessionCache: SessionCacheUpdater;
  translateError: (error: unknown) => string;
}

function fileNameFromWorkspacePath(filePath: string): string {
  const segments = filePath.split("/").filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? filePath;
}

function buildFallbackChangedFile(filePath: string): WorkspaceChangedFile {
  return {
    filePath,
    oldPath: null,
    fileName: fileNameFromWorkspacePath(filePath),
    kind: "modified",
    status: "M",
    additions: 0,
    deletions: 0,
    isBinary: false,
    contentHash: "",
    metadataSignature: "",
  };
}

function isMatchingUncommittedFileTab(
  changeTab: SessionWorkspaceCache["changeTab"],
  filePath: string,
): changeTab is SessionWorkspaceSingleFileChangeTab {
  return (
    isSingleFileChangeTab(changeTab) &&
    changeTab.filePath === filePath &&
    changeTab.commitHash == null
  );
}

/** 按工作区相对路径打开未提交单文件 Diff Tab；写宿主 `sessionId` 缓存桶，读盘走 `readSessionId ?? sessionId` 且 `<= 0` 不发 IPC。 */
export async function openWorkspaceChangePathTab({
  projectId,
  sessionId,
  readSessionId,
  filePath,
  updateSessionCache,
  translateError,
}: OpenWorkspaceChangePathTabOptions): Promise<void> {
  const effectiveReadSessionId = readSessionId ?? sessionId;
  if (effectiveReadSessionId <= 0) {
    return;
  }

  let shouldFetch = true;
  updateSessionCache(sessionId, (cache) => {
    const existing = isMatchingUncommittedFileTab(cache.changeTab, filePath)
      ? cache.changeTab
      : null;
    if (
      existing != null &&
      (existing.diff != null ||
        existing.isLoading ||
        existing.errorMessage != null)
    ) {
      shouldFetch = false;
      return cache.activeWorkspaceTab === "changes"
        ? cache
        : { ...cache, activeWorkspaceTab: "changes" };
    }

    const change =
      existing?.change ??
      cache.changes.find((item) => item.filePath === filePath) ??
      buildFallbackChangedFile(filePath);
    return {
      ...cache,
      activeWorkspaceTab: "changes",
      changeTab: {
        mode: "file",
        fileName: change.fileName,
        filePath: change.filePath,
        change,
        commitHash: null,
        diff: null,
        errorMessage: null,
        isLoading: true,
      },
    };
  });

  if (!shouldFetch) {
    return;
  }

  const patchMatchingTab = (
    patch: (
      tab: SessionWorkspaceSingleFileChangeTab,
    ) => SessionWorkspaceSingleFileChangeTab,
  ) => {
    updateSessionCache(sessionId, (cache) => ({
      ...cache,
      changeTab:
        isMatchingUncommittedFileTab(cache.changeTab, filePath) &&
        cache.changeTab.isLoading &&
        !cache.changeTab.needsRehydrate
          ? patch(cache.changeTab)
          : cache.changeTab,
    }));
  };

  try {
    const diff = await readProjectWorktreeDiff({
      projectId,
      sessionId: effectiveReadSessionId,
      filePath,
    });
    patchMatchingTab((tab) => ({
      ...tab,
      change: {
        ...tab.change,
        kind: diff.kind,
        oldPath: diff.oldPath,
        isBinary: diff.isBinary,
      },
      diff,
      errorMessage: null,
      isLoading: false,
    }));
  } catch (error) {
    patchMatchingTab((tab) => ({
      ...tab,
      errorMessage: translateError(error),
      isLoading: false,
    }));
  }
}

/** 构造带稳定身份的文件 / 单文件 Diff 路径打开器：写宿主缓存桶，读盘按 `readSessionId ?? sessionId` 解析项目并拦截 `<= 0`。 */
export function createWorkspacePathOpeners({
  resolveProjectId,
  updateSessionCache,
  translateError,
}: {
  resolveProjectId: (lookupSessionId: number) => number;
  updateSessionCache: SessionCacheUpdater;
  translateError: (error: unknown) => string;
}): {
  openFilePathForSession: (
    targetSessionId: number,
    filePath: string,
    readSessionId?: number | null,
  ) => void;
  openChangePathForSession: (
    targetSessionId: number,
    filePath: string,
    readSessionId?: number | null,
  ) => void;
} {
  const openWith =
    (openTab: typeof openWorkspaceFileTab) =>
    (
      sessionId: number,
      filePath: string,
      readSessionId?: number | null,
    ): void => {
      void openTab({
        projectId: resolveProjectId(readSessionId ?? sessionId),
        sessionId,
        readSessionId,
        filePath,
        updateSessionCache,
        translateError,
      });
    };
  return {
    openFilePathForSession: openWith(openWorkspaceFileTab),
    openChangePathForSession: openWith(openWorkspaceChangePathTab),
  };
}
