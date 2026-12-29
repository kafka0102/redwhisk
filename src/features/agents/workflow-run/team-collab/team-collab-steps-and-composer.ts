import { canSteerRunningTurnForAgent } from "../../composer/steer-running-turn";
import type { IssueStatus } from "../../agent-session-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import type {
  ResolveTeamCollabComposerStateInput,
  TeamCollabComposerState,
  TeamCollabDirectiveMember,
  TeamCollabLiveActivity,
  TeamCollabMemberSlotItem,
  TeamCollabSlotPhase,
} from "./team-collab-types";

export interface TeamCollabStickyTarget {
  label: string;
  summary: string;
  node: WorkflowRunNodeRecord;
  sessionId: number | null;
}

/** 解析顶部吸顶「正在处理」条的展示目标；无运行中 Turn 或 script 时返回 null。 */
export function resolveTeamCollabStickyTarget(input: {
  detail: WorkflowRunDetail;
  slots: readonly TeamCollabMemberSlotItem[];
  liveActivityByNodeId: Readonly<Record<string, TeamCollabLiveActivity>>;
  liveStreamReceivingLabel: string;
  scriptRunningLabel: string;
}): TeamCollabStickyTarget | null {
  const {
    detail,
    slots,
    liveActivityByNodeId,
    liveStreamReceivingLabel,
    scriptRunningLabel,
  } = input;
  for (const slot of slots) {
    if (
      slot.phase === "streaming" &&
      (slot.node.nodeType === "agent" || slot.node.nodeType === "interactive")
    ) {
      const activity = liveActivityByNodeId[`${detail.run.id}:${slot.nodeId}`];
      if (activity?.isTurnRunning) {
        return {
          label: slot.memberName,
          summary: activity.summary ?? liveStreamReceivingLabel,
          node: slot.node,
          sessionId: slot.sessionId,
        };
      }
    }
  }
  const runningScript = detail.nodes.find(
    (n) => n.status === "running" && n.nodeType === "script",
  );
  if (runningScript) {
    return {
      label: runningScript.memberNameSnapshot ?? runningScript.name,
      summary: scriptRunningLabel,
      node: runningScript,
      sessionId: null,
    };
  }
  return null;
}

export const SLOT_DOT_CLASS_BY_PHASE: Record<TeamCollabSlotPhase, string> = {
  streaming: "tf-avatar__dot--live",
  gate: "tf-avatar__dot--gate",
  settled: "tf-avatar__dot--done",
};

/** 格式化协作流卡片的时间戳，无有效正数时间戳时返回空串。 */
export function formatCollabTime(
  timeMs: number | null | undefined,
  locale: string,
): string {
  if (timeMs == null || !Number.isFinite(timeMs) || timeMs <= 0) {
    return "";
  }
  return new Date(timeMs).toLocaleTimeString(
    locale === "zh" ? "zh-CN" : "en-US",
    { hour12: false },
  );
}

