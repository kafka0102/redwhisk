import { buildFileTreeDecorations } from "../../shared/workspace/file-tree-git-decorations";
import {
  ROOT_FILE_TREE_DIRECTORY,
  fileTreeDirectoryAncestors,
  fileTreeDirectoryPathsToLoad,
  normalizeFileTreeDirectoryPath,
  type FileTreeDirectoryListing,
} from "../../shared/workspace/file-tree-listings";
import type { FileTreeOpenState } from "../../shared/workspace/file-tree-panel";
import type {
  WorkspaceChangeKind,
  WorkspaceFileTreeNode,
} from "../../shared/workspace/workspace-commands";

const EMPTY_DECORATIONS = buildFileTreeDecorations([]);
const EMPTY_CHANGE_KINDS = EMPTY_DECORATIONS.fileKinds;
const EMPTY_DIRECTORY_KINDS = EMPTY_DECORATIONS.directoryKinds;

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

export function buildCodeFileTreeCacheKey(
  projectId: number,
  workspacePath: string,
): string {
  return `${projectId}::${workspacePath}`;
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

export function ensureCodeFileTreeCacheEntry(
  key: string,
): CodeFileTreeCacheEntry {
  const existing = codeFileTreeCache.get(key);
  if (existing) return existing;
  const created = emptyCacheEntry();
  codeFileTreeCache.set(key, created);
  return created;
}

function readHydratableCodeFileTreeCache(
  projectId: number,
  workspacePath: string,
): CodeFileTreeCacheEntry | undefined {
  const entry = codeFileTreeCache.get(
    buildCodeFileTreeCacheKey(projectId, workspacePath),
  );
  if (!entry?.treeLoaded) return undefined;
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
  const previous = ensureCodeFileTreeCacheEntry(key);
  codeFileTreeCache.set(key, {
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
  const previous = ensureCodeFileTreeCacheEntry(key);
  codeFileTreeCache.set(key, {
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
    ensureCodeFileTreeCacheEntry(requestKey).listings,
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

/** 测试隔离：清空模块级文件树 SWR 缓存。 */
export function resetCodeWorkspaceFileTreeCacheForTests(): void {
  codeFileTreeCache.clear();
}
