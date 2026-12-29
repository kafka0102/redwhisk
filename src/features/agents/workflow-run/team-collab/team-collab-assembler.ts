import type {
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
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
import {
  reconcileDirectivePairingAndActions,
  shouldMergeRejectAndRework,
} from "./team-collab-feed-reconcile";
import {
  buildMemberSlot,
  isJsonConversationSlot,
  isPlainRecord,
  mergeBlockingIntoGateResult,
  readDeliveryMode,
  readNumber,
  readString,
  type AssembledMemberSlot,
} from "./team-collab-slot-helpers";
import type {
  AssembleTeamCollabFeedInput,
  TeamCollabFeedItem,
} from "./team-collab-types";

export { resolveTeamCollabComposerState } from "./team-collab-steps-and-composer";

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

  const sortedEvents = [...events].sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < sortedEvents.length; i += 1) {
    const evt = sortedEvents[i];
    if (
      i + 1 < sortedEvents.length &&
      shouldMergeRejectAndRework(evt, sortedEvents[i + 1])
    ) {
      continue;
    }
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
        if (!slot.isLatestAttempt) {
          slot.attemptOutcome =
            evt.eventType === "node_failed" ? "failed" : "succeeded";
          slot.finishedAt = slot.finishedAt ?? evt.createdAt;
          if (payload) {
            slot.summary = slot.summary ?? readString(payload, "summary");
            if (evt.eventType === "node_failed") {
              slot.waitingReason =
                slot.waitingReason ?? readString(payload, "waitingReason");
              slot.gateReason =
                slot.gateReason ?? readString(payload, "gateReason");
            }
            if (slot.parsedGateResult.artifacts.length === 0) {
              slot.parsedGateResult = parseWorkflowArtifacts(payload);
            }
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

  return reconcileDirectivePairingAndActions(
    feed,
    sortedEvents,
    nodeById,
    memberMap,
    detail.run.snapshot.execution.team?.leaderMemberId ?? null,
  );
}
