import type { WorkspaceDiffTab } from "../../shared/workspace/diff-viewer";
import { evictLruEntries, touchLruEntry } from "../../shared/workspace/lru-map";
import type { MultiDiffViewState } from "../../shared/workspace/multi-diff-types";
import { registerWorkspaceCacheCleaner } from "../../shared/workspace/workspace-cache-invalidation";
import type {
  BranchSyncStatus,
  WorkspaceChangedFile,
  WorkspaceCommitRecord,
} from "../../shared/workspace/workspace-commands";

/** Changes 模块级缓存 LRU 容量上限（项目状态与各工作区数据 Map 均保留最近 16 条）。 */
export const MAX_CHANGES_WORKSPACE_CACHE_ENTRIES = 16;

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
// 按 LRU 上限 16 淘汰，且免疫当前挂载可见的 (projectId, workspacePath)。
const workspaceChangesDataCache = new Map<string, CachedWorkspaceChanges>();
const workspaceCommitHistoryDataCache = new Map<
  string,
  CachedWorkspaceCommitHistory
>();
const workspaceDiffDataCache = new Map<string, CachedWorkspaceDiffSnapshot>();
const workspaceExpandedCommitsCache = new Map<string, ReadonlySet<string>>();

const activeChangesProjectCounts = new Map<number, number>();
const activeChangesWorkspaceKeyCounts = new Map<string, number>();
const changesProjectGenerationById = new Map<number, number>();
const changesWorkspaceGenerationByKey = new Map<string, number>();
const workspaceDiffGenerationByKey = new Map<string, number>();

export const EMPTY_EXPANDED_COMMITS: ReadonlySet<string> = new Set<string>();

export function workspaceDataKey(
  projectId: number,
  workspacePath: string,
): string {
  return `${projectId}::${workspacePath}`;
}

function incrementScopeCount<K>(counts: Map<K, number>, key: K): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function decrementScopeCount<K>(counts: Map<K, number>, key: K): void {
  const current = counts.get(key) ?? 0;
  if (current <= 1) {
    counts.delete(key);
  } else {
    counts.set(key, current - 1);
  }
}

function isProtectedChangesWorkspaceKey(key: string): boolean {
  return activeChangesWorkspaceKeyCounts.has(key);
}

function bumpChangesProjectGeneration(projectId: number): number {
  const next = (changesProjectGenerationById.get(projectId) ?? 0) + 1;
  changesProjectGenerationById.set(projectId, next);
  return next;
}

function bumpChangesWorkspaceGenerationByKey(key: string): number {
  const next = (changesWorkspaceGenerationByKey.get(key) ?? 0) + 1;
  changesWorkspaceGenerationByKey.set(key, next);
  return next;
}

function bumpWorkspaceDiffGenerationByKey(key: string): number {
  const next = (workspaceDiffGenerationByKey.get(key) ?? 0) + 1;
  workspaceDiffGenerationByKey.set(key, next);
  return next;
}

/** 登记当前挂载可见的 Changes 作用域，使其免于 LRU 淘汰；返回释放函数。 */
export function acquireActiveChangesWorkspaceScope(
  projectId: number,
  workspacePath: string | null,
): () => void {
  incrementScopeCount(activeChangesProjectCounts, projectId);
  const workspaceKey = workspacePath
    ? workspaceDataKey(projectId, workspacePath)
    : null;
  if (workspaceKey) {
    incrementScopeCount(activeChangesWorkspaceKeyCounts, workspaceKey);
  }
  return () => {
    decrementScopeCount(activeChangesProjectCounts, projectId);
    if (workspaceKey) {
      decrementScopeCount(activeChangesWorkspaceKeyCounts, workspaceKey);
    }
  };
}

/** 获取 Changes 工作区数据的当前代际；清理或被 LRU 淘汰后递增。 */
export function getChangesWorkspaceGeneration(
  projectId: number,
  workspacePath: string,
): number {
  return (
    (changesProjectGenerationById.get(projectId) ?? 0) +
    (changesWorkspaceGenerationByKey.get(
      workspaceDataKey(projectId, workspacePath),
    ) ?? 0)
  );
}

/** 校验 Changes 在途请求启动代际是否仍有效。 */
export function isChangesWorkspaceGenerationCurrent(
  projectId: number,
  workspacePath: string,
  expectedGeneration: number,
): boolean {
  return (
    getChangesWorkspaceGeneration(projectId, workspacePath) ===
    expectedGeneration
  );
}

/** 写入项目级 Changes 状态，同时更新 LRU 顺序并淘汰超出上限的未保护项目。 */
export function writeChangesWorkspaceState(
  projectId: number,
  state: CachedChangesWorkspaceState,
): void {
  touchLruEntry(changesWorkspaceCache, projectId, state);
  evictLruEntries(
    changesWorkspaceCache,
    MAX_CHANGES_WORKSPACE_CACHE_ENTRIES,
    (id) => activeChangesProjectCounts.has(id),
  );
}

function readDataCacheEntry<V>(
  cache: Map<string, V>,
  projectId: number,
  workspacePath: string | null,
): V | null {
  if (!workspacePath) return null;
  const key = workspaceDataKey(projectId, workspacePath);
  const value = cache.get(key);
  if (value === undefined) {
    return null;
  }
  touchLruEntry(cache, key, value);
  return value;
}

