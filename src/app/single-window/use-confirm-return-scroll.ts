import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  clearConfirmReturnScrollIntent,
  requestConfirmReturnScroll,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../../features/agents/single-window/confirm-return-scroll-intent";
import {
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  type ExecutionAttentionContext,
} from "../../features/agents/single-window/execution-attention";
import {
  isExecutionCardConfirmStatus,
  type ExecutionDisplayMeta,
} from "../../features/agents/single-window/execution-card-model";
import type { ResolvedWorkflowDisplaySession } from "../../features/agents/workflow-run/workflow-run-projection";
import type { WorkflowRunDetail } from "../../shared/commands/workflow-run-commands";
import {
  getAppWindowFocusSnapshot,
  subscribeAppWindowFocus,
} from "../../shared/window/use-app-window-focus";
import type { SingleWindowPrimaryView } from "./single-window-types";

export interface UseConfirmReturnScrollOptions {
  activeView: SingleWindowPrimaryView;
  isDraftActive: boolean;
  allSessions: readonly AgentSessionListItem[];
  projectedSessions: readonly AgentSessionListItem[];
  effectiveSelectedSession: AgentSessionListItem | null;
  attentionContext?: ExecutionAttentionContext;
  executionMetaBySessionId: Readonly<Record<number, ExecutionDisplayMeta>>;
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>;
  resolveDisplaySessionId: (
    targetSessionId: number,
  ) => ResolvedWorkflowDisplaySession;
  onSelectSession: (session: AgentSessionListItem) => void;
  onOpenSessionById: (sessionId: number) => Promise<void>;
  onSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
}

export interface UseConfirmReturnScrollResult {
  handleSelectSession: (session: AgentSessionListItem) => void;
  handleOpenSessionById: (targetSessionId: number) => Promise<void>;
  handleSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
  emitConfirmScrollForSessionById: (sessionId: number) => Set<number>;
}

function isConfirmMemberSession(
  memberSessionId: number,
  ctx: ExecutionAttentionContext,
  sessionsById: ReadonlyMap<number, AgentSessionListItem>,
  metaById: Readonly<Record<number, ExecutionDisplayMeta>>,
): boolean {
  if (ctx.pendingPermissionSessionIds.has(memberSessionId)) {
    return true;
  }
  const memberSession = sessionsById.get(memberSessionId);
  return (
    memberSession !== undefined &&
    isExecutionCardConfirmStatus(memberSession, ctx, metaById[memberSessionId])
  );
}

function clearConfirmScrollForSelection(
  prevSessionId: number,
  prevRunDetail: WorkflowRunDetail | undefined,
  nextSessionId: number | null,
  nextRunId: number | null,
): void {
  clearConfirmReturnScrollIntent(sessionConfirmReturnScrollKey(prevSessionId));
  if (!prevRunDetail || prevRunDetail.run.id === nextRunId) {
    return;
  }
  clearConfirmReturnScrollIntent(
    teamCollabConfirmReturnScrollKey(prevRunDetail.run.id),
  );
  for (const node of prevRunDetail.nodes) {
    if (node.sessionId !== null && node.sessionId !== nextSessionId) {
      clearConfirmReturnScrollIntent(
        sessionConfirmReturnScrollKey(node.sessionId),
      );
    }
  }
}

/**
 * 集中管理单窗口工作台橘红待确认切入自动滚底意图的生产与切离清理：
 * 在调用会清零软待确认的回调之前判定 `isExecutionCardConfirmStatus`，
 * 并以高优先级订阅 `subscribeAppWindowFocus` 在重聚焦跃迁时先于注意力清零发出滚底意图。
 */
