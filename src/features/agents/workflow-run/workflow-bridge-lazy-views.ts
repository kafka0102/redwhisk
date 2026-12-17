import { lazy } from "react";

/**
 * 工作流桥接使用的重视图懒加载包装（独立 `.ts` 模块以配合 `react-refresh/only-export-components`）。
 */
export const TeamCollabOverviewPanel = lazy(async () => {
  const module = await import("./team-collab-overview-panel");
  return { default: module.TeamCollabOverviewPanel };
});

export const WorkflowMemberTabHost = lazy(async () => {
  const module = await import("./workflow-member-tab-host");
  return { default: module.WorkflowMemberTabHost };
});