function writeDataCacheEntry<V>(
  cache: Map<string, V>,
  projectId: number,
  workspacePath: string,
  value: V,
): void {
  const key = workspaceDataKey(projectId, workspacePath);
  touchLruEntry(cache, key, value);
  evictLruEntries(
    cache,
    MAX_CHANGES_WORKSPACE_CACHE_ENTRIES,
    isProtectedChangesWorkspaceKey,
    (evictedKey) => {
      bumpChangesWorkspaceGenerationByKey(evictedKey);
    },
  );
}

export function getCachedWorkspaceChanges(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceChanges | null {
  return readDataCacheEntry(
    workspaceChangesDataCache,
    projectId,
    workspacePath,
  );
}

export function setCachedWorkspaceChanges(
  projectId: number,
  workspacePath: string,
  changes: CachedWorkspaceChanges,
): void {
  writeDataCacheEntry(
    workspaceChangesDataCache,
    projectId,
    workspacePath,
    changes,
  );
}

export function getCachedWorkspaceCommitHistory(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceCommitHistory | null {
  return readDataCacheEntry(
    workspaceCommitHistoryDataCache,
    projectId,
    workspacePath,
  );
}

export function setCachedWorkspaceCommitHistory(
  projectId: number,
  workspacePath: string,
  commitHistory: CachedWorkspaceCommitHistory,
): void {
  writeDataCacheEntry(
    workspaceCommitHistoryDataCache,
    projectId,
    workspacePath,
    commitHistory,
  );
}

export function getCachedWorkspaceDiffSnapshot(
  projectId: number,
  workspacePath: string | null,
): CachedWorkspaceDiffSnapshot | null {
  return readDataCacheEntry(workspaceDiffDataCache, projectId, workspacePath);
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
    generation: bumpWorkspaceDiffGenerationByKey(key),
  };
  touchLruEntry(workspaceDiffDataCache, key, snapshot);
  evictLruEntries(
    workspaceDiffDataCache,
    MAX_CHANGES_WORKSPACE_CACHE_ENTRIES,
    isProtectedChangesWorkspaceKey,
    (evictedKey) => {
      bumpWorkspaceDiffGenerationByKey(evictedKey);
    },
  );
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
  touchLruEntry(workspaceDiffDataCache, key, next);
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
  return (
    readDataCacheEntry(
      workspaceExpandedCommitsCache,
      projectId,
      workspacePath,
    ) ?? EMPTY_EXPANDED_COMMITS
  );
}

export function setCachedWorkspaceExpandedCommits(
  projectId: number,
  workspacePath: string,
  hashes: ReadonlySet<string>,
): void {
  writeDataCacheEntry(
    workspaceExpandedCommitsCache,
    projectId,
    workspacePath,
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

/** 清理指定项目的全部 Changes 缓存并递增代际，防止在途请求复活旧数据。 */
export function clearChangesCachesForProject(projectId: number): void {
  changesWorkspaceCache.delete(projectId);
  bumpChangesProjectGeneration(projectId);
  const prefix = `${projectId}::`;
  const dataCaches: Array<Map<string, unknown>> = [
    workspaceChangesDataCache,
    workspaceCommitHistoryDataCache,
    workspaceExpandedCommitsCache,
  ];
  for (const cache of dataCaches) {
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) {
        cache.delete(key);
      }
    }
  }
  for (const key of [...workspaceDiffDataCache.keys()]) {
    if (key.startsWith(prefix)) {
      workspaceDiffDataCache.delete(key);
      bumpWorkspaceDiffGenerationByKey(key);
    }
  }
}

/** 清理指定 `(projectId, workspacePath)` worktree 的全部 Changes 缓存并递增代际。 */
export function clearChangesCachesForWorktree(
  projectId: number,
  workspacePath: string,
): void {
  const key = workspaceDataKey(projectId, workspacePath);
  workspaceChangesDataCache.delete(key);
  workspaceCommitHistoryDataCache.delete(key);
  workspaceDiffDataCache.delete(key);
  workspaceExpandedCommitsCache.delete(key);
  bumpChangesWorkspaceGenerationByKey(key);
  bumpWorkspaceDiffGenerationByKey(key);

  const projectState = changesWorkspaceCache.get(projectId);
  if (projectState?.selectedRootPath === workspacePath) {
    changesWorkspaceCache.set(projectId, {
      ...projectState,
      selectedRootPath: null,
    });
  }
}

export function resetChangesWorkspaceCacheForTests(): void {
  changesWorkspaceCache.clear();
  workspaceChangesDataCache.clear();
  workspaceCommitHistoryDataCache.clear();
  workspaceDiffDataCache.clear();
  workspaceExpandedCommitsCache.clear();
  activeChangesProjectCounts.clear();
  activeChangesWorkspaceKeyCounts.clear();
  changesProjectGenerationById.clear();
  changesWorkspaceGenerationByKey.clear();
  workspaceDiffGenerationByKey.clear();
}

registerWorkspaceCacheCleaner({
  clearProject: clearChangesCachesForProject,
  clearWorktree: clearChangesCachesForWorktree,
});
