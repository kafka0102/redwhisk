import type { AgentType } from "../../../../shared/agents/agent-type";
import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowSteerDeliveryMode,
} from "../../../../shared/commands/workflow-run-commands";
import { formatWorkflowNodeRunTag } from "../../../../shared/commands/workflow-run-node-id";
import type { AgentSessionListItem } from "../../agent-session-commands";
import {
  parseBlockingCategoryCounts,
  parseBlockingItems,
  parseWorkflowArtifacts,
} from "./team-collab-artifacts";
import type {
  TeamCollabMemberSlotItem,
  TeamCollabParsedGateResult,
  TeamCollabPendingSteer,
  TeamCollabSlotPhase,
} from "./team-collab-types";

export type AssembledMemberSlot = TeamCollabMemberSlotItem & {
  isFirstConversationSlot: boolean;
  pendingSteers: TeamCollabPendingSteer[];
};

const DEFAULT_AVATAR_COLOR = "#64748b";

/** 判定槽位对应 attempt（含历史重跑 attempt）是否以失败终结。 */
export function isTeamCollabAttemptFailed(
  slot: TeamCollabMemberSlotItem,
): boolean {
  return (
    slot.attemptOutcome === "failed" ||
    (slot.isLatestAttempt && slot.node.status === "failed")
  );
}

export function isJsonConversationSlot(
  slot: TeamCollabMemberSlotItem | undefined,
): boolean {
  if (!slot) return false;
  const isConversationNode =
    slot.node.nodeType === "agent" || slot.node.nodeType === "interactive";
  return (
    isConversationNode &&
    slot.displayMode !== "tui" &&
    slot.sessionId != null &&
    slot.sessionId > 0
  );
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

export function readString(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

export function readNumber(
  record: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export function readDeliveryMode(
  record: Record<string, unknown> | null,
): WorkflowSteerDeliveryMode | undefined {
  if (!record) return undefined;
  const val = record.deliveryMode;
  return val === "steered" || val === "sent" ? val : undefined;
}

export function mergeBlockingIntoGateResult(
  current: TeamCollabParsedGateResult,
  payload: Record<string, unknown> | null,
): TeamCollabParsedGateResult {
  if (!payload) return current;
  const blocking = parseBlockingItems(payload.blocking);
  const blockingCategoryCounts = parseBlockingCategoryCounts(
    payload.blockingCategoryCounts,
  );
  const nextBlocking =
    current.blocking && current.blocking.length > 0
      ? current.blocking
      : blocking;
  const nextCounts =
    current.blockingCategoryCounts &&
    Object.keys(current.blockingCategoryCounts).length > 0
      ? current.blockingCategoryCounts
      : blockingCategoryCounts;
  if (nextBlocking.length === 0 && Object.keys(nextCounts).length === 0) {
    return current;
  }
  return {
    ...current,
    ...(nextBlocking.length > 0 ? { blocking: nextBlocking } : {}),
    ...(Object.keys(nextCounts).length > 0
      ? { blockingCategoryCounts: nextCounts }
      : {}),
  };
}

function deriveAbbr(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 2).toUpperCase() : "AI";
}

export function resolveMemberAvatarMeta(
  memberId: number | null,
  memberName: string | null,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
  fallbackByName: boolean,
): { abbr: string; avatarColor: string } {
  let matched = memberId != null ? memberMap.get(memberId) : undefined;
  if (!matched && fallbackByName && memberName) {
    for (const candidate of memberMap.values()) {
      if (candidate.member.name.trim() === memberName) {
        matched = candidate;
        break;
      }
    }
  }
  const fallbackName = memberName ?? matched?.member.name ?? "";
  return {
    abbr: matched?.member.abbr.trim() || deriveAbbr(fallbackName),
    avatarColor: matched?.member.avatarColor.trim() || DEFAULT_AVATAR_COLOR,
  };
}

function resolveSlotPhase(
  node: WorkflowRunNodeRecord,
  isLatest: boolean,
): TeamCollabSlotPhase {
  if (!isLatest) return "settled";
  if (node.status === "running") return "streaming";
  if (node.status === "waiting_approval" || node.status === "failed") {
    return "gate";
  }
  return "settled";
}

function resolveInitialAttemptOutcome(
  node: WorkflowRunNodeRecord,
  isLatest: boolean,
): "succeeded" | "failed" | null {
  if (!isLatest) return null;
  if (node.status === "failed") return "failed";
  if (node.status === "succeeded") return "succeeded";
  return null;
}

function resolveMemberMeta(
  node: WorkflowRunNodeRecord,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
): {
  memberName: string;
  abbr: string;
  avatarColor: string;
  agentType: AgentType | null;
  displayMode: "json" | "tui" | null;
} {
  const sm =
    node.teamMemberId != null ? memberMap.get(node.teamMemberId) : undefined;
  const memberName = node.memberNameSnapshot ?? sm?.member.name ?? node.name;
  const abbr = sm?.member.abbr.trim() || deriveAbbr(memberName);
  const avatarColor = sm?.member.avatarColor.trim() || DEFAULT_AVATAR_COLOR;
  const agentType =
    node.agentTypeSnapshot ?? sm?.agentProfile?.agentType ?? null;
  const displayMode = sm?.agentProfile
    ? sm.agentProfile.mode === "tui"
      ? "tui"
      : "json"
    : null;
  return { memberName, abbr, avatarColor, agentType, displayMode };
}

export function buildMemberSlot(
  detail: WorkflowRunDetail,
  node: WorkflowRunNodeRecord,
  attempt: number,
  reworkCount: number,
  startedAtFallback: number | null,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
  sessionByRunNodeId: ReadonlyMap<string, AgentSessionListItem>,
  sessionById: ReadonlyMap<number, AgentSessionListItem>,
): AssembledMemberSlot {
  const isLatest = attempt === node.attempt;
  const meta = resolveMemberMeta(node, memberMap);
  const key = formatWorkflowNodeRunTag(detail.run.id, node.nodeId, attempt);
  const matchedSession =
    sessionByRunNodeId.get(key) ??
    (isLatest && node.sessionId != null
      ? sessionById.get(node.sessionId)
      : undefined);
  const sessionId = isLatest
    ? (node.sessionId ?? matchedSession?.sessionId ?? null)
    : (matchedSession?.sessionId ?? null);
  return {
    kind: "member_slot",
    id: `slot:${node.nodeId}:attempt:${attempt}`,
    nodeId: node.nodeId,
    attempt,
    reworkCount,
    isLatestAttempt: isLatest,
    isFirstConversationSlot: false,
    node,
    phase: resolveSlotPhase(node, isLatest),
    sessionId,
    memberName: meta.memberName,
    abbr: meta.abbr,
    avatarColor: meta.avatarColor,
    agentType: matchedSession?.agentType ?? meta.agentType,
    displayMode: matchedSession?.displayMode ?? meta.displayMode,
    startedAt: startedAtFallback ?? (isLatest ? node.startedAt : null),
    finishedAt: isLatest ? node.finishedAt : null,
    summary: isLatest ? node.summary : null,
    parsedGateResult: parseWorkflowArtifacts(isLatest ? node.gateResult : null),
    waitingReason: isLatest ? node.waitingReason : null,
    gateReason: isLatest ? node.gateReason : null,
    attemptOutcome: resolveInitialAttemptOutcome(node, isLatest),
    embeddedSteers: [],
    pendingSteers: [],
  };
}
