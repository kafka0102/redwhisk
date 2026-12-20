import { createContext, useContext } from "react";

export interface WorkspaceTabVisibility {
  /** 宿主会话在实例池中是否处于当前可见态（非 hidden）。 */
  isHostVisible: boolean;
  /** 当前工具 Tab 本身是否处于前台可见态（宿主可见且该 Tab 为选中项）。 */
  isTabVisible: boolean;
}

const DEFAULT_VISIBILITY: WorkspaceTabVisibility = {
  isHostVisible: true,
  isTabVisible: true,
};

export const WorkspaceTabVisibilityContext =
  createContext<WorkspaceTabVisibility>(DEFAULT_VISIBILITY);

export function useWorkspaceTabVisibility(): WorkspaceTabVisibility {
  return useContext(WorkspaceTabVisibilityContext);
}
