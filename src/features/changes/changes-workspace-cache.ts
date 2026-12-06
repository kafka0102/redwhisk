import type { WorkspaceDiffTab } from "../../shared/workspace/diff-viewer";
import type { MultiDiffViewState } from "../../shared/workspace/multi-diff-types";
import type {
  BranchSyncStatus,
  WorkspaceChangedFile,
  WorkspaceCommitRecord,
} from "../../shared/workspace/workspace-commands";

/** 变更 Activity 按 projectId 持久化的工作区状态（与 code 完全独立）。 */
export interface CachedChangesWorkspaceState {
  selectedRootPath: string | null;
  sidebarWidth: number;
  /** 「未提交变更」折叠面板是否展开，默认展开。 */
  uncommittedChangesExpanded: boolean;
  /** 「已提交变更」折叠面板是否展开，默认展开。 */
  committedChangesExpanded: boolean;
}

export const changesWorkspaceCache = new Map<
  number,
  CachedChangesWorkspaceState
>();

/**
 * 「未提交变更」的一次成功响应快照。
 *
 * 切到别的 Activity 会整棵卸载 ChangesActivity，列表数据只存在 hook state 时切回
 * 必然清空重拉 → 每次都先闪空态 / loading。缓存上次成功响应后，重挂载首帧直接
 * 回填旧数据，再后台 soft revalidate（见 ADR-0041）。
 */
export interface CachedWorkspaceChanges {
  files: WorkspaceChangedFile[];
  branchSync: BranchSyncStatus | null;
  /** 后端 signature；load-more 等场景可显式置空以强制下次整窗刷新应用。 */
  signature: string | null;
}

/** 「已提交历史」的一次成功响应快照，语义同 CachedWorkspaceChanges。 */
export interface CachedWorkspaceCommitHistory {
  commits: WorkspaceCommitRecord[];
  isWorktree: boolean;
  baseBranch: string | null;
  hasMore: boolean;
  signature: string | null;
}

/**
 * 变更页右侧单 diff 面板的取数状态。在公共 WorkspaceDiffTab 契约之上额外记录
 * commitHash，用于「同文件 + 同 commitHash 命中缓存」判断，避免未提交 / 已提交
 * 同路径文件互相串用对方 diff。
 */
export interface CodeDiffTabState extends WorkspaceDiffTab {
  commitHash: string | null;
}

/** 变更 Activity 按「项目 + 工作区根」持久化的右侧 diff / multiDiff 快照。 */
export interface CachedWorkspaceDiffSnapshot {
  diffTab: CodeDiffTabState | null;
  multiDiff: MultiDiffViewState | null;
  /** 单调递增操作代数，用于拦截失效或被覆盖的在途请求回写。 */
  generation: number;
}

// 列表与右侧面板数据按「项目 + 工作区路径」隔离：同一项目下切换分支不得串数据。
// 进程内缓存，随应用退出释放；key 数量受「项目数 × 访问过的 worktree 数」约束。
const workspaceChangesDataCache = new Map<string, CachedWorkspaceChanges>();
const workspaceCommitHistoryDataCache = new Map<
  string,
  CachedWorkspaceCommitHistory
>();
const workspaceDiffDataCache = new Map<string, CachedWorkspaceDiffSnapshot>();
const workspaceExpandedCommitsCache = new Map<string, ReadonlySet<string>>();

export const EMPTY_EXPANDED_COMMITS: ReadonlySet<string> = new Set<string>();

export function workspaceDataKey(
  projectId: number,
  workspacePath: string,
): string {
  return `${projectId}::${workspacePath}`;
}

