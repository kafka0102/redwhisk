import { useEffect } from "react";

import {
  applyMultiDiffBatch,
  loadMultiDiffPatch,
  runBatchedMultiDiffLoad,
} from "../../../shared/workspace/multi-diff-batch-loader";
import {
  bumpMultiDiffGeneration,
  isCurrentMultiDiffGeneration,
} from "./session-workspace-cache-store";
import type { SessionCacheUpdater } from "./session-workspace-cache-types";
import {
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
} from "./session-workspace-commands";
import {
  isSingleFileChangeTab,
  type SessionWorkspaceChangeTab,
  type SessionWorkspaceFileTab,
  type SessionWorkspaceMultiDiffChangeTab,
  type SessionWorkspaceSingleFileChangeTab,
  type SessionWorkspaceTabKind,
} from "./session-workspace-types";

export interface UseSessionWorkspacePayloadRehydrateInput {
  projectId: number;
  sessionId: number | null;
  isWorkspaceVisible: boolean;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  fileTab: SessionWorkspaceFileTab | null;
  changeTab: SessionWorkspaceChangeTab | null;
  createGuardedSessionUpdater: (targetSessionId: number) => SessionCacheUpdater;
  translateError: (error: unknown) => string;
  multiDiffConcurrency: number;
}

function isFileTargetActive(
  currentFileTab: SessionWorkspaceFileTab | null,
  targetPath: string,
): currentFileTab is SessionWorkspaceFileTab {
  return (
    currentFileTab?.filePath === targetPath &&
    currentFileTab.isLoading &&
    !currentFileTab.needsRehydrate
  );
}

function isSingleChangeTargetActive(
  currentChangeTab: SessionWorkspaceChangeTab | null,
  targetPath: string,
  targetCommitHash: string | null,
): currentChangeTab is SessionWorkspaceSingleFileChangeTab {
  return (
    isSingleFileChangeTab(currentChangeTab) &&
    currentChangeTab.filePath === targetPath &&
    (currentChangeTab.commitHash ?? null) === targetCommitHash &&
    currentChangeTab.isLoading &&
    !currentChangeTab.needsRehydrate
  );
}

/**
 * 切回已裁剪工作区 Tab 时按保留路径静默重读重正文或 diff，并清除 needsRehydrate 标记。
 */
