import { useCallback, useEffect, useRef, useState } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { DiffViewer } from "../../shared/workspace/diff-viewer";
import { MultiDiffViewer } from "../../shared/workspace/multi-diff-viewer";
import {
  DEFAULT_SIDEBAR_WIDTH,
  useWorkspaceShell,
} from "../../shared/workspace/use-workspace-shell";
import { WorkspaceShell } from "../../shared/workspace/workspace-shell";
import type { CodeWorkspaceRoot } from "../../shared/workspace/workspace-commands";
import { ChangesBranchMoreMenu } from "./changes-branch-more-menu";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import { CodeWorkspaceChangesView } from "./code-workspace-changes-view";
import {
  EMPTY_EXPANDED_COMMITS,
  acquireActiveChangesWorkspaceScope,
  changesWorkspaceCache,
  clearCachedWorkspaceExpandedCommits,
  getCachedWorkspaceExpandedCommits,
  setCachedWorkspaceExpandedCommits,
  workspaceDataKey,
  writeChangesWorkspaceState,
} from "./changes-workspace-cache";
import { useChangesConflictResolution } from "./use-changes-conflict-resolution";
import { useCodeWorkspaceDiff } from "./use-code-workspace-diff";

export interface ChangedSourceFileOpenRequest {
  filePath: string;
  workspacePath: string;
}

interface ChangesActivityProps {
  projectId: number;
  roots: CodeWorkspaceRoot[];
  onOpenChangedSourceFile?: (request: ChangedSourceFileOpenRequest) => void;
  onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  branchPrefix?: string;
  branchPrefixDotColor?: string;
  onBackToProjectList?: () => void;
}

/**
 * 「变更」Activity：变更面板 + diff 查看器。分支选择、侧栏宽度、折叠态、
 * 右侧 diff / multiDiff 与提交时间轴展开态持久化在 changes-workspace-cache
 * （仅 changes 侧，与「代码」Activity 完全独立；详见 ADR-0071）。
 * root 切换时经 onRootChange 清空当前根的 diff 与提交展开态。
 */
