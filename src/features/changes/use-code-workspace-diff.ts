import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  getCommandErrorMessage,
  isCommandError,
} from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import type { WorkspaceDiffTab } from "../../shared/workspace/diff-viewer";
import { mapPool } from "../../shared/workspace/map-pool";
import type {
  MultiDiffFileState,
  MultiDiffViewMode,
  MultiDiffViewState,
} from "../../shared/workspace/multi-diff-types";
import { isTransientWorkspaceCapacityError } from "../../shared/workspace/use-active-file-refresh";
import {
  type WorkspaceChangedFile,
  type WorkspaceCommitChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceDiffContent,
  readProjectWorktreeDiff,
} from "../../shared/workspace/workspace-commands";
import {
  type CachedWorkspaceDiffSnapshot,
  type CodeDiffTabState,
  beginCachedWorkspaceDiffOperation,
  clearCachedWorkspaceDiffSnapshot,
  getCachedWorkspaceDiffSnapshot,
  updateCachedWorkspaceDiffSnapshotIfGeneration,
  workspaceDataKey,
} from "./changes-workspace-cache";

export type { MultiDiffFileState, MultiDiffViewState };

export interface UseCodeWorkspaceDiffResult {
  diffTab: WorkspaceDiffTab | null;
  multiDiff: MultiDiffViewState | null;
  openChange: (file: WorkspaceChangedFile) => void;
  openCommittedChange: (
    commitHash: string,
    file: WorkspaceCommitChangedFile,
  ) => void;
  openCommitChanges: (
    commit: WorkspaceCommitRecord,
    mode: MultiDiffViewMode,
  ) => void;
  clear: () => void;
}

interface DiffHookState {
  scopeKey: string | null;
  diffTab: CodeDiffTabState | null;
  multiDiff: MultiDiffViewState | null;
}

interface DiffFetchContext {
  projectId: number;
  workspacePath: string;
  scopeKey: string;
  translateRef: { current: TFunction };
  syncStateToScope: (
    scopeKey: string,
    snapshot: CachedWorkspaceDiffSnapshot,
  ) => void;
}

/** 多文件 diff 有界并发上限。 */
const MULTI_DIFF_CONCURRENCY = 5;

/** 显式比较两份 diff 正文各字段是否完全一致，用于静默复检避免无谓重渲染。 */
export function areDiffContentsEqual(
  a: WorkspaceDiffContent | null,
  b: WorkspaceDiffContent | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.filePath === b.filePath &&
    a.oldPath === b.oldPath &&
    a.kind === b.kind &&
    a.language === b.language &&
    a.originalContent === b.originalContent &&
    a.modifiedContent === b.modifiedContent &&
    a.isBinary === b.isBinary &&
    a.isTooLarge === b.isTooLarge &&
    a.previewKind === b.previewKind &&
    a.originalPreviewBytesBase64 === b.originalPreviewBytesBase64 &&
    a.modifiedPreviewBytesBase64 === b.modifiedPreviewBytesBase64
  );
}

function readScopeDiffState(
  projectId: number,
  workspacePath: string | null,
  scopeKey: string | null,
): DiffHookState {
  const snapshot = getCachedWorkspaceDiffSnapshot(projectId, workspacePath);
  return {
    scopeKey,
    diffTab: snapshot?.diffTab ?? null,
    multiDiff: snapshot?.multiDiff ?? null,
  };
}

function commitSnapshotIfGeneration(
  ctx: DiffFetchContext,
  generation: number,
  updater: (
    current: CachedWorkspaceDiffSnapshot,
  ) => CachedWorkspaceDiffSnapshot | null,
): void {
  const updated = updateCachedWorkspaceDiffSnapshotIfGeneration(
    ctx.projectId,
    ctx.workspacePath,
    generation,
    updater,
  );
  if (updated) {
    ctx.syncStateToScope(ctx.scopeKey, updated);
  }
}

function fetchMultiDiffFiles(
  ctx: DiffFetchContext,
  commitHash: string,
  filesToFetch: ReadonlyArray<{ filePath: string }>,
  generation: number,
): void {
  if (filesToFetch.length === 0) return;

  const patchEntry = (filePath: string, patch: Partial<MultiDiffFileState>) => {
    commitSnapshotIfGeneration(ctx, generation, (current) => {
      if (current.multiDiff?.commitHash !== commitHash) {
        return null;
      }
      return {
        ...current,
        multiDiff: {
          ...current.multiDiff,
          files: current.multiDiff.files.map((entry) =>
            entry.filePath === filePath ? { ...entry, ...patch } : entry,
          ),
        },
      };
    });
  };

  void mapPool(filesToFetch, MULTI_DIFF_CONCURRENCY, async (file) => {
    try {
      const diff = await readProjectWorktreeDiff({
        commitHash,
        filePath: file.filePath,
        projectId: ctx.projectId,
        workspacePath: ctx.workspacePath,
      });
      patchEntry(file.filePath, { diff, errorMessage: null, isLoading: false });
    } catch (error: unknown) {
      patchEntry(file.filePath, {
        errorMessage: getCommandErrorMessage(error, ctx.translateRef.current),
        isLoading: false,
      });
    }
  });
}

