import { useEffect, useState } from "react";

import { useAppWindowFocus } from "../shared/window/use-app-window-focus";

export const WINDOW_ANIMATIONS_PAUSED_ATTR = "data-window-animations-paused";

function readDocumentHidden(): boolean {
  return document.visibilityState === "hidden";
}

function applyWindowAnimationPauseAttribute(paused: boolean): void {
  const root = document.documentElement;
  if (paused) {
    root.setAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR, "true");
  } else {
    root.removeAttribute(WINDOW_ANIMATIONS_PAUSED_ATTR);
  }
}

/**
 * 窗口失焦或文档不可见时在 `:root` 上标记 `data-window-animations-paused="true"`，
 * 配合全局 CSS 暂停无限动画，避免后台窗口持续驱动 60Hz `CVDisplayLink`。
 *
 * 作为独立无 UI 组件挂载，避免窗口聚焦/失焦触发 `App` 或工作台根树重渲染；
 * 焦点状态统一复用 `useAppWindowFocus()` 单一事实源。
 */
export function WindowAnimationPauseSync(): null {
  const isWindowFocused = useAppWindowFocus();
  const [isDocumentHidden, setIsDocumentHidden] = useState(readDocumentHidden);

  useEffect(() => {
    const onVisibilityChange = (): void => {
      setIsDocumentHidden(readDocumentHidden());
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    applyWindowAnimationPauseAttribute(isDocumentHidden || !isWindowFocused);
    return () => {
      applyWindowAnimationPauseAttribute(false);
    };
  }, [isDocumentHidden, isWindowFocused]);

  return null;
}
