import { buildFileTreeDecorations } from "../../shared/workspace/file-tree-git-decorations";
import {
  ROOT_FILE_TREE_DIRECTORY,
  fileTreeDirectoryAncestors,
  fileTreeDirectoryPathsToLoad,
  normalizeFileTreeDirectoryPath,
  type FileTreeDirectoryListing,
} from "../../shared/workspace/file-tree-listings";
import type { FileTreeOpenState } from "../../shared/workspace/file-tree-panel";
import { evictLruEntries, touchLruEntry } from "../../shared/workspace/lru-map";
import type {
  WorkspaceChangeKind,
  WorkspaceFileTreeNode,
} from "../../shared/workspace/workspace-commands";

/** 文件树 SWR 缓存 LRU 容量上限（保留最近访问的 16 个工作区）。 */
export const MAX_CODE_FILE_TREE_CACHE_ENTRIES = 16;

const EMPTY_DECORATIONS = buildFileTreeDecorations([]);
const EMPTY_CHANGE_KINDS = EMPTY_DECORATIONS.fileKinds;
const EMPTY_DIRECTORY_KINDS = EMPTY_DECORATIONS.directoryKinds;
const EMPTY_LISTINGS: Record<string, FileTreeDirectoryListing> = {};

/** 按 projectId + workspacePath 键控的文件树 SWR 缓存条目。 */
export interface CodeFileTreeCacheEntry {
  listings: Record<string, FileTreeDirectoryListing>;
  tree: WorkspaceFileTreeNode[];
  treeLoaded: boolean;
  changedFileKinds: ReadonlyMap<string, WorkspaceChangeKind>;
  directoryKinds: ReadonlyMap<string, WorkspaceChangeKind>;
  changesSignature: string | null;
  changesLoaded: boolean;
}

export interface LiveFileTreeState {
  tree: WorkspaceFileTreeNode[];
  listings: Record<string, FileTreeDirectoryListing>;
  treeError: string | null;
  isTreeLoading: boolean;
  changedFileKinds: ReadonlyMap<string, WorkspaceChangeKind>;
  directoryKinds: ReadonlyMap<string, WorkspaceChangeKind>;
  changesSignature: string | null;
  hasTreeData: boolean;
  cacheKey: string | null;
}

export const codeFileTreeCache = new Map<string, CodeFileTreeCacheEntry>();

const activeCodeFileTreeKeyCounts = new Map<string, number>();
const codeFileTreeProjectGenerationById = new Map<number, number>();
const codeFileTreeGenerationByKey = new Map<string, number>();

export function buildCodeFileTreeCacheKey(
  projectId: number,
  workspacePath: string,
): string {
  return `${projectId}::${workspacePath}`;
}

function bumpCodeFileTreeProjectGeneration(projectId: number): number {
  const next = (codeFileTreeProjectGenerationById.get(projectId) ?? 0) + 1;
  codeFileTreeProjectGenerationById.set(projectId, next);
  return next;
}

function bumpCodeFileTreeGenerationByKey(key: string): number {
  const next = (codeFileTreeGenerationByKey.get(key) ?? 0) + 1;
  codeFileTreeGenerationByKey.set(key, next);
  return next;
}

/** 登记当前挂载可见的文件树工作区作用域，使其免于 LRU 淘汰；返回释放函数。 */
export function acquireActiveCodeFileTreeScope(
  projectId: number,
  workspacePath: string | null,
): () => void {
  if (!workspacePath) {
    return () => {};
  }
  const key = buildCodeFileTreeCacheKey(projectId, workspacePath);
  activeCodeFileTreeKeyCounts.set(
    key,
    (activeCodeFileTreeKeyCounts.get(key) ?? 0) + 1,
  );
  return () => {
    const current = activeCodeFileTreeKeyCounts.get(key) ?? 0;
    if (current <= 1) {
      activeCodeFileTreeKeyCounts.delete(key);
    } else {
      activeCodeFileTreeKeyCounts.set(key, current - 1);
    }
  };
}

/** 获取文件树缓存的当前写回代际；清理或被 LRU 淘汰后递增。 */
export function getCodeFileTreeGeneration(
  projectId: number,
  workspacePath: string,
): number {
  return (
    (codeFileTreeProjectGenerationById.get(projectId) ?? 0) +
    (codeFileTreeGenerationByKey.get(
      buildCodeFileTreeCacheKey(projectId, workspacePath),
    ) ?? 0)
  );
}

/** 校验在途文件树/变更请求发起时的缓存代际是否仍有效。 */
export function isCodeFileTreeGenerationCurrent(
  projectId: number,
  workspacePath: string,
  expectedGeneration: number,
): boolean {
  return (
    getCodeFileTreeGeneration(projectId, workspacePath) === expectedGeneration
  );
}

function emptyCacheEntry(): CodeFileTreeCacheEntry {
  return {
    listings: {},
    tree: [],
    treeLoaded: false,
    changedFileKinds: EMPTY_CHANGE_KINDS,
    directoryKinds: EMPTY_DIRECTORY_KINDS,
    changesSignature: null,
    changesLoaded: false,
  };
}

function writeCodeFileTreeCacheEntry(
  key: string,
  entry: CodeFileTreeCacheEntry,
): void {
  touchLruEntry(codeFileTreeCache, key, entry);
  evictLruEntries(
    codeFileTreeCache,
    MAX_CODE_FILE_TREE_CACHE_ENTRIES,
    (candidateKey) => activeCodeFileTreeKeyCounts.has(candidateKey),
    (evictedKey) => {
      bumpCodeFileTreeGenerationByKey(evictedKey);
    },
  );
}