function resolveSingleDiffFailure(
  current: CachedWorkspaceDiffSnapshot,
  tab: CodeDiffTabState,
  error: unknown,
  ctx: DiffFetchContext,
  silentRevalidate: boolean,
): CachedWorkspaceDiffSnapshot | null {
  if (silentRevalidate && tab.commitHash == null) {
    if (isCommandError(error) && error.reason === "fileNoUncommittedChanges") {
      return { ...current, diffTab: null, multiDiff: null };
    }
    if (isTransientWorkspaceCapacityError(error) && tab.diff != null) {
      if (!tab.isLoading && tab.errorMessage == null) {
        return null;
      }
      return {
        ...current,
        diffTab: { ...tab, errorMessage: null, isLoading: false },
      };
    }
  }
  return {
    ...current,
    diffTab: {
      ...tab,
      diff: null,
      errorMessage: getCommandErrorMessage(error, ctx.translateRef.current),
      isLoading: false,
    },
  };
}

function fetchSingleFileDiff(
  ctx: DiffFetchContext,
  filePath: string,
  commitHash: string | null,
  generation: number,
  silentRevalidate: boolean,
): void {
  const input =
    commitHash != null
      ? {
          commitHash,
          filePath,
          projectId: ctx.projectId,
          workspacePath: ctx.workspacePath,
        }
      : {
          projectId: ctx.projectId,
          workspacePath: ctx.workspacePath,
          filePath,
        };

  const matchesTab = (tab: CodeDiffTabState | null): tab is CodeDiffTabState =>
    tab != null && tab.filePath === filePath && tab.commitHash === commitHash;

  void readProjectWorktreeDiff(input)
    .then((diff) => {
      commitSnapshotIfGeneration(ctx, generation, (current) => {
        if (!matchesTab(current.diffTab)) return null;
        const tab = current.diffTab;
        if (silentRevalidate) {
          const isSame =
            tab.diff != null && areDiffContentsEqual(tab.diff, diff);
          if (isSame && !tab.isLoading && tab.errorMessage == null) {
            return null;
          }
          return {
            ...current,
            diffTab: {
              ...tab,
              diff: isSame ? tab.diff : diff,
              errorMessage: null,
              isLoading: false,
            },
          };
        }
        return {
          ...current,
          diffTab: { ...tab, diff, errorMessage: null, isLoading: false },
        };
      });
    })
    .catch((error: unknown) => {
      commitSnapshotIfGeneration(ctx, generation, (current) => {
        if (!matchesTab(current.diffTab)) return null;
        return resolveSingleDiffFailure(
          current,
          current.diffTab,
          error,
          ctx,
          silentRevalidate,
        );
      });
    });
}

/**
 * 变更页 diff 取数与持久化：单文件与提交级多文件视图（变更详情 / 变更摘要）互斥。
 * 状态按 (projectId, workspacePath) 缓存在 changes-workspace-cache，重挂载首帧即恢复；
 * 未提交单文件在重挂载时后台静默复检，已提交与多文件视图已完成时零 IPC 复用。
 */
