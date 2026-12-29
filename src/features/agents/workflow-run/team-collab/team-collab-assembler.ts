import type { AgentType } from "../../../../shared/agents/agent-type";
import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
  WorkflowSteerDeliveryMode,
} from "../../../../shared/commands/workflow-run-commands";
import { formatWorkflowNodeRunTag } from "../../../../shared/commands/workflow-run-node-id";
import type { AgentSessionListItem } from "../../agent-session-commands";
import { isTemplateDisabledReason } from "../workflow-run-node-labels";
import {
  parseBlockingCategoryCounts,
  parseBlockingItems,
  parseWorkflowArtifacts,
} from "./team-collab-artifacts";
import {
  collectCompletedDirectiveSeqByRound,
  ensureBarrierItem,
  finalizeExtendedCollabFeed,
  isBarrierNodeType,
  processExtendedWorkflowEvent,
  type DirectiveAssemblyContext,
} from "./team-collab-directive-assembler";
import type {
  AssembleTeamCollabFeedInput,
  TeamCollabFeedItem,
  TeamCollabMemberSlotItem,
  TeamCollabParsedGateResult,
  TeamCollabPendingSteer,
  TeamCollabSlotPhase,
} from "./team-collab-types";

type AssembledMemberSlot = TeamCollabMemberSlotItem & {
  isFirstConversationSlot: boolean;
  pendingSteers: TeamCollabPendingSteer[];
};

export { resolveTeamCollabComposerState } from "./team-collab-steps-and-composer";

