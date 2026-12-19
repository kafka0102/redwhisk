import { isCompletedStandaloneSession } from "../agent-session-completed";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "../agent-session-commands";

export type LegacySingleWindowSessionStatusTab =
  | "running"
  | "review"
  | "completed";
export type SingleWindowSessionStatusTab =
  | "all"
  | "confirm"
  | "running"
  | "completed"
  | "review";
export type SingleWindowProjectScope = "all" | number;

export interface SingleWindowSessionStatusCounts {
  running: number;
  review: number;
  completed: number;
}

/**
 * 将单条会话映射到单窗口三态 Tab：
 * - 关联 Issue（issueId != null）：running -> "running"、review -> "review"、
 *   completed -> "completed"、backlog -> null（不入列）；issueStatus 缺失时按会话运行态回退。
 * - 独立 Session（issueId == null）：仅已归档完成（closed 且 logPath 位于归档目录）-> "completed"，
 *   其余（含重启后 stopped/crashed/未归档 closed）-> "running"，避免重启即误入已完成分组。
 */
export function getSingleWindowSessionStatusTab(
  session: AgentSessionListItem,
): LegacySingleWindowSessionStatusTab | null {
  if (session.issueId != null) {
    if (session.issueStatus === "running") {
      return "running";
    }
    if (session.issueStatus === "review") {
      return "review";
    }
    if (isTerminalIssueStatus(session.issueStatus)) {
      return "completed";
    }
    if (
      session.issueStatus === "backlog" ||
      session.issueStatus === "planning"
    ) {
      return null;
    }
    if (session.issueStatus === "blocked") {
      return session.status === "running" ? "running" : "completed";
    }
    return session.status === "running" ? "running" : "completed";
  }

  return isCompletedStandaloneSession(session) ? "completed" : "running";
}

export function filterSessionsByProjectScope(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  hiddenProjectIds?: ReadonlySet<number>,
): AgentSessionListItem[] {
  if (scope === "all") {
    if (hiddenProjectIds != null && hiddenProjectIds.size > 0) {
      return sessions.filter(
        (session) => !hiddenProjectIds.has(session.projectId),
      );
    }
    return [...sessions];
  }
  return sessions.filter((session) => session.projectId === scope);
}

export function countSessionsByStatusTab(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  hiddenProjectIds?: ReadonlySet<number>,
): SingleWindowSessionStatusCounts {
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  const counts: SingleWindowSessionStatusCounts = {
    running: 0,
    review: 0,
    completed: 0,
  };

  for (const session of scoped) {
    const tab = getSingleWindowSessionStatusTab(session);
    if (tab !== null) {
      counts[tab] += 1;
    }
  }

  return counts;
}

export function filterSessionsForTab(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  tab: LegacySingleWindowSessionStatusTab,
  hiddenProjectIds?: ReadonlySet<number>,
): AgentSessionListItem[] {
  return filterSessionsByProjectScope(sessions, scope, hiddenProjectIds).filter(
    (session) => getSingleWindowSessionStatusTab(session) === tab,
  );
}

const STATUS_TAB_FALLBACK_ORDER: readonly LegacySingleWindowSessionStatusTab[] =
  ["running", "review", "completed"];

export function isSessionInProjectScope(
  session: Pick<AgentSessionListItem, "projectId">,
  scope: SingleWindowProjectScope,
): boolean {
  return scope === "all" || session.projectId === scope;
}

export function resolveFallbackStatusTabForScope(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  currentTab: LegacySingleWindowSessionStatusTab,
  hiddenProjectIds?: ReadonlySet<number>,
): LegacySingleWindowSessionStatusTab {
  const counts = countSessionsByStatusTab(sessions, scope, hiddenProjectIds);
  if (counts[currentTab] > 0) {
    return currentTab;
  }
  return STATUS_TAB_FALLBACK_ORDER.find((tab) => counts[tab] > 0) ?? currentTab;
}