function resolveDirectiveAccess(
  detail: WorkflowRunDetail | null,
  issueStatus: IssueStatus | null | undefined,
): {
  canSendDirective: boolean;
  directiveMembers: TeamCollabDirectiveMember[];
  leaderMember: TeamCollabDirectiveMember | null;
  routeAllToLeader: boolean;
  pickerMember: TeamCollabDirectiveMember | null;
  isTerminalIssue: boolean;
} {
  if (!detail) {
    return {
      canSendDirective: false,
      directiveMembers: [],
      leaderMember: null,
      routeAllToLeader: false,
      pickerMember: null,
      isTerminalIssue: false,
    };
  }
  const team = detail.run.snapshot.execution.team;
  const rawMembers = detail.run.snapshot.execution.members;
  const leaderId = team?.enableLeader ? team.leaderMemberId : null;
  const directiveMembers: TeamCollabDirectiveMember[] = rawMembers.map(
    (entry) => {
      const m = entry.member;
      const trimmedName = m.name.trim();
      return {
        id: m.id,
        name: m.name,
        abbr: m.abbr.trim() || trimmedName.slice(0, 2).toUpperCase() || "AI",
        avatarColor: m.avatarColor.trim() || "#64748b",
        isLeader: leaderId != null && m.id === leaderId,
        agentProfileId: m.agentProfileId ?? entry.agentProfile?.id ?? null,
        agentProfileName: entry.agentProfile?.name ?? null,
        agentType: entry.agentProfile?.agentType ?? null,
        defaultModel: m.defaultModel ?? null,
      };
    },
  );
  const isTerminalIssue =
    issueStatus === "completed" || issueStatus === "cancelled";
  const canSendDirective =
    directiveMembers.length > 0 &&
    detail.run.status !== "cancelled" &&
    !(detail.run.status === "completed" && isTerminalIssue);
  const leaderMember =
    leaderId != null
      ? (directiveMembers.find((m) => m.id === leaderId) ?? null)
      : null;
  const routeAllToLeader = canSendDirective && leaderMember != null;
  const runningNode = detail.nodes.find((n) => n.status === "running");
  const activeMember =
    runningNode?.teamMemberId != null
      ? (directiveMembers.find((m) => m.id === runningNode.teamMemberId) ??
        null)
      : null;
  const pickerMember =
    leaderMember ??
    activeMember ??
    directiveMembers.find((m) => m.agentProfileId != null) ??
    null;
  return {
    canSendDirective,
    directiveMembers,
    leaderMember,
    routeAllToLeader,
    pickerMember,
    isTerminalIssue,
  };
}

export interface ActiveMentionQuery {
  startIndex: number;
  endIndex: number;
  query: string;
}

const MENTION_QUERY_RE = /(?:^|\s)@([^\s@]*)$/;

export function detectActiveMentionQuery(
  text: string,
  cursorPosition: number | null,
): ActiveMentionQuery | null {
  const cursor =
    cursorPosition == null
      ? text.length
      : Math.max(0, Math.min(cursorPosition, text.length));
  const prefix = text.slice(0, cursor);
  const match = MENTION_QUERY_RE.exec(prefix);
  if (!match) return null;
  const atOffset = prefix.lastIndexOf("@");
  return {
    startIndex: atOffset,
    endIndex: cursor,
    query: match[1],
  };
}

export interface ParsedDirectiveMention {
  member: TeamCollabDirectiveMember;
  prompt: string;
}

export function parseDirectiveMention(
  text: string,
  members: readonly TeamCollabDirectiveMember[],
): ParsedDirectiveMention | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("@") || members.length === 0) {
    return null;
  }
  const sorted = [...members].sort((a, b) => b.name.length - a.name.length);
  for (const member of sorted) {
    const token = `@${member.name}`;
    if (!trimmed.startsWith(token)) continue;
    const rest = trimmed.slice(token.length);
    if (rest.length === 0 || !/^\s/.test(rest)) continue;
    return { member, prompt: rest.trim() };
  }
  return null;
}

function buildDisabledComposerState(
  reason: TeamCollabComposerState["reason"],
  mode: "disabled_status" | "disabled_unsupported" = "disabled_status",
  overrides: Partial<TeamCollabComposerState> = {},
): TeamCollabComposerState {
  return {
    mode,
    disabled: true,
    canSendDirective: false,
    directiveMembers: [],
    targetNodeId: null,
    targetSessionId: null,
    targetMemberName: null,
    targetAgentType: null,
    targetDisplayMode: null,
    reason,
    ...overrides,
  };
}

/**
 * 判定小队协作流底部统一 Composer 的交互模式与 `@成员` 指令可用性。
 */
