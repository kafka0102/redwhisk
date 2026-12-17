import { lazy } from "react";

/**
 * Sessions 工作区重视图懒加载包装（集中定义于独立 `.ts` 模块以控制组件行数并满足 `react-refresh` 规则）。
 */
export const LazySessionFileViewer = lazy(async () => {
  const module = await import("./session-file-viewer");
  return { default: module.SessionFileViewer };
});

export const LazyMultiDiffViewer = lazy(async () => {
  const module = await import("../../../shared/workspace/multi-diff-viewer");
  return { default: module.MultiDiffViewer };
});

export const LazySessionChangeDiff = lazy(async () => {
  const module = await import("./session-change-diff");
  return { default: module.SessionChangeDiff };
});

export const LazySessionTerminalTab = lazy(async () => {
  const module = await import("./session-terminal-tab");
  return { default: module.SessionTerminalTab };
});