export function ChangesActivity({
  onOpenAgentSession,
  onOpenChangedSourceFile,
  projectId,
  roots,
  branchPrefix,
  branchPrefixDotColor,
  onBackToProjectList,
}: ChangesActivityProps) {
  const { messages } = useI18n();
  const cached = changesWorkspaceCache.get(projectId);
  const [uncommittedExpanded, setUncommittedExpanded] = useState(
    () => cached?.uncommittedChangesExpanded ?? true,
  );
  const [committedExpanded, setCommittedExpanded] = useState(
    () => cached?.committedChangesExpanded ?? true,
  );
  // 拉取/推送成功后递增，驱动变更面板立即重拉未提交 + 已提交历史。
  const [changesRefreshTick, setChangesRefreshTick] = useState(0);
  const handleRemoteSuccess = useCallback(() => {
    setChangesRefreshTick((current) => current + 1);
  }, []);

  const { requestConflictResolution, conflictDialogs } =
    useChangesConflictResolution({
      projectId,
      onOpenAgentSession,
    });

  const handleConflict = useCallback(
    (context: ChangesConflictContext) => {
      handleRemoteSuccess();
      void requestConflictResolution(context);
    },
    [handleRemoteSuccess, requestConflictResolution],
  );

  // shell 与 diff / expandedCommits 互相依赖（onRootChange 要清理后两者，后两者依赖
  // shell 的 workspacePath）：用 ref 桥接 onRootChange，在 effect 回填引用。
  const rootChangeClearRef = useRef<(() => void) | null>(null);
  const shell = useWorkspaceShell({
    projectId,
    initialRoots: roots,
    initialSelectedRootPath: cached?.selectedRootPath ?? null,
    initialSidebarWidth: cached?.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
    onRootChange: () => rootChangeClearRef.current?.(),
  });
  const currentWorkspacePath = shell.selectedRootWorkspacePath;
  const diff = useCodeWorkspaceDiff(projectId, currentWorkspacePath);

  useEffect(
    () => acquireActiveChangesWorkspaceScope(projectId, currentWorkspacePath),
    [currentWorkspacePath, projectId],
  );

  const commitScopeKey = currentWorkspacePath
    ? workspaceDataKey(projectId, currentWorkspacePath)
    : null;
  const [expandedCommitsState, setExpandedCommitsState] = useState<{
    scopeKey: string | null;
    hashes: ReadonlySet<string>;
  }>(() => ({
    scopeKey: commitScopeKey,
    hashes: getCachedWorkspaceExpandedCommits(projectId, currentWorkspacePath),
  }));

  if (expandedCommitsState.scopeKey !== commitScopeKey) {
    setExpandedCommitsState({
      scopeKey: commitScopeKey,
      hashes: getCachedWorkspaceExpandedCommits(
        projectId,
        currentWorkspacePath,
      ),
    });
  }

  const expandedCommitHashes =
    expandedCommitsState.scopeKey === commitScopeKey
      ? expandedCommitsState.hashes
      : getCachedWorkspaceExpandedCommits(projectId, currentWorkspacePath);

  const toggleCommitExpanded = useCallback(
    (hash: string) => {
      if (!currentWorkspacePath || !commitScopeKey) {
        return;
      }
      const base = getCachedWorkspaceExpandedCommits(
        projectId,
        currentWorkspacePath,
      );
      const next = new Set(base);
      if (next.has(hash)) {
        next.delete(hash);
      } else {
        next.add(hash);
      }
      setCachedWorkspaceExpandedCommits(projectId, currentWorkspacePath, next);
      setExpandedCommitsState({
        scopeKey: commitScopeKey,
        hashes: next,
      });
    },
    [commitScopeKey, currentWorkspacePath, projectId],
  );

  const clearDiff = diff.clear;
  const clearOnRootChange = useCallback(() => {
    clearDiff();
    clearCachedWorkspaceExpandedCommits(projectId, currentWorkspacePath);
    setExpandedCommitsState({
      scopeKey: commitScopeKey,
      hashes: EMPTY_EXPANDED_COMMITS,
    });
  }, [clearDiff, commitScopeKey, currentWorkspacePath, projectId]);

  useEffect(() => {
    rootChangeClearRef.current = clearOnRootChange;
  }, [clearOnRootChange]);

  const selectedRootPath = shell.selectedRoot?.path ?? null;
  const handleOpenSourceFile = useCallback(
    (filePath: string) => {
      if (selectedRootPath == null || onOpenChangedSourceFile == null) {
        return;
      }
      onOpenChangedSourceFile({
        filePath,
        workspacePath: selectedRootPath,
      });
    },
    [onOpenChangedSourceFile, selectedRootPath],
  );

  useEffect(() => {
    writeChangesWorkspaceState(projectId, {
      selectedRootPath: shell.selectedRootPath,
      sidebarWidth: shell.sidebarWidth,
      uncommittedChangesExpanded: uncommittedExpanded,
      committedChangesExpanded: committedExpanded,
    });
  }, [
    projectId,
    shell.selectedRootPath,
    shell.sidebarWidth,
    uncommittedExpanded,
    committedExpanded,
  ]);

  const main =
    diff.multiDiff != null ? (
      <MultiDiffViewer key={diff.multiDiff.commitHash} state={diff.multiDiff} />
    ) : (
      <DiffViewer tab={diff.diffTab} />
    );

  return (
    <>
      <WorkspaceShell
        ariaLabel={messages.app.changes}
        loadingBranchText={messages.agentsFeature.loadingCode}
        roots={shell.roots}
        selectedRoot={shell.selectedRoot}
        onSelectRoot={shell.selectRoot}
        sidebarWidth={shell.sidebarWidth}
        containerRef={shell.containerRef}
        onBeginResize={shell.beginResize}
        branchPrefix={branchPrefix}
        branchPrefixDotColor={branchPrefixDotColor}
        onBackToProjectList={onBackToProjectList}
        branchBarTrailing={
          <ChangesBranchMoreMenu
            projectId={projectId}
            selectedRoot={shell.selectedRoot}
            onSuccess={handleRemoteSuccess}
            onConflict={handleConflict}
          />
        }
        sidebar={
          <CodeWorkspaceChangesView
            projectId={projectId}
            selectedRootWorkspacePath={shell.selectedRootWorkspacePath}
            currentBranch={shell.selectedRoot?.branch ?? null}
            isProjectRoot={shell.selectedRoot?.isProjectRoot === true}
            refreshTick={changesRefreshTick}
            uncommittedExpanded={uncommittedExpanded}
            committedExpanded={committedExpanded}
            onToggleUncommitted={() =>
              setUncommittedExpanded((current) => !current)
            }
            onToggleCommitted={() =>
              setCommittedExpanded((current) => !current)
            }
            onOpenChangedFile={diff.openChange}
            onOpenCommittedChangedFile={diff.openCommittedChange}
            onOpenCommitChanges={diff.openCommitChanges}
            expandedCommitHashes={expandedCommitHashes}
            onToggleCommit={toggleCommitExpanded}
            onOpenSourceFile={
              selectedRootPath != null && onOpenChangedSourceFile != null
                ? handleOpenSourceFile
                : undefined
            }
            onConflict={handleConflict}
          />
        }
        main={main}
      />
      {conflictDialogs}
    </>
  );
}