export function resolveTeamCollabComposerState(
  input: ResolveTeamCollabComposerStateInput,
): TeamCollabComposerState {
  const { detail, feed, sessions, activeTurnBusy, issueStatus } = input;
  const { isTerminalIssue, ...directive } = resolveDirectiveAccess(
    detail,
    issueStatus,
  );
  if (!detail) {
    return buildDisabledComposerState(
      "no_detail",
      "disabled_status",
      directive,
    );
  }
  if (
    detail.run.status === "cancelled" ||
    (detail.run.status === "completed" && isTerminalIssue)
  ) {
    return buildDisabledComposerState(
      "run_terminal",
      "disabled_status",
      directive,
    );
  }
  if (
    detail.run.status === "failed" ||
    detail.run.status === "waiting_approval" ||
    detail.run.status === "completed"
  ) {
    if (directive.routeAllToLeader && directive.leaderMember != null) {
      return {
        mode: "directive_leader",
        disabled: false,
        ...directive,
        targetNodeId: null,
        targetSessionId: null,
        targetMemberName: directive.leaderMember.name,
        targetAgentType: directive.leaderMember.agentType ?? null,
        targetDisplayMode: null,
        reason: "directive_leader_ready",
      };
    }
    const parkedReason =
      detail.run.status === "failed"
        ? "run_failed_parked"
        : detail.run.status === "waiting_approval"
          ? "run_waiting_approval"
          : "run_completed_review";
    return buildDisabledComposerState(
      parkedReason,
      "disabled_status",
      directive,
    );
  }
  if (detail.run.status !== "running") {
    return buildDisabledComposerState(
      "run_terminal",
      "disabled_status",
      directive,
    );
  }
  const runningNode = detail.nodes.find((n) => n.status === "running");
  if (!runningNode) {
    return buildDisabledComposerState(
      "no_running_node",
      "disabled_status",
      directive,
    );
  }
  if (
    runningNode.nodeType !== "agent" &&
    runningNode.nodeType !== "interactive"
  ) {
    return buildDisabledComposerState("non_steerable_node", "disabled_status", {
      ...directive,
      targetNodeId: runningNode.nodeId,
      targetMemberName: runningNode.name,
    });
  }

  const slot = feed.find(
    (item): item is TeamCollabMemberSlotItem =>
      item.kind === "member_slot" &&
      item.nodeId === runningNode.nodeId &&
      item.attempt === runningNode.attempt,
  );
  const sessionId = runningNode.sessionId ?? slot?.sessionId ?? null;
  if (sessionId == null || sessionId <= 0) {
    return buildDisabledComposerState(
      "synthetic_or_missing_session",
      "disabled_status",
      {
        ...directive,
        targetNodeId: runningNode.nodeId,
        targetMemberName:
          slot?.memberName ??
          runningNode.memberNameSnapshot ??
          runningNode.name,
      },
    );
  }

  const session = sessions.find((s) => s.sessionId === sessionId);
  const displayMode = session?.displayMode ?? slot?.displayMode ?? "json";
  const agentType =
    session?.agentType ?? slot?.agentType ?? runningNode.agentTypeSnapshot;
  const memberName =
    slot?.memberName ?? runningNode.memberNameSnapshot ?? runningNode.name;

  if (displayMode === "tui") {
    return buildDisabledComposerState("tui_mode", "disabled_unsupported", {
      ...directive,
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: "tui",
    });
  }

  if (runningNode.nodeType === "interactive") {
    const isBusy = activeTurnBusy ?? session?.isTurnRunning ?? false;
    if (!isBusy) {
      return {
        mode: "interactive_idle",
        disabled: false,
        ...directive,
        targetNodeId: runningNode.nodeId,
        targetSessionId: sessionId,
        targetMemberName: memberName,
        targetAgentType: agentType,
        targetDisplayMode: displayMode,
        reason: "interactive_ready",
      };
    }
  }

  if (agentType != null && canSteerRunningTurnForAgent(agentType)) {
    return {
      mode: "steer",
      disabled: false,
      ...directive,
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: displayMode,
      reason: "steer_ready",
    };
  }

  return buildDisabledComposerState(
    "provider_unsupported",
    "disabled_unsupported",
    {
      ...directive,
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: displayMode,
    },
  );
}
