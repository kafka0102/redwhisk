import type {
  ProjectListItem,
  ProjectRecord,
} from "../../features/project/project-commands";
import type { ExecutionActiveFilter } from "../../features/agents/single-window/execution-attention";
import type { SingleWindowProjectScope } from "../../features/agents/single-window/single-window-session-grouping";
import type { StudioSection } from "../../features/studio/studio-types";
import type { ProjectSummary } from "../app";
import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { mergeProjectPreservingOrder } from "../../shared/project/project-order";
import { formatRelativeTime } from "../../shared/time/relative-time";

export type { SingleWindowProjectScope, StudioSection };

export type SingleWindowPrimaryView =
  | "issues"
  | "sessions"
  | "code"
  | "changes"
  | "terminals"
  | "studio"
  | "settings";

export type SingleWindowQuickJumpTarget = "code" | "changes" | "terminals";

export interface SingleWindowDraftSession {
  projectId: number;
}

export const SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH =
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH;
export const SINGLE_WINDOW_SIDEBAR_MIN_WIDTH = 200;
export const SINGLE_WINDOW_SIDEBAR_MAX_WIDTH = 380;

export function formatStatusTabCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) {
    return "0";
  }
  if (count > 100) {
    return "100+";
  }
  return String(Math.floor(count));
}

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
    hiddenInAll: Boolean(project.hiddenInAll),
    pinnedAt: project.pinnedAt ?? null,
    lastIssueActivityAt: project.lastIssueActivityAt ?? null,
    defaultWorkflowId: project.defaultWorkflowId ?? null,
    createdAt: project.createdAt,
    codeWorkspaces,
  };
}

export function mergeSingleWindowProject(
  currentProjects: ProjectSummary[],
  nextProject: ProjectSummary,
): ProjectSummary[] {
  return mergeProjectPreservingOrder(currentProjects, nextProject);
}

export function applySelectedStatusFilter(
  nextValue: ExecutionActiveFilter | null,
  onSelectFilter: (filter: ExecutionActiveFilter) => void,
): void {
  if (nextValue) {
    onSelectFilter(nextValue);
  }
}

export function formatRelativeSessionTime(
  epochMs: number,
  t: (key: string, options?: Record<string, unknown>) => string,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) {
    return "";
  }
  return formatRelativeTime(
    epochMs,
    {
      justNow: t("singleWindow.timeJustNow"),
      minutesAgo: (count) => t("singleWindow.timeMinutes", { count }),
      hoursAgo: (count) => t("singleWindow.timeHours", { count }),
      daysAgo: (count) => t("singleWindow.timeDays", { count }),
      monthsAgo: (count) => t("singleWindow.timeMonths", { count }),
      yearsAgo: (count) => t("singleWindow.timeYears", { count }),
    },
    now,
  );
}
