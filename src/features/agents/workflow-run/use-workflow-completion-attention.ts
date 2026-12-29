import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { WorkflowRunDetail } from "../../../shared/commands/workflow-run-commands";
import {
  getAppWindowFocusSnapshot,
  subscribeAppWindowFocus,
} from "../../../shared/window/use-app-window-focus";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isSyntheticWorkflowSessionId } from "./workflow-run-projection";
import {
  reconcileWorkflowSoftAttentionSnapshot,
  type WorkflowRunSoftAttentionSnapshot,
} from "./workflow-soft-attention";

export interface UseWorkflowCompletionAttentionOptions {
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>;
  projectedSessions: readonly AgentSessionListItem[];
  allSessions?: readonly AgentSessionListItem[];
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

/**
 * 追踪主工作流 Run 的软待确认状态（完成跃迁、活跃 interactive 节点与 Directive 生命周期）：
 * - 正数 displayId 写入 completedSoftTriggerSessionIds 交给 useExecutionAttention；
 * - 负数 -run.id 合成卡写入 softUnreadSyntheticIds。
 */
export function useWorkflowCompletionAttention({
  runsByDisplaySessionId,
  projectedSessions,
  allSessions,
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
  const prevSnapshotByRunIdRef = useRef<
    Map<number, WorkflowRunSoftAttentionSnapshot>
  >(new Map());

  const reconcileCompletionAttention = useCallback(
    (isWindowFocused: boolean) => {
      const prevFocusedId = prevFocusedSessionIdRef.current;
      const prevWindowFocused = prevWindowFocusedRef.current;
      prevFocusedSessionIdRef.current = focusedSessionId;
      prevWindowFocusedRef.current = isWindowFocused;

      const current = attentionStateRef.current;
      const reconciled = reconcileWorkflowSoftAttentionSnapshot({
        runsByDisplaySessionId,
        projectedSessions,
        allSessions,
        previousSnapshotByRunId: prevSnapshotByRunIdRef.current,
        currentCompletedSoftTriggerSessionIds:
          current.completedSoftTriggerSessionIds,
        currentSoftUnreadSyntheticIds: current.softUnreadSyntheticIds,
        focusedSessionId,
        previousFocusedSessionId: prevFocusedId,
        isWindowFocused,
        previousWindowFocused: prevWindowFocused,
      });
      prevSnapshotByRunIdRef.current = reconciled.nextSnapshotByRunId;

      if (
        reconciled.nextCompletedSoftTriggerSessionIds ===
          current.completedSoftTriggerSessionIds &&
        reconciled.nextSoftUnreadSyntheticIds === current.softUnreadSyntheticIds
      ) {
        return;
      }
      const nextState: CompletionAttentionState = {
        completedSoftTriggerSessionIds:
          reconciled.nextCompletedSoftTriggerSessionIds,
        softUnreadSyntheticIds: reconciled.nextSoftUnreadSyntheticIds,
      };
      attentionStateRef.current = nextState;
      setAttentionState(nextState);
    },
    [allSessions, focusedSessionId, projectedSessions, runsByDisplaySessionId],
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