export function getCachedWorkspaceChanges(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceChanges | null {
  if (!workspacePath) return null;
  return (
    workspaceChangesDataCache.get(workspaceDataKey(projectId, workspacePath)) ??
    null
  );
}

export function setCachedWorkspaceChanges(
  projectId: number,
  workspacePath: string,
  changes: CachedWorkspaceChanges,
): void {
  workspaceChangesDataCache.set(
    workspaceDataKey(projectId, workspacePath),
    changes,
  );
}

export function getCachedWorkspaceCommitHistory(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceCommitHistory | null {
  if (!workspacePath) return null;
  return (
    workspaceCommitHistoryDataCache.get(
      workspaceDataKey(projectId, workspacePath),
    ) ?? null
  );
}

export function setCachedWorkspaceCommitHistory(
  projectId: number,
  workspacePath: string,
  commitHistory: CachedWorkspaceCommitHistory,
): void {
  workspaceCommitHistoryDataCache.set(
    workspaceDataKey(projectId, workspacePath),
    commitHistory,
  );
}

export function getCachedWorkspaceDiffSnapshot(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceDiffSnapshot | null {
  if (!workspacePath) return null;
  return (
    workspaceDiffDataCache.get(workspaceDataKey(projectId, workspacePath)) ??
    null
  );
}

export function setCachedWorkspaceDiffSnapshot(
  projectId: number,
  workspacePath: string,
  snapshot: CachedWorkspaceDiffSnapshot,
): void {
  workspaceDiffDataCache.set(
    workspaceDataKey(projectId, workspacePath),
    snapshot,
  );
}

export function beginCachedWorkspaceDiffOperation(
  projectId: number,
  workspacePath: string,
  nextData?: {
    diffTab: CodeDiffTabState | null;
    multiDiff: MultiDiffViewState | null;
  },
): CachedWorkspaceDiffSnapshot {
  const key = workspaceDataKey(projectId, workspacePath);
  const current = workspaceDiffDataCache.get(key);
  const snapshot: CachedWorkspaceDiffSnapshot = {
    diffTab: nextData ? nextData.diffTab : (current?.diffTab ?? null),
    multiDiff: nextData ? nextData.multiDiff : (current?.multiDiff ?? null),
    generation: (current?.generation ?? 0) + 1,
  };
  workspaceDiffDataCache.set(key, snapshot);
  return snapshot;
}

export function updateCachedWorkspaceDiffSnapshotIfGeneration(
  projectId: number,
  workspacePath: string,
  expectedGeneration: number,
  updater: (
    current: CachedWorkspaceDiffSnapshot,
  ) => CachedWorkspaceDiffSnapshot | null,
): CachedWorkspaceDiffSnapshot | null {
  const key = workspaceDataKey(projectId, workspacePath);
  const current = workspaceDiffDataCache.get(key);
  if (!current || current.generation !== expectedGeneration) {
    return null;
  }
  const next = updater(current);
  if (!next) {
    return null;
  }
  workspaceDiffDataCache.set(key, next);
  return next;
}

export function clearCachedWorkspaceDiffSnapshot(
  projectId: number,
  workspacePath: string | null,
): number {
  if (!workspacePath) return 0;
  return beginCachedWorkspaceDiffOperation(projectId, workspacePath, {
    diffTab: null,
    multiDiff: null,
  }).generation;
}

export function getCachedWorkspaceExpandedCommits(
  projectId: number,
  workspacePath: string | null,
): ReadonlySet<string> {
  if (!workspacePath) return EMPTY_EXPANDED_COMMITS;
  return (
    workspaceExpandedCommitsCache.get(
      workspaceDataKey(projectId, workspacePath),
    ) ?? EMPTY_EXPANDED_COMMITS
  );
}

export function setCachedWorkspaceExpandedCommits(
  projectId: number,
  workspacePath: string,
  hashes: ReadonlySet<string>,
): void {
  workspaceExpandedCommitsCache.set(
    workspaceDataKey(projectId, workspacePath),
    hashes,
  );
}

export function clearCachedWorkspaceExpandedCommits(
  projectId: number,
  workspacePath: string | null,
): void {
  if (!workspacePath) return;
  workspaceExpandedCommitsCache.delete(
    workspaceDataKey(projectId, workspacePath),
  );
}

export function resetChangesWorkspaceCacheForTests(): void {
  changesWorkspaceCache.clear();
  workspaceChangesDataCache.clear();
  workspaceCommitHistoryDataCache.clear();
  workspaceDiffDataCache.clear();
  workspaceExpandedCommitsCache.clear();
}
