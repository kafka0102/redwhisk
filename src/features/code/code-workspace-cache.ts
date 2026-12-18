import {
  clearEditorReadingPosition,
  clearEditorReadingPositionsByProject,
  createEditorReadingPositionKey,
} from "../../shared/workspace/editor-reading-position";
import { evictLruEntries, touchLruEntry } from "../../shared/workspace/lru-map";
import {
  clearMarkdownPreviewState,
  clearMarkdownPreviewStatesByProject,
} from "../../shared/workspace/markdown-preview-state";
import { registerWorkspaceCacheCleaner } from "../../shared/workspace/workspace-cache-invalidation";
import type { WorkspaceFileContent } from "../../shared/workspace/workspace-commands";
import {
  acquireActiveCodeFileTreeScope,
  clearCodeFileTreeCacheForWorktree,
  clearCodeFileTreeCachesForProject,
  resetCodeWorkspaceFileTreeCacheForTests,
} from "./code-file-tree-cache";
import type {
  CodeContentSearchState,
  CodeSidebarMode,
} from "./code-search-state";

/** Code 模块级项目工作区缓存 LRU 容量上限（保留最近访问的 16 个项目）。 */
export const MAX_CODE_WORKSPACE_CACHE_ENTRIES = 16;

export interface CodeFileTab {
  content: WorkspaceFileContent | null;
  errorMessage: string | null;
  fileName: string;
  filePath: string;
  /** 缓冲相对最近一次成功加载/保存的磁盘正文是否有未保存改动。 */
  isDirty: boolean;
  /** 当前 Tab 是否处于用户显式开启的可编辑态。 */
  isEditable: boolean;
  isLoading: boolean;
  lastActiveAt: number;
  /** 最近一次成功加载/保存的磁盘正文，用于 dirty 判定。 */
  savedContent: string | null;
}

/** 代码 Activity 按 projectId 持久化的工作区状态。 */
export interface CachedCodeWorkspaceState {
  activePath: string | null;
  contentSearch: CodeContentSearchState;
  /** 目录展开状态（react-arborist OpenMap），切页回来保持展开结构。 */
  openFolders: Record<string, boolean>;
  selectedRootPath: string | null;
  sidebarMode: CodeSidebarMode;
  sidebarWidth: number;
  tabs: CodeFileTab[];
}

export const codeWorkspaceCache = new Map<number, CachedCodeWorkspaceState>();

const activeCodeProjectCounts = new Map<number, number>();

/** 登记当前挂载可见的 Code 项目与工作区作用域，使其免于 LRU 淘汰；返回释放函数。 */
export function acquireActiveCodeWorkspaceScope(
  projectId: number,
  workspacePath: string | null,
): () => void {
  activeCodeProjectCounts.set(
    projectId,
    (activeCodeProjectCounts.get(projectId) ?? 0) + 1,
  );
  const releaseFileTree = acquireActiveCodeFileTreeScope(
    projectId,
    workspacePath,
  );
  return () => {
    const current = activeCodeProjectCounts.get(projectId) ?? 0;
    if (current <= 1) {
      activeCodeProjectCounts.delete(projectId);
    } else {
      activeCodeProjectCounts.set(projectId, current - 1);
    }
    releaseFileTree();
  };
}

/** 写入项目级 Code 工作区状态，同时刷新 LRU 顺序并淘汰超出上限的未保护项目。 */
export function writeCodeWorkspaceState(
  projectId: number,
  state: CachedCodeWorkspaceState,
): void {
  touchLruEntry(codeWorkspaceCache, projectId, state);
  evictLruEntries(
    codeWorkspaceCache,
    MAX_CODE_WORKSPACE_CACHE_ENTRIES,
    (id) => activeCodeProjectCounts.has(id),
    (evictedProjectId) => {
      clearCodeEditorReadingPositions(evictedProjectId);
    },
  );
}

/** 代码页阅读位置均使用「项目 + 文件路径」身份（存储与时机策略见共享 module）。 */
export function codeEditorReadingPositionKey(
  projectId: number,
  filePath: string,
): string {
  return createEditorReadingPositionKey({ projectId, filePath });
}

/** 换文件 / 重新打开该文件时清掉 Markdown 预览模式与滚动位置。 */
export function clearCodeMarkdownPreviewState(
  projectId: number,
  filePath: string,
): void {
  clearMarkdownPreviewState(codeEditorReadingPositionKey(projectId, filePath));
}

/** 关闭文件 Tab / 淘汰 LRU Tab 时清理该文件的阅读位置。 */
export function clearCodeEditorReadingPosition(
  projectId: number,
  filePath: string,
): void {
  const readingKey = codeEditorReadingPositionKey(projectId, filePath);
  clearEditorReadingPosition(readingKey);
  clearMarkdownPreviewState(readingKey);
}

/** 切换代码根时清理该项目下全部文件的阅读位置。 */
export function clearCodeEditorReadingPositions(projectId: number): void {
  clearEditorReadingPositionsByProject(projectId);
  clearMarkdownPreviewStatesByProject(projectId);
}

/** 清理指定项目的全部 Code 缓存（工作区状态、阅读位置与文件树 SWR 缓存）。 */
export function clearCodeCachesForProject(projectId: number): void {
  codeWorkspaceCache.delete(projectId);
  clearCodeEditorReadingPositions(projectId);
  clearCodeFileTreeCachesForProject(projectId);
}

/** 清理指定 `(projectId, workspacePath)` worktree 的文件树缓存及匹配的选中态。 */
export function clearCodeCachesForWorktree(
  projectId: number,
  workspacePath: string,
): void {
  clearCodeFileTreeCacheForWorktree(projectId, workspacePath);
  const projectState = codeWorkspaceCache.get(projectId);
  if (projectState?.selectedRootPath === workspacePath) {
    codeWorkspaceCache.set(projectId, {
      ...projectState,
      activePath: null,
      openFolders: {},
      selectedRootPath: null,
      tabs: [],
    });
    clearCodeEditorReadingPositions(projectId);
  }
}

export function resetCodeWorkspaceCacheForTests(): void {
  codeWorkspaceCache.clear();
  activeCodeProjectCounts.clear();
  resetCodeWorkspaceFileTreeCacheForTests();
}

registerWorkspaceCacheCleaner({
  clearProject: clearCodeCachesForProject,
  clearWorktree: clearCodeCachesForWorktree,
});