export function useSessionWorkspacePayloadRehydrate({
  projectId,
  sessionId,
  isWorkspaceVisible,
  activeWorkspaceTab,
  fileTab,
  changeTab,
  createGuardedSessionUpdater,
  translateError,
  multiDiffConcurrency,
}: UseSessionWorkspacePayloadRehydrateInput): void {
  useEffect(() => {
    if (!isWorkspaceVisible || sessionId == null) {
      return;
    }

    const requestSessionId = sessionId;
    const guardedUpdate = createGuardedSessionUpdater(requestSessionId);

    if (activeWorkspaceTab === "file") {
      if (fileTab?.needsRehydrate !== true || fileTab.isLoading) {
        return;
      }
      const targetPath = fileTab.filePath;
      guardedUpdate(requestSessionId, (cache) => {
        const currentTab = cache.fileTab as SessionWorkspaceFileTab;
        return {
          ...cache,
          fileTab: {
            ...currentTab,
            isLoading: true,
            errorMessage: null,
            needsRehydrate: undefined,
          },
        };
      });

      void readProjectWorktreeFile({
        projectId,
        sessionId: requestSessionId,
        filePath: targetPath,
      }).then(
        (content) => {
          guardedUpdate(requestSessionId, (cache) =>
            isFileTargetActive(cache.fileTab, targetPath)
              ? {
                  ...cache,
                  fileTab: {
                    ...cache.fileTab,
                    content,
                    isLoading: false,
                    errorMessage: null,
                  },
                }
              : cache,
          );
        },
        (error: unknown) => {
          guardedUpdate(requestSessionId, (cache) =>
            isFileTargetActive(cache.fileTab, targetPath)
              ? {
                  ...cache,
                  fileTab: {
                    ...cache.fileTab,
                    isLoading: false,
                    errorMessage: translateError(error),
                  },
                }
              : cache,
          );
        },
      );
      return;
    }

    if (
      activeWorkspaceTab !== "changes" ||
      changeTab?.needsRehydrate !== true
    ) {
      return;
    }

    if (isSingleFileChangeTab(changeTab)) {
      if (changeTab.isLoading) {
        return;
      }
      const targetPath = changeTab.filePath;
      const targetCommitHash = changeTab.commitHash ?? null;
      guardedUpdate(requestSessionId, (cache) => {
        const currentTab =
          cache.changeTab as SessionWorkspaceSingleFileChangeTab;
        return {
          ...cache,
          changeTab: {
            ...currentTab,
            isLoading: true,
            errorMessage: null,
            needsRehydrate: undefined,
          },
        };
      });

      void readProjectWorktreeDiff({
        projectId,
        sessionId: requestSessionId,
        filePath: targetPath,
        ...(targetCommitHash != null ? { commitHash: targetCommitHash } : {}),
      }).then(
        (diff) => {
          guardedUpdate(requestSessionId, (cache) =>
            isSingleChangeTargetActive(
              cache.changeTab,
              targetPath,
              targetCommitHash,
            )
              ? {
                  ...cache,
                  changeTab: {
                    ...cache.changeTab,
                    diff,
                    isLoading: false,
                    errorMessage: null,
                  },
                }
              : cache,
          );
        },
        (error: unknown) => {
          guardedUpdate(requestSessionId, (cache) =>
            isSingleChangeTargetActive(
              cache.changeTab,
              targetPath,
              targetCommitHash,
            )
              ? {
                  ...cache,
                  changeTab: {
                    ...cache.changeTab,
                    isLoading: false,
                    errorMessage: translateError(error),
                  },
                }
              : cache,
          );
        },
      );
      return;
    }

    const targetCommitHash = changeTab.commitHash;
    const generation = bumpMultiDiffGeneration(requestSessionId);
    const targetFiles = changeTab.multiDiff.files;
    guardedUpdate(requestSessionId, (cache) => {
      const currentTab = cache.changeTab as SessionWorkspaceMultiDiffChangeTab;
      return {
        ...cache,
        changeTab: {
          ...currentTab,
          needsRehydrate: undefined,
          multiDiff: {
            ...currentTab.multiDiff,
            files: currentTab.multiDiff.files.map((file) => ({
              ...file,
              isLoading: true,
              errorMessage: null,
            })),
          },
        },
      };
    });

    const isCancelled = (): boolean =>
      !isCurrentMultiDiffGeneration(requestSessionId, generation);

    void runBatchedMultiDiffLoad({
      items: targetFiles,
      concurrency: multiDiffConcurrency,
      isCancelled,
      loadItem: (file) =>
        loadMultiDiffPatch(
          file.filePath,
          () =>
            readProjectWorktreeDiff({
              projectId,
              sessionId: requestSessionId,
              filePath: file.filePath,
              commitHash: targetCommitHash,
            }),
          translateError,
        ),
      onFlush: (batch) => {
        guardedUpdate(requestSessionId, (cache) => {
          // 同一 multiDiffGeneration 下 changeTab 必为当前 commitHash 的 multi 态
          const currentTab =
            cache.changeTab as SessionWorkspaceMultiDiffChangeTab;
          return {
            ...cache,
            changeTab: {
              ...currentTab,
              multiDiff: {
                ...currentTab.multiDiff,
                files: applyMultiDiffBatch(currentTab.multiDiff.files, batch),
              },
            },
          };
        });
      },
    });
  }, [
    activeWorkspaceTab,
    changeTab,
    createGuardedSessionUpdater,
    fileTab,
    isWorkspaceVisible,
    multiDiffConcurrency,
    projectId,
    sessionId,
    translateError,
  ]);
}
