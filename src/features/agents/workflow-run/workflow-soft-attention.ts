import type {
  WorkflowRunDetail,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isAgentTurnActivelyRunning } from "../agent-session-formatters";
import {
  isSyntheticWorkflowSessionId,
  parseWorkflowRunId,
  resolveActiveNode,
} from "./workflow-run-projection";

export interface WorkflowRunSoftAttentionSnapshot {
  runStatus: WorkflowRunStatus;
  activeNodeId: string | null;
  interactiveSessionId: number | null;
  interactiveRunning: boolean;
  interactiveAttention: AgentSessionListItem["attention"] | null;
  runningDirectiveIds: ReadonlySet<number>;
}

export interface ReconcileWorkflowSoftAttentionInput {
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>;
  projectedSessions: readonly AgentSessionListItem[];
  allSessions?: readonly AgentSessionListItem[];
  previousSnapshotByRunId: ReadonlyMap<
    number,
    WorkflowRunSoftAttentionSnapshot
  >;
  currentCompletedSoftTriggerSessionIds: ReadonlySet<number>;
  currentSoftUnreadSyntheticIds: ReadonlySet<number>;
  focusedSessionId: number | null;
  previousFocusedSessionId: number | null;
  isWindowFocused: boolean;
  previousWindowFocused: boolean;
}

export interface ReconcileWorkflowSoftAttentionResult {
  nextSnapshotByRunId: Map<number, WorkflowRunSoftAttentionSnapshot>;
  nextCompletedSoftTriggerSessionIds: ReadonlySet<number>;
  nextSoftUnreadSyntheticIds: ReadonlySet<number>;
}

function isActiveWorkflowStatus(
  status: WorkflowRunStatus | undefined,
): boolean {
  return (
    status === "running" || status === "waiting_approval" || status === "failed"
  );
}

function areIdSetsEqual(
  a: ReadonlySet<number>,
  b: ReadonlySet<number>,
): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function applySetDelta(
  prev: ReadonlySet<number>,
  activeKeys: ReadonlySet<number>,
  toAdd: ReadonlySet<number>,
  toRemove: ReadonlySet<number>,
): ReadonlySet<number> {
  const next = new Set<number>();
  for (const id of prev) {
    if (activeKeys.has(id) && !toRemove.has(id)) {
      next.add(id);
    }
  }
  for (const id of toAdd) {
    next.add(id);
  }
  return areIdSetsEqual(prev, next) ? prev : next;
}

function hasNewId(
  next: ReadonlySet<number>,
  prev: ReadonlySet<number>,
): boolean {
  for (const id of next) {
    if (!prev.has(id)) {
      return true;
    }
  }
  return false;
}

function hasRemovedId(
  prev: ReadonlySet<number>,
  next: ReadonlySet<number>,
): boolean {
  for (const id of prev) {
    if (!next.has(id)) {
      return true;
    }
  }
  return false;
}

/**
 * 追踪每个主 Run 的完成跃迁、活跃 interactive 节点 Turn/attention 边沿与 Directive 生命周期：
 * - 正数 displayId 写入 completedSoftTriggerSessionIds 交由 useExecutionAttention 协调；
 * - 负数 -run.id 合成卡写入 softUnreadSyntheticIds。
 */
