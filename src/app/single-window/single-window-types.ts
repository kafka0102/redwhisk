import type {
  ProjectListItem,
  ProjectRecord,
} from "../../features/project/project-commands";
import type { SingleWindowProjectScope } from "../../features/agents/single-window/single-window-session-grouping";
import type { ProjectSummary } from "../app";

export type { SingleWindowProjectScope };

export type SingleWindowPrimaryView =
  | "sessions"
  | "issues"
  | "prs"
  | "workspace"
  | "settings";

export type SingleWindowWorkspaceTab = "code" | "changes" | "terminals";

export interface SingleWindowDraftSession {
  projectId: number;
}

export const SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH = 260;
export const SINGLE_WINDOW_SIDEBAR_MIN_WIDTH = 200;
export const SINGLE_WINDOW_SIDEBAR_MAX_WIDTH = 420;

export function clampSingleWindowSidebarWidth(width: number): number {
  return Math.min(
    SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
    Math.max(SINGLE_WINDOW_SIDEBAR_MIN_WIDTH, width),
  );
}

export function toSingleWindowProjectSummary(
  project: ProjectRecord | ProjectListItem,
): ProjectSummary {
  const codeWorkspaces =
    "codeWorkspaces" in project ? (project.codeWorkspaces ?? []) : [];
  return {
    id: project.id,
    name: project.name,
    path: project.repoPath,
    worktreeLocation: project.worktreeLocation,
    worktreeSetupCommand: project.worktreeSetupCommand,
    recentOpenedAt: `Opened ${new Date(project.lastOpenedAt).toLocaleString()}`,
    status: "pathStatus" in project ? project.pathStatus : "available",
    hasOpenWindow:
      "hasOpenWindow" in project ? Boolean(project.hasOpenWindow) : false,
    codeWorkspaces,
  };
}

export function mergeSingleWindowProject(
  currentProjects: ProjectSummary[],
  nextProject: ProjectSummary,
): ProjectSummary[] {
  const remaining = currentProjects.filter(
    (project) => project.id !== nextProject.id,
  );
  return [nextProject, ...remaining];
}

export function formatRelativeSessionTime(
  epochMs: number,
  t: (key: string, options?: Record<string, unknown>) => string,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) {
    return "";
  }
  const diffSeconds = Math.max(0, Math.floor((now - epochMs) / 1000));
  if (diffSeconds < 60) {
    return t("singleWindow.timeJustNow");
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return t("singleWindow.timeMinutes", { count: diffMinutes });
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return t("singleWindow.timeHours", { count: diffHours });
  }
  const diffDays = Math.floor(diffHours / 24);
  return t("singleWindow.timeDays", { count: diffDays });
}
