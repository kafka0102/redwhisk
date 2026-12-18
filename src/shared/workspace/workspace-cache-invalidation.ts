/**
 * 工作区缓存跨模块失效注册表（位于 `src/shared/`，不引用任何 `src/features/`）。
 *
 * 各 feature 的工作区缓存模块在加载时自行注册清理回调，由删除项目 / 删除 worktree
 * 等入口统一广播失效，避免跨 feature 直接依赖。
 */
export interface WorkspaceCacheCleaner {
  clearProject?: (projectId: number) => void;
  clearWorktree?: (projectId: number, workspacePath: string) => void;
}

const registeredCleaners = new Set<WorkspaceCacheCleaner>();

/** 注册工作区缓存清理器，返回注销函数。 */
export function registerWorkspaceCacheCleaner(
  cleaner: WorkspaceCacheCleaner,
): () => void {
  registeredCleaners.add(cleaner);
  return () => {
    registeredCleaners.delete(cleaner);
  };
}

/** 广播项目删除事件，清理已注册模块中属于该项目的缓存。 */
export function invalidateProjectWorkspaceCaches(projectId: number): void {
  for (const cleaner of registeredCleaners) {
    cleaner.clearProject?.(projectId);
  }
}

/** 广播 worktree 删除事件，清理已注册模块中属于该 `(projectId, workspacePath)` 的缓存。 */
export function invalidateWorktreeWorkspaceCaches(
  projectId: number,
  workspacePath: string,
): void {
  for (const cleaner of registeredCleaners) {
    cleaner.clearWorktree?.(projectId, workspacePath);
  }
}
