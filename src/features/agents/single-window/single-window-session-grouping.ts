import type { AgentSessionListItem } from "../agent-session-commands";

export type SingleWindowSessionStatusTab = "running" | "review" | "completed";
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
 * - 独立 Session（issueId == null）：running -> "running"，其余（closed/crashed/stopped）-> "completed"。
 */
export function getSingleWindowSessionStatusTab(
  session: AgentSessionListItem,
): SingleWindowSessionStatusTab | null {
  if (session.issueId != null) {
    if (session.issueStatus === "running") {
      return "running";
    }
    if (session.issueStatus === "review") {
      return "review";
    }
    if (session.issueStatus === "completed") {
      return "completed";
    }
    if (session.issueStatus === "backlog") {
      return null;
    }
    return session.status === "running" ? "running" : "completed";
  }

  return session.status === "running" ? "running" : "completed";
}

export function filterSessionsByProjectScope(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
): AgentSessionListItem[] {
  if (scope === "all") {
    return [...sessions];
  }
  return sessions.filter((session) => session.projectId === scope);
}

export function countSessionsByStatusTab(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
): SingleWindowSessionStatusCounts {
  const scoped = filterSessionsByProjectScope(sessions, scope);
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
  tab: SingleWindowSessionStatusTab,
): AgentSessionListItem[] {
  return filterSessionsByProjectScope(sessions, scope).filter(
    (session) => getSingleWindowSessionStatusTab(session) === tab,
  );
}