/** 只读读取已缓存的目录 listings；未命中时不创建占位缓存条目。 */
export function readCodeFileTreeListings(
  key: string,
): Record<string, FileTreeDirectoryListing> {
  return codeFileTreeCache.get(key)?.listings ?? EMPTY_LISTINGS;
}

function readHydratableCodeFileTreeCache(
  projectId: number,
  workspacePath: string,
): CodeFileTreeCacheEntry | undefined {
  const key = buildCodeFileTreeCacheKey(projectId, workspacePath);
  const entry = codeFileTreeCache.get(key);
  if (!entry?.treeLoaded) return undefined;
  touchLruEntry(codeFileTreeCache, key, entry);
  return entry;
}

export function buildLiveCodeFileTreeState(
  projectId: number,
  workspacePath: string | null,
  enabled: boolean,
): LiveFileTreeState {
  if (!enabled || workspacePath == null) {
    return {
      tree: [],
      listings: {},
      treeError: null,
      isTreeLoading: false,
      changedFileKinds: EMPTY_CHANGE_KINDS,
      directoryKinds: EMPTY_DIRECTORY_KINDS,
      changesSignature: null,
      hasTreeData: false,
      cacheKey: null,
    };
  }
  const cacheKey = buildCodeFileTreeCacheKey(projectId, workspacePath);
  const cached = readHydratableCodeFileTreeCache(projectId, workspacePath);
  if (cached) {
    return {
      tree: cached.tree,
      listings: cached.listings,
      treeError: null,
      isTreeLoading: false,
      changedFileKinds: cached.changedFileKinds,
      directoryKinds: cached.directoryKinds,
      changesSignature: cached.changesSignature,
      hasTreeData: true,
      cacheKey,
    };
  }
  return {
    tree: [],
    listings: {},
    treeError: null,
    isTreeLoading: true,
    changedFileKinds: EMPTY_CHANGE_KINDS,
    directoryKinds: EMPTY_DIRECTORY_KINDS,
    changesSignature: null,
    hasTreeData: false,
    cacheKey,
  };
}

export function writeCodeFileTreeListingCache(
  projectId: number,
  workspacePath: string,
  listings: Record<string, FileTreeDirectoryListing>,
  tree: WorkspaceFileTreeNode[],
): void {
  const key = buildCodeFileTreeCacheKey(projectId, workspacePath);
  const previous = codeFileTreeCache.get(key) ?? emptyCacheEntry();
  writeCodeFileTreeCacheEntry(key, {
    ...previous,
    listings,
    tree,
    treeLoaded: true,
  });
}

export function writeCodeFileTreeChangesCache(
  projectId: number,
  workspacePath: string,
  changedFileKinds: ReadonlyMap<string, WorkspaceChangeKind>,
  directoryKinds: ReadonlyMap<string, WorkspaceChangeKind>,
  changesSignature: string,
): void {
  const key = buildCodeFileTreeCacheKey(projectId, workspacePath);
  const previous = codeFileTreeCache.get(key) ?? emptyCacheEntry();
  writeCodeFileTreeCacheEntry(key, {
    ...previous,
    changedFileKinds,
    directoryKinds,
    changesSignature,
    changesLoaded: true,
  });
}

/**
 * 从根 `""` 逐级沿父路径段检验，仅返回自身及全部祖先均为 `true` 的已展开目录。
 * 父文件夹折叠后，其下级即便仍保留 `true` 也视作不可达，从而避免后台定时重扫。
 */
export function collectReachableExpandedDirectories(
  openFolders: FileTreeOpenState,
): string[] {
  const reachable: string[] = [];
  for (const [rawPath, isOpen] of Object.entries(openFolders)) {
    if (!isOpen) continue;
    const normalized = normalizeFileTreeDirectoryPath(rawPath);
    if (normalized === ROOT_FILE_TREE_DIRECTORY) continue;
    const ancestors = fileTreeDirectoryAncestors(normalized);
    if (ancestors.every((ancestor) => openFolders[ancestor] === true)) {
      reachable.push(normalized);
    }
  }
  return reachable;
}

export function resolveCodeFileTreeDirectoriesToRefresh(
  requestKey: string,
  openFolders: FileTreeOpenState | undefined,
): string[] {
  const listingKeys = fileTreeDirectoryPathsToLoad(
    readCodeFileTreeListings(requestKey),
  );
  if (openFolders === undefined) {
    return listingKeys;
  }
  const reachable = new Set(collectReachableExpandedDirectories(openFolders));
  return listingKeys.filter(
    (directoryPath) =>
      directoryPath === ROOT_FILE_TREE_DIRECTORY ||
      reachable.has(directoryPath),
  );
}

/** 清理指定项目下全部文件树 SWR 缓存并递增项目代际。 */
export function clearCodeFileTreeCachesForProject(projectId: number): void {
  bumpCodeFileTreeProjectGeneration(projectId);
  const prefix = `${projectId}::`;
  for (const key of [...codeFileTreeCache.keys()]) {
    if (key.startsWith(prefix)) {
      codeFileTreeCache.delete(key);
    }
  }
}

/** 清理指定 `(projectId, workspacePath)` worktree 的文件树 SWR 缓存并递增代际。 */
export function clearCodeFileTreeCacheForWorktree(
  projectId: number,
  workspacePath: string,
): void {
  const key = buildCodeFileTreeCacheKey(projectId, workspacePath);
  codeFileTreeCache.delete(key);
  bumpCodeFileTreeGenerationByKey(key);
}

/** 测试隔离：清空模块级文件树 SWR 缓存。 */
export function resetCodeWorkspaceFileTreeCacheForTests(): void {
  codeFileTreeCache.clear();
  activeCodeFileTreeKeyCounts.clear();
  codeFileTreeProjectGenerationById.clear();
  codeFileTreeGenerationByKey.clear();
}
