import { lazy } from "react";

/**
 * 工作室各子区面板懒加载包装（独立 `.ts` 模块以配合 `react-refresh/only-export-components`），
 * 避免 `StudioActivity` 静态聚合 `react-markdown` / `remark-gfm` 与非当前 Tab 面板。
 */
export const LazyStudioAgentsPanel = lazy(async () => {
  const module = await import("./agents/studio-agents-panel");
  return { default: module.StudioAgentsPanel };
});

export const LazyStudioSkillsPanel = lazy(async () => {
  const module = await import("./skills/studio-skills-panel");
  return { default: module.StudioSkillsPanel };
});

export const LazyStudioTeamsPanel = lazy(async () => {
  const module = await import("./teams/studio-teams-panel");
  return { default: module.StudioTeamsPanel };
});

export const LazyStudioLabelsSection = lazy(async () => {
  const module = await import("./studio-labels-panel");
  return { default: module.StudioLabelsSection };
});

export const LazyStudioWorkflowsPanel = lazy(async () => {
  const module = await import("./workflows/studio-workflows-panel");
  return { default: module.StudioWorkflowsPanel };
});