export function useConfirmReturnScroll({
  activeView,
  isDraftActive,
  allSessions,
  projectedSessions,
  effectiveSelectedSession,
  attentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
  executionMetaBySessionId,
  runsByDisplaySessionId,
  resolveDisplaySessionId,
  onSelectSession,
  onOpenSessionById,
  onSelectPrimaryView,
}: UseConfirmReturnScrollOptions): UseConfirmReturnScrollResult {
  const allSessionsById = useMemo(
    () => new Map(allSessions.map((session) => [session.sessionId, session])),
    [allSessions],
  );
  const projectedSessionsById = useMemo(
    () =>
      new Map(projectedSessions.map((session) => [session.sessionId, session])),
    [projectedSessions],
  );

  const activeViewRef = useRef(activeView);
  const isDraftActiveRef = useRef(isDraftActive);
  const effectiveSelectedSessionRef = useRef(effectiveSelectedSession);
  const attentionContextRef = useRef(attentionContext);
  const executionMetaBySessionIdRef = useRef(executionMetaBySessionId);
  const runsByDisplaySessionIdRef = useRef(runsByDisplaySessionId);
  const allSessionsByIdRef = useRef(allSessionsById);
  const projectedSessionsByIdRef = useRef(projectedSessionsById);
  const prevEffectivelyFocusedRef = useRef(true);

  const effectiveSelectedSessionId =
    effectiveSelectedSession?.sessionId ?? null;
  const currentRunDetail =
    effectiveSelectedSessionId !== null
      ? runsByDisplaySessionId[effectiveSelectedSessionId]
      : undefined;
  const prevSelectionRef = useRef<{
    sessionId: number | null;
    runDetail: WorkflowRunDetail | undefined;
  }>({
    sessionId: effectiveSelectedSessionId,
    runDetail: currentRunDetail,
  });

  useLayoutEffect(() => {
    activeViewRef.current = activeView;
    isDraftActiveRef.current = isDraftActive;
    effectiveSelectedSessionRef.current = effectiveSelectedSession;
    attentionContextRef.current = attentionContext;
    executionMetaBySessionIdRef.current = executionMetaBySessionId;
    runsByDisplaySessionIdRef.current = runsByDisplaySessionId;
    allSessionsByIdRef.current = allSessionsById;
    projectedSessionsByIdRef.current = projectedSessionsById;
  }, [
    activeView,
    allSessionsById,
    attentionContext,
    effectiveSelectedSession,
    executionMetaBySessionId,
    isDraftActive,
    projectedSessionsById,
    runsByDisplaySessionId,
  ]);

  const emitConfirmScrollForSession = useCallback(
    (session: AgentSessionListItem): Set<number> => {
      const emittedIds = new Set<number>();
      const ctx = attentionContextRef.current;
      const metaById = executionMetaBySessionIdRef.current;
      if (
        !isExecutionCardConfirmStatus(session, ctx, metaById[session.sessionId])
      ) {
        return emittedIds;
      }
      requestConfirmReturnScroll(
        sessionConfirmReturnScrollKey(session.sessionId),
      );
      emittedIds.add(session.sessionId);

      const detail = runsByDisplaySessionIdRef.current[session.sessionId];
      if (!detail) {
        return emittedIds;
      }
      requestConfirmReturnScroll(
        teamCollabConfirmReturnScrollKey(detail.run.id),
      );
      const sessionsById = allSessionsByIdRef.current;
      for (const node of detail.nodes) {
        const memberSessionId = node.sessionId;
        if (memberSessionId === null || emittedIds.has(memberSessionId)) {
          continue;
        }
        if (
          isConfirmMemberSession(memberSessionId, ctx, sessionsById, metaById)
        ) {
          requestConfirmReturnScroll(
            sessionConfirmReturnScrollKey(memberSessionId),
          );
          emittedIds.add(memberSessionId);
        }
      }
      return emittedIds;
    },
    [],
  );

  // 高优先级订阅确保先于 useExecutionAttention（normal）读取清零前的软待确认态。
  useEffect(() => {
    prevEffectivelyFocusedRef.current = getAppWindowFocusSnapshot();
    return subscribeAppWindowFocus(
      (isEffectivelyWindowFocused) => {
        const wasFocused = prevEffectivelyFocusedRef.current;
        prevEffectivelyFocusedRef.current = isEffectivelyWindowFocused;
        if (
          !wasFocused &&
          isEffectivelyWindowFocused &&
          activeViewRef.current === "sessions" &&
          !isDraftActiveRef.current &&
          effectiveSelectedSessionRef.current !== null
        ) {
          emitConfirmScrollForSession(effectiveSelectedSessionRef.current);
        }
      },
      { priority: "high" },
    );
  }, [emitConfirmScrollForSession]);

  useEffect(() => {
    const prev = prevSelectionRef.current;
    if (
      prev.sessionId !== null &&
      prev.sessionId !== effectiveSelectedSessionId
    ) {
      clearConfirmScrollForSelection(
        prev.sessionId,
        prev.runDetail,
        effectiveSelectedSessionId,
        currentRunDetail?.run.id ?? null,
      );
    }
    prevSelectionRef.current = {
      sessionId: effectiveSelectedSessionId,
      runDetail: currentRunDetail,
    };
  }, [currentRunDetail, effectiveSelectedSessionId]);

  const handleSelectSession = useCallback(
    (session: AgentSessionListItem) => {
      emitConfirmScrollForSession(session);
      onSelectSession(session);
    },
    [emitConfirmScrollForSession, onSelectSession],
  );

  const handleOpenSessionById = useCallback(
    async (targetSessionId: number) => {
      const { displaySessionId, memberSessionIdToOpen } =
        resolveDisplaySessionId(targetSessionId);
      const displaySession =
        projectedSessionsByIdRef.current.get(displaySessionId) ?? null;
      const emittedIds = displaySession
        ? emitConfirmScrollForSession(displaySession)
        : new Set<number>();
      if (
        memberSessionIdToOpen !== null &&
        !emittedIds.has(memberSessionIdToOpen) &&
        isConfirmMemberSession(
          memberSessionIdToOpen,
          attentionContextRef.current,
          allSessionsByIdRef.current,
          executionMetaBySessionIdRef.current,
        )
      ) {
        requestConfirmReturnScroll(
          sessionConfirmReturnScrollKey(memberSessionIdToOpen),
        );
      }
      await onOpenSessionById(targetSessionId);
    },
    [emitConfirmScrollForSession, onOpenSessionById, resolveDisplaySessionId],
  );

  const handleSelectPrimaryView = useCallback(
    (view: SingleWindowPrimaryView) => {
      if (
        view === "sessions" &&
        activeViewRef.current !== "sessions" &&
        !isDraftActiveRef.current &&
        effectiveSelectedSessionRef.current !== null
      ) {
        emitConfirmScrollForSession(effectiveSelectedSessionRef.current);
      }
      onSelectPrimaryView(view);
    },
    [emitConfirmScrollForSession, onSelectPrimaryView],
  );

  const emitConfirmScrollForSessionById = useCallback(
    (sessionId: number): Set<number> => {
      const session = projectedSessionsByIdRef.current.get(sessionId);
      if (!session) {
        return new Set();
      }
      return emitConfirmScrollForSession(session);
    },
    [emitConfirmScrollForSession],
  );

  return {
    handleSelectSession,
    handleOpenSessionById,
    handleSelectPrimaryView,
    emitConfirmScrollForSessionById,
  };
}
