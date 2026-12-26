import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type {
  WorkflowRunDetail,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import {
  getAppWindowFocusSnapshot,
  subscribeAppWindowFocus,
} from "../../../shared/window/use-app-window-focus";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isSyntheticWorkflowSessionId } from "./workflow-run-projection";

export interface UseWorkflowCompletionAttentionOptions {
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>;
  projectedSessions: readonly AgentSessionListItem[];
  focusedSessionId: number | null;
}

export interface UseWorkflowCompletionAttentionResult {
  completedSoftTriggerSessionIds: ReadonlySet<number>;
  softUnreadSyntheticIds: ReadonlySet<number>;
  acknowledgeCompleted: (sessionId: number) => void;
}

interface CompletionAttentionState {
  completedSoftTriggerSessionIds: ReadonlySet<number>;
  softUnreadSyntheticIds: ReadonlySet<number>;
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

/**
 * 追踪主工作流 Run 从活跃态跃迁至 completed（且关联 Issue 非终态）的边沿：
 * - 正数 anchorSessionId 写入 completedSoftTriggerSessionIds 交给 useExecutionAttention；
 * - 负数 -run.id 合成卡写入 softUnreadSyntheticIds，聚焦查看或退出 completed 后清除。
 */
export function useWorkflowCompletionAttention({
  runsByDisplaySessionId,
  projectedSessions,
  focusedSessionId,
}: UseWorkflowCompletionAttentionOptions): UseWorkflowCompletionAttentionResult {
  const [attentionState, setAttentionState] =
    useState<CompletionAttentionState>(() => ({
      completedSoftTriggerSessionIds: new Set(),
      softUnreadSyntheticIds: new Set(),
    }));
  const attentionStateRef = useRef<CompletionAttentionState>(attentionState);
  const prevFocusedSessionIdRef = useRef<number | null>(focusedSessionId);
  const prevWindowFocusedRef = useRef<boolean>(true);
  const prevStatusByRunIdRef = useRef<Map<number, WorkflowRunStatus>>(
    new Map(),
  );

  const reconcileCompletionAttention = useCallback(
    (isWindowFocused: boolean) => {
      const prevFocusedId = prevFocusedSessionIdRef.current;
      const prevWindowFocused = prevWindowFocusedRef.current;
      prevFocusedSessionIdRef.current = focusedSessionId;
      prevWindowFocusedRef.current = isWindowFocused;

      const issueStatusBySessionId = new Map<
        number,
        AgentSessionListItem["issueStatus"]
      >();
      for (const session of projectedSessions) {
        issueStatusBySessionId.set(session.sessionId, session.issueStatus);
      }

      const activeRealKeys = new Set<number>();
      const activeSyntheticKeys = new Set<number>();
      const toAddReal = new Set<number>();
      const toRemoveReal = new Set<number>();
      const toAddSynthetic = new Set<number>();
      const toRemoveSynthetic = new Set<number>();
      const seenRunIds = new Set<number>();

      for (const [rawDisplayId, detail] of Object.entries(
        runsByDisplaySessionId,
      )) {
        const displayId = Number(rawDisplayId);
        const runId = detail.run.id;
        const nextStatus = detail.run.status;
        const prevStatus = prevStatusByRunIdRef.current.get(runId);
        seenRunIds.add(runId);
        prevStatusByRunIdRef.current.set(runId, nextStatus);

        const issueStatus = issueStatusBySessionId.get(displayId) ?? null;
        const isIssueTerminal =
          issueStatus === "completed" || issueStatus === "cancelled";
        if (nextStatus !== "completed" || isIssueTerminal) {
          continue;
        }

        const isSynthetic = isSyntheticWorkflowSessionId(displayId);
        const activeKeys = isSynthetic ? activeSyntheticKeys : activeRealKeys;
        activeKeys.add(displayId);

        const isEffectivelyFocused =
          focusedSessionId === displayId && isWindowFocused;
        const clearedByFocusSwitch =
          isEffectivelyFocused &&
          (prevFocusedId !== displayId || !prevWindowFocused);
        if (clearedByFocusSwitch) {
          (isSynthetic ? toRemoveSynthetic : toRemoveReal).add(displayId);
        } else if (isActiveWorkflowStatus(prevStatus)) {
          (isSynthetic ? toAddSynthetic : toAddReal).add(displayId);
        }
      }

      for (const trackedRunId of prevStatusByRunIdRef.current.keys()) {
        if (!seenRunIds.has(trackedRunId)) {
          prevStatusByRunIdRef.current.delete(trackedRunId);
        }
      }

      const current = attentionStateRef.current;
      const nextReal = applySetDelta(
        current.completedSoftTriggerSessionIds,
        activeRealKeys,
        toAddReal,
        toRemoveReal,
      );
      const nextSynthetic = applySetDelta(
        current.softUnreadSyntheticIds,
        activeSyntheticKeys,
        toAddSynthetic,
        toRemoveSynthetic,
      );
      if (
        nextReal === current.completedSoftTriggerSessionIds &&
        nextSynthetic === current.softUnreadSyntheticIds
      ) {
        return;
      }
      const nextState: CompletionAttentionState = {
        completedSoftTriggerSessionIds: nextReal,
        softUnreadSyntheticIds: nextSynthetic,
      };
      attentionStateRef.current = nextState;
      setAttentionState(nextState);
    },
    [focusedSessionId, projectedSessions, runsByDisplaySessionId],
  );

  const reconcileCompletionAttentionRef = useRef(reconcileCompletionAttention);
  useLayoutEffect(() => {
    reconcileCompletionAttentionRef.current = reconcileCompletionAttention;
  }, [reconcileCompletionAttention]);

  useEffect(() => {
    reconcileCompletionAttention(getAppWindowFocusSnapshot());
  }, [reconcileCompletionAttention]);

  useEffect(() => {
    prevWindowFocusedRef.current = getAppWindowFocusSnapshot();
    return subscribeAppWindowFocus(
      (nextFocused) => {
        reconcileCompletionAttentionRef.current(nextFocused);
      },
      { priority: "normal" },
    );
  }, []);

  const acknowledgeCompleted = useCallback((sessionId: number) => {
    const current = attentionStateRef.current;
    const isSynthetic = isSyntheticWorkflowSessionId(sessionId);
    const target = isSynthetic
      ? current.softUnreadSyntheticIds
      : current.completedSoftTriggerSessionIds;
    if (!target.has(sessionId)) {
      return;
    }
    const nextTarget = new Set(target);
    nextTarget.delete(sessionId);
    const nextState: CompletionAttentionState = isSynthetic
      ? {
          completedSoftTriggerSessionIds:
            current.completedSoftTriggerSessionIds,
          softUnreadSyntheticIds: nextTarget,
        }
      : {
          completedSoftTriggerSessionIds: nextTarget,
          softUnreadSyntheticIds: current.softUnreadSyntheticIds,
        };
    attentionStateRef.current = nextState;
    setAttentionState(nextState);
  }, []);

  return {
    completedSoftTriggerSessionIds:
      attentionState.completedSoftTriggerSessionIds,
    softUnreadSyntheticIds: attentionState.softUnreadSyntheticIds,
    acknowledgeCompleted,
  };
}