export function useCodeWorkspaceDiff(
  projectId: number,
  workspacePath: string | null,
): UseCodeWorkspaceDiffResult {
  const { t } = useI18n();
  const translateRef = useRef(t);
  useEffect(() => {
    translateRef.current = t;
  }, [t]);

  const scopeKey = workspacePath
    ? workspaceDataKey(projectId, workspacePath)
    : null;
  const [state, setState] = useState<DiffHookState>(() =>
    readScopeDiffState(projectId, workspacePath, scopeKey),
  );

  if (state.scopeKey !== scopeKey) {
    setState(readScopeDiffState(projectId, workspacePath, scopeKey));
  }

  const activeState =
    state.scopeKey === scopeKey
      ? state
      : readScopeDiffState(projectId, workspacePath, scopeKey);

  const syncStateToScope = useCallback(
    (targetScopeKey: string, snapshot: CachedWorkspaceDiffSnapshot) => {
      setState((current) =>
        current.scopeKey === targetScopeKey
          ? {
              scopeKey: targetScopeKey,
              diffTab: snapshot.diffTab,
              multiDiff: snapshot.multiDiff,
            }
          : current,
      );
    },
    [],
  );

  useEffect(() => {
    if (!workspacePath) return;
    const ctx: DiffFetchContext = {
      projectId,
      workspacePath,
      scopeKey: workspaceDataKey(projectId, workspacePath),
      translateRef,
      syncStateToScope,
    };
    const snapshot = getCachedWorkspaceDiffSnapshot(projectId, workspacePath);
    if (!snapshot) return;

    if (snapshot.diffTab) {
      const tab = snapshot.diffTab;
      if (tab.commitHash == null) {
        const { generation } = beginCachedWorkspaceDiffOperation(
          projectId,
          workspacePath,
        );
        fetchSingleFileDiff(ctx, tab.filePath, null, generation, true);
        return;
      }

      if (!tab.isLoading && tab.diff != null && tab.errorMessage == null) {
        return;
      }

      const nextSnapshot = beginCachedWorkspaceDiffOperation(
        projectId,
        workspacePath,
        {
          diffTab: { ...tab, errorMessage: null, isLoading: true },
          multiDiff: null,
        },
      );
      if (!tab.isLoading || tab.errorMessage != null) {
        void Promise.resolve().then(() => {
          const latest = getCachedWorkspaceDiffSnapshot(
            projectId,
            workspacePath,
          );
          if (latest && latest.generation === nextSnapshot.generation) {
            syncStateToScope(ctx.scopeKey, latest);
          }
        });
      }
      fetchSingleFileDiff(
        ctx,
        tab.filePath,
        tab.commitHash,
        nextSnapshot.generation,
        false,
      );
      return;
    }

    if (snapshot.multiDiff) {
      const pendingFiles = snapshot.multiDiff.files.filter((e) => e.isLoading);
      if (pendingFiles.length === 0) return;
      const { generation } = beginCachedWorkspaceDiffOperation(
        projectId,
        workspacePath,
      );
      fetchMultiDiffFiles(
        ctx,
        snapshot.multiDiff.commitHash,
        pendingFiles,
        generation,
      );
    }
  }, [projectId, syncStateToScope, workspacePath]);

  const openSingleChange = useCallback(
    (
      file: { fileName: string; filePath: string },
      commitHash: string | null,
    ) => {
      if (!workspacePath) return;
      const ctx: DiffFetchContext = {
        projectId,
        workspacePath,
        scopeKey: workspaceDataKey(projectId, workspacePath),
        translateRef,
        syncStateToScope,
      };
      const currentTab = getCachedWorkspaceDiffSnapshot(
        projectId,
        workspacePath,
      )?.diffTab;
      const nextTab: CodeDiffTabState = {
        commitHash,
        diff:
          currentTab?.filePath === file.filePath &&
          currentTab.commitHash === commitHash
            ? currentTab.diff
            : null,
        errorMessage: null,
        fileName: file.fileName,
        filePath: file.filePath,
        isLoading: true,
      };
      const snapshot = beginCachedWorkspaceDiffOperation(
        projectId,
        workspacePath,
        { diffTab: nextTab, multiDiff: null },
      );
      setState({
        scopeKey: ctx.scopeKey,
        diffTab: snapshot.diffTab,
        multiDiff: null,
      });
      fetchSingleFileDiff(
        ctx,
        file.filePath,
        commitHash,
        snapshot.generation,
        false,
      );
    },
    [projectId, syncStateToScope, workspacePath],
  );

  const openChange = useCallback(
    (file: WorkspaceChangedFile) => openSingleChange(file, null),
    [openSingleChange],
  );

  const openCommittedChange = useCallback(
    (commitHash: string, file: WorkspaceCommitChangedFile) =>
      openSingleChange(file, commitHash),
    [openSingleChange],
  );

  const openCommitChanges = useCallback(
    (commit: WorkspaceCommitRecord, mode: MultiDiffViewMode) => {
      if (!workspacePath) return;
      const ctx: DiffFetchContext = {
        projectId,
        workspacePath,
        scopeKey: workspaceDataKey(projectId, workspacePath),
        translateRef,
        syncStateToScope,
      };
      const nextMultiDiff: MultiDiffViewState = {
        commitHash: commit.hash,
        mode,
        files: commit.files.map((file) => ({
          fileName: file.fileName,
          filePath: file.filePath,
          status: file.status,
          kind: file.kind,
          diff: null,
          isLoading: true,
          errorMessage: null,
        })),
      };
      const snapshot = beginCachedWorkspaceDiffOperation(
        projectId,
        workspacePath,
        { diffTab: null, multiDiff: nextMultiDiff },
      );
      setState({
        scopeKey: ctx.scopeKey,
        diffTab: null,
        multiDiff: snapshot.multiDiff,
      });
      fetchMultiDiffFiles(ctx, commit.hash, commit.files, snapshot.generation);
    },
    [projectId, syncStateToScope, workspacePath],
  );

  const clear = useCallback(() => {
    clearCachedWorkspaceDiffSnapshot(projectId, workspacePath);
    setState({ scopeKey, diffTab: null, multiDiff: null });
  }, [projectId, scopeKey, workspacePath]);

  return {
    diffTab: activeState.diffTab,
    multiDiff: activeState.multiDiff,
    openChange,
    openCommittedChange,
    openCommitChanges,
    clear,
  };
}