function isJsonConversationSlot(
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function readString(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function readNumber(
  record: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function readDeliveryMode(
  record: Record<string, unknown> | null,
): WorkflowSteerDeliveryMode | undefined {
  if (!record) return undefined;
  const val = record.deliveryMode;
  return val === "steered" || val === "sent" ? val : undefined;
}

function mergeBlockingIntoGateResult(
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
  const avatarColor = sm?.member.avatarColor.trim() || "#64748b";
  const agentType =
    node.agentTypeSnapshot ?? sm?.agentProfile?.agentType ?? null;
  const displayMode = sm?.agentProfile
    ? sm.agentProfile.mode === "tui"
      ? "tui"
      : "json"
    : null;
  return { memberName, abbr, avatarColor, agentType, displayMode };
}

function buildMemberSlot(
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
    embeddedSteers: [],
    pendingSteers: [],
  };
}

/**
 * 结合 WorkflowRunDetail、持久化和实时事件、关联会话及乐观插话，
 * 装配多 Agent 统一评论式时间线。
 */
export function assembleTeamCollabFeed(
  input: AssembleTeamCollabFeedInput,
): TeamCollabFeedItem[] {
  const {
    detail,
    events,
    sessions,
    pendingSteers = [],
    planRevisions = [],
    childIssues = [],
  } = input;
  const memberMap = new Map(
    detail.run.snapshot.execution.members.map((m) => [m.member.id, m]),
  );
  const nodeById = new Map(detail.nodes.map((n) => [n.nodeId, n]));
  const revisionById = new Map(planRevisions.map((r) => [r.id, r]));
  const sessionByRunNodeId = new Map<string, AgentSessionListItem>();
  const sessionById = new Map<number, AgentSessionListItem>();
  for (const s of sessions) {
    sessionById.set(s.sessionId, s);
    if (s.workflowRunNodeId) sessionByRunNodeId.set(s.workflowRunNodeId, s);
  }

  const feed: TeamCollabFeedItem[] = [];
  const initialPromptText = detail.initialPrompt?.trim() ?? "";
  const hasPinnedInitialPrompt = initialPromptText.length > 0;
  if (hasPinnedInitialPrompt) {
    feed.push({
      kind: "initial_prompt",
      id: `initial-prompt:${detail.run.id}`,
      text: initialPromptText,
      timestamp: detail.run.startedAt,
      sourceSessionId: detail.run.anchorSessionId,
    });
  }
  const slotByKey = new Map<string, AssembledMemberSlot>();
  const persistedSteerCounts = new Map<string, number>();
  const extCtx: DirectiveAssemblyContext = {
    detail,
    memberMap,
    nodeById,
    revisionById,
    emittedRevisionIds: new Set<number>(),
    completedDirectiveSeqByRound: collectCompletedDirectiveSeqByRound(events),
    childIssues,
    barrierByKey: new Map(),
    feed,
  };

  const ensureSlot = (
    node: WorkflowRunNodeRecord,
    attempt: number,
    reworkCount: number,
    startedAtFallback: number | null,
  ): AssembledMemberSlot => {
    const key = `${node.nodeId}:${attempt}`;
    const existing = slotByKey.get(key);
    if (existing) {
      if (existing.startedAt == null && startedAtFallback != null) {
        existing.startedAt = startedAtFallback;
      }
      return existing;
    }
    const slot = buildMemberSlot(
      detail,
      node,
      attempt,
      reworkCount,
      startedAtFallback,
      memberMap,
      sessionByRunNodeId,
      sessionById,
    );
    slotByKey.set(key, slot);
    feed.push(slot);
    return slot;
  };

  for (const evt of [...events].sort((a, b) => a.seq - b.seq)) {
    processEvent(evt);
  }

  function processEvent(evt: WorkflowRunEventRecord): void {
    if (processExtendedWorkflowEvent(evt, extCtx)) {
      return;
    }
    const payload = isPlainRecord(evt.payload) ? evt.payload : null;
    const node = evt.nodeId ? nodeById.get(evt.nodeId) : undefined;
    switch (evt.eventType) {
      case "node_started":
      case "gate_waiting": {
        if (!node) return;
        if (isBarrierNodeType(node)) {
          ensureBarrierItem(extCtx, node, evt.createdAt);
          return;
        }
        const slot = ensureSlot(
          node,
          evt.attempt,
          evt.reworkCount,
          evt.createdAt,
        );
        if (evt.eventType === "gate_waiting") {
          slot.parsedGateResult = mergeBlockingIntoGateResult(
            slot.parsedGateResult,
            payload,
          );
        }
        return;
      }
      case "node_succeeded":
      case "node_failed": {
        if (!node) return;
        if (isBarrierNodeType(node)) {
          const item = ensureBarrierItem(extCtx, node, evt.createdAt);
          item.summary = item.summary ?? readString(payload, "summary");
          return;
        }
        const slot = ensureSlot(node, evt.attempt, evt.reworkCount, null);
        if (!slot.isLatestAttempt && payload) {
          slot.summary = slot.summary ?? readString(payload, "summary");
          slot.finishedAt = slot.finishedAt ?? evt.createdAt;
          if (slot.parsedGateResult.artifacts.length === 0) {
            slot.parsedGateResult = parseWorkflowArtifacts(payload);
          }
        }
        return;
      }
      case "node_skipped": {
        const reason =
          readString(payload, "skipReason") ?? node?.skipReason ?? null;
        if (isTemplateDisabledReason(reason)) return;
        feed.push({
          kind: "engine_handoff",
          id: `handoff:${evt.seq}`,
          eventType: "node_skipped",
          nodeId: evt.nodeId,
          attempt: evt.attempt,
          timestamp: evt.createdAt,
          nodeName: node?.name ?? evt.nodeId,
          targetNodeId: null,
          targetNodeName: null,
          action: null,
          reason,
          trigger: null,
        });
        return;
      }
      case "rework":
      case "gate_decided": {
        const targetNodeId = readString(payload, "targetNodeId");
        const targetNode = targetNodeId
          ? nodeById.get(targetNodeId)
          : undefined;
        const blocking =
          evt.eventType === "rework"
            ? parseBlockingItems(payload?.blocking)
            : [];
        const blockingCategoryCounts =
          evt.eventType === "rework"
            ? parseBlockingCategoryCounts(payload?.blockingCategoryCounts)
            : {};
        feed.push({
          kind: "engine_handoff",
          id: `handoff:${evt.seq}`,
          eventType: evt.eventType,
          nodeId: evt.nodeId,
          attempt: evt.attempt,
          timestamp: evt.createdAt,
          nodeName: node?.name ?? evt.nodeId,
          targetNodeId,
          targetNodeName: targetNode?.name ?? targetNodeId,
          action: readString(payload, "action"),
          reason: readString(payload, "reason"),
          trigger: readString(payload, "trigger"),
          ...(blocking.length > 0 ? { blocking } : {}),
          ...(Object.keys(blockingCategoryCounts).length > 0
            ? { blockingCategoryCounts }
            : {}),
        });
        return;
      }
      case "user_steer": {
        if (!evt.nodeId) return;
        const message = readString(payload, "message") ?? "";
        const targetMemberName =
          readString(payload, "targetMemberName") ??
          node?.memberNameSnapshot ??
          node?.name ??
          "";
        const deliveryMode = readDeliveryMode(payload);
        const deliveredAt = readNumber(payload, "deliveredAt") ?? evt.createdAt;
        const slot = node
          ? ensureSlot(node, evt.attempt, evt.reworkCount, null)
          : undefined;
        if (slot) {
          slot.embeddedSteers.push({
            id: `steer-event-${evt.seq}`,
            message,
            deliveredAt,
            deliveryMode,
            targetMemberName,
          });
        }
        if (!isJsonConversationSlot(slot)) {
          feed.push({
            kind: "user_steer",
            id: `user-steer:${evt.seq}`,
            nodeId: evt.nodeId,
            attempt: evt.attempt,
            message,
            targetMemberName,
            timestamp: deliveredAt,
            receiptStatus: "delivered",
            deliveryMode,
          });
        }
        const dedupeKey = `${evt.nodeId}\0${evt.attempt}\0${message.trim()}`;
        persistedSteerCounts.set(
          dedupeKey,
          (persistedSteerCounts.get(dedupeKey) ?? 0) + 1,
        );
        return;
      }
      case "run_started":
      case "run_finished":
        return;
    }
  }

  for (const node of [...detail.nodes].sort(
    (a, b) => a.nodeOrder - b.nodeOrder,
  )) {
    if (isBarrierNodeType(node)) continue;
    const isActiveOrDecided =
      node.status === "running" ||
      node.status === "waiting_approval" ||
      node.status === "failed" ||
      node.status === "succeeded";
    if (isActiveOrDecided && node.attempt > 0) {
      ensureSlot(node, node.attempt, node.reworkCount, node.startedAt);
    }
  }

  finalizeExtendedCollabFeed(extCtx);

  if (!hasPinnedInitialPrompt) {
    let assignedFirstConversationSlot = false;
    for (const item of feed) {
      if (item.kind !== "member_slot") continue;
      const isConversationNode =
        item.node.nodeType === "agent" || item.node.nodeType === "interactive";
      if (isConversationNode && !assignedFirstConversationSlot) {
        item.isFirstConversationSlot = true;
        assignedFirstConversationSlot = true;
      }
    }
  }

  for (const pending of pendingSteers) {
    const dedupeKey = `${pending.nodeId}\0${pending.attempt}\0${pending.message.trim()}`;
    if (pending.status === "delivering") {
      const remaining = persistedSteerCounts.get(dedupeKey) ?? 0;
      if (remaining > 0) {
        persistedSteerCounts.set(dedupeKey, remaining - 1);
        continue;
      }
    }
    const targetSlot = slotByKey.get(`${pending.nodeId}:${pending.attempt}`);
    if (targetSlot) {
      targetSlot.pendingSteers.push(pending);
    }
    if (!isJsonConversationSlot(targetSlot)) {
      feed.push({
        kind: "user_steer",
        id: `pending-steer:${pending.clientId}`,
        nodeId: pending.nodeId,
        attempt: pending.attempt,
        message: pending.message.trim(),
        targetMemberName: pending.targetMemberName,
        timestamp: pending.createdAt,
        receiptStatus: pending.status,
        clientId: pending.clientId,
        errorMessage: pending.errorMessage,
        ...(pending.attachments ? { attachments: pending.attachments } : {}),
      });
    }
  }

  return feed;
}
