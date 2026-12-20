import { useMemo, type ReactElement, type ReactNode } from "react";

import {
  WorkspaceTabVisibilityContext,
  type WorkspaceTabVisibility,
} from "./workspace-tab-visibility";

interface WorkspaceTabVisibilityProviderProps extends WorkspaceTabVisibility {
  children: ReactNode;
}

/**
 * 向常驻工具 Tab（浏览器 / 内联终端）广播宿主会话与当前 Tab 的可见态，
 * 避免在 `canReuseToolTabs` 缓存的 React 元素里重复重建子树。
 */
export function WorkspaceTabVisibilityProvider({
  isHostVisible,
  isTabVisible,
  children,
}: WorkspaceTabVisibilityProviderProps): ReactElement {
  const value = useMemo<WorkspaceTabVisibility>(
    () => ({ isHostVisible, isTabVisible }),
    [isHostVisible, isTabVisible],
  );
  return (
    <WorkspaceTabVisibilityContext.Provider value={value}>
      {children}
    </WorkspaceTabVisibilityContext.Provider>
  );
}
