import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  TeamMemberCardItem,
  TeamMemberCardStatus,
} from "../session-side-panel/session-team-members-panel";
import {
  getSubagentIdFromWorkspaceTab,
  parseMemberTabSessionId,
  parseSubagentTabTarget,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";

export interface TeamSubagentContextInput {
  isTeamMode: boolean;
  currentSessionId: number | null;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  teamMembers?: readonly TeamMemberCardItem[];
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
}

export interface TeamSubagentOwnerMeta {
  ownerLabel: string | null;
  ownerTitle: string | null;
  ownerStatus: TeamMemberCardStatus | null;
}

export interface TeamSubagentContext extends TeamSubagentOwnerMeta {
  targetSessionId: number | null;
  activeSubagentId: string | null;
  contextKey: string;
}

/**
 * 解析小队成员所属 Agent 展示名、悬停标题与状态：
 * 优先级 `member.memberName -> session.agentProfileName -> member.name`；
 * 当节点名与展示名不同时悬停标题拼接 `${nodeName} · ${ownerLabel}`。
 */
export function resolveTeamMemberOwnerMeta(
  member: TeamMemberCardItem | null | undefined,
  session: AgentSessionListItem | null | undefined,
): TeamSubagentOwnerMeta {
  const sessionAgentName = session?.agentProfileName?.trim() || null;
  if (!member) {
    return {
      ownerLabel: sessionAgentName,
      ownerTitle: sessionAgentName,
      ownerStatus: null,
    };
  }
  const nodeName = member.name.trim() || null;
  const ownerLabel = member.memberName?.trim() || sessionAgentName || nodeName;
  const ownerTitle =
    nodeName && nodeName !== ownerLabel
      ? `${nodeName} · ${ownerLabel}`
      : ownerLabel;
  return {
    ownerLabel,
    ownerTitle,
    ownerStatus: member.status,
  };
}

/**
 * 解析右侧 Subagent 面板当前跟随的上下文 Session 与所属 Agent 元信息。
 * 非小队模式直返 currentSessionId；小队模式按
 * `subagent:session:<sid>:<subId>` > `member:<sid>` > 首个运行中成员解析。
 */
export function resolveTeamSubagentContext({
  isTeamMode,
  currentSessionId,
  activeWorkspaceTab,
  teamMembers,
  sessionsById,
}: TeamSubagentContextInput): TeamSubagentContext {
  const rawSubagentKey = getSubagentIdFromWorkspaceTab(activeWorkspaceTab);
  if (!isTeamMode) {
    return {
      targetSessionId: currentSessionId,
      activeSubagentId: rawSubagentKey,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey:
        currentSessionId != null ? `session:${currentSessionId}` : "none",
    };
  }

  const parsedSubagent =
    rawSubagentKey !== null ? parseSubagentTabTarget(rawSubagentKey) : null;
  if (parsedSubagent && parsedSubagent.sourceSessionId !== null) {
    const targetSessionId = parsedSubagent.sourceSessionId;
    const member = teamMembers?.find((m) => m.sessionId === targetSessionId);
    const owner = resolveTeamMemberOwnerMeta(
      member,
      sessionsById.get(targetSessionId),
    );
    return {
      targetSessionId,
      activeSubagentId: parsedSubagent.subagentId,
      ...owner,
      contextKey: `team:${targetSessionId}`,
    };
  }

  const memberTabSessionId = parseMemberTabSessionId(activeWorkspaceTab);
  if (memberTabSessionId !== null) {
    const member = teamMembers?.find((m) => m.sessionId === memberTabSessionId);
    const owner = resolveTeamMemberOwnerMeta(
      member,
      sessionsById.get(memberTabSessionId),
    );
    return {
      targetSessionId: memberTabSessionId,
      activeSubagentId: null,
      ...owner,
      contextKey: `team:${memberTabSessionId}`,
    };
  }

  const runningMember = teamMembers?.find(
    (m): m is TeamMemberCardItem & { sessionId: number } =>
      m.status === "running" && m.sessionId != null && m.sessionId > 0,
  );
  if (runningMember) {
    const targetSessionId = runningMember.sessionId;
    const owner = resolveTeamMemberOwnerMeta(
      runningMember,
      sessionsById.get(targetSessionId),
    );
    return {
      targetSessionId,
      activeSubagentId: null,
      ...owner,
      contextKey: `team:${targetSessionId}`,
    };
  }

  return {
    targetSessionId: null,
    activeSubagentId: null,
    ownerLabel: null,
    ownerTitle: null,
    ownerStatus: null,
    contextKey: "team:none",
  };
}