export function reconcileWorkflowSoftAttentionSnapshot({
  runsByDisplaySessionId,
  projectedSessions,
  allSessions,
  previousSnapshotByRunId,
  currentCompletedSoftTriggerSessionIds,
  currentSoftUnreadSyntheticIds,
  focusedSessionId,
  previousFocusedSessionId,
  isWindowFocused,
  previousWindowFocused,
}: ReconcileWorkflowSoftAttentionInput): ReconcileWorkflowSoftAttentionResult {
  const sourceSessions = allSessions ?? projectedSessions;
  const sessionsById = new Map<number, AgentSessionListItem>();
  const ownedDirectiveIdsByRunId = new Map<number, Set<number>>();
  for (const session of sourceSessions) {
    sessionsById.set(session.sessionId, session);
    if (session.sessionKind !== "subagent") {
      continue;
    }
    const rid = parseWorkflowRunId(session.workflowRunNodeId);
    if (rid == null) {
      continue;
    }
    let set = ownedDirectiveIdsByRunId.get(rid);
    if (!set) {
      set = new Set<number>();
      ownedDirectiveIdsByRunId.set(rid, set);
    }
    set.add(session.sessionId);
  }

  const issueStatusBySessionId = new Map<
    number,
    AgentSessionListItem["issueStatus"]
  >();
  for (const session of projectedSessions) {
    issueStatusBySessionId.set(session.sessionId, session.issueStatus);
  }

  const nextSnapshotByRunId = new Map<
    number,
    WorkflowRunSoftAttentionSnapshot
  >();
  const activeRealKeys = new Set<number>();
  const activeSyntheticKeys = new Set<number>();
  const toAddReal = new Set<number>();
  const toRemoveReal = new Set<number>();
  const toAddSynthetic = new Set<number>();
  const toRemoveSynthetic = new Set<number>();

  for (const [rawDisplayId, detail] of Object.entries(runsByDisplaySessionId)) {
    const displayId = Number(rawDisplayId);
    const runId = detail.run.id;
    const nextStatus = detail.run.status;
    const prev = previousSnapshotByRunId.get(runId);

    const activeNode = resolveActiveNode(detail);
    const nextActiveNodeId = activeNode?.nodeId ?? null;
    const isActiveInteractive =
      activeNode?.nodeType === "interactive" &&
      activeNode.status === "running" &&
      activeNode.sessionId != null;
    const interactiveSessionId = isActiveInteractive
      ? activeNode.sessionId
      : null;
    const interactiveSession =
      interactiveSessionId != null
        ? sessionsById.get(interactiveSessionId)
        : undefined;
    const interactiveRunning = interactiveSession
      ? isAgentTurnActivelyRunning(interactiveSession)
      : false;
    const interactiveAttention = interactiveSession?.attention ?? null;

    const runningDirectiveIds = new Set<number>();
    const directiveIds = ownedDirectiveIdsByRunId.get(runId);
    if (directiveIds) {
      for (const sid of directiveIds) {
        const ds = sessionsById.get(sid);
        if (ds && isAgentTurnActivelyRunning(ds)) {
          runningDirectiveIds.add(sid);
        }
      }
    }

    nextSnapshotByRunId.set(runId, {
      runStatus: nextStatus,
      activeNodeId: nextActiveNodeId,
      interactiveSessionId,
      interactiveRunning,
      interactiveAttention,
      runningDirectiveIds,
    });

    const issueStatus =
      issueStatusBySessionId.get(displayId) ??
      sessionsById.get(displayId)?.issueStatus ??
      null;
    const isTrackable =
      !isTerminalIssueStatus(issueStatus) &&
      nextStatus !== "cancelled" &&
      nextStatus !== "waiting_approval" &&
      nextStatus !== "failed";
    if (!isTrackable) {
      continue;
    }

    const isSynthetic = isSyntheticWorkflowSessionId(displayId);
    const activeKeys = isSynthetic ? activeSyntheticKeys : activeRealKeys;
    activeKeys.add(displayId);

    const isEffectivelyFocused =
      focusedSessionId === displayId && isWindowFocused;
    const clearedByFocusSwitch =
      isEffectivelyFocused &&
      (previousFocusedSessionId !== displayId || !previousWindowFocused);
    const clearedByInteractiveResume =
      prev !== undefined && !prev.interactiveRunning && interactiveRunning;
    const clearedByNodeAdvance =
      prev !== undefined &&
      prev.activeNodeId !== nextActiveNodeId &&
      nextStatus === "running";
    const clearedByNewDirective =
      prev !== undefined &&
      hasNewId(runningDirectiveIds, prev.runningDirectiveIds);
    const clearedByReopen =
      prev !== undefined &&
      prev.runStatus === "completed" &&
      nextStatus === "running";

    const completedTransition =
      prev !== undefined &&
      isActiveWorkflowStatus(prev.runStatus) &&
      nextStatus === "completed";
    const interactiveTurnEnded =
      prev !== undefined &&
      interactiveSessionId !== null &&
      prev.interactiveSessionId === interactiveSessionId &&
      prev.interactiveRunning &&
      !interactiveRunning;
    const interactiveAttentionRequested =
      prev !== undefined &&
      interactiveSessionId !== null &&
      prev.interactiveSessionId === interactiveSessionId &&
      prev.interactiveAttention !== "requested" &&
      interactiveAttention === "requested";
    const directiveEnded =
      prev !== undefined &&
      hasRemovedId(prev.runningDirectiveIds, runningDirectiveIds);

    const shouldClear =
      clearedByFocusSwitch ||
      clearedByInteractiveResume ||
      clearedByNodeAdvance ||
      clearedByNewDirective ||
      clearedByReopen;
    const shouldTrigger =
      completedTransition ||
      interactiveTurnEnded ||
      interactiveAttentionRequested ||
      directiveEnded;

    if (shouldClear) {
      (isSynthetic ? toRemoveSynthetic : toRemoveReal).add(displayId);
    } else if (shouldTrigger) {
      (isSynthetic ? toAddSynthetic : toAddReal).add(displayId);
    }
  }

  return {
    nextSnapshotByRunId,
    nextCompletedSoftTriggerSessionIds: applySetDelta(
      currentCompletedSoftTriggerSessionIds,
      activeRealKeys,
      toAddReal,
      toRemoveReal,
    ),
    nextSoftUnreadSyntheticIds: applySetDelta(
      currentSoftUnreadSyntheticIds,
      activeSyntheticKeys,
      toAddSynthetic,
      toRemoveSynthetic,
    ),
  };
}
