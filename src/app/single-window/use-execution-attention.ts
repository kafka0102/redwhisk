import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import {
  setAgentSessionAttention,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../../features/agents/agent-control-events";
import {
  countExecutionSessions,
  isHardConfirmSession,
  reconcileAttentionSnapshot,
  type ExecutionActiveFilter,
  type ExecutionActiveNodeMeta,
  type ExecutionAttentionContext,
  type ExecutionPanelFocus,
  type ExecutionSessionSnapshotState,
} from "../../features/agents/single-window/execution-attention";
import {
  requestConfirmReturnScroll,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../../features/agents/single-window/confirm-return-scroll-intent";
import { isExecutionCardConfirmStatus } from "../../features/agents/single-window/execution-card-model";
import {
  getSingleWindowSessionStatusTab,
  type SingleWindowProjectScope,
} from "../../features/agents/single-window/single-window-session-grouping";
import { parseWorkflowRunId } from "../../features/agents/workflow-run/workflow-run-projection";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import {
  getAppWindowFocusSnapshot,
  subscribeAppWindowFocus,
} from "../../shared/window/use-app-window-focus";
import {
  mergePendingPermissionSessionIds as mergePendingIds,
  pruneResolvedSuppressedSessionIds as pruneSuppressed,
  updatePermissionSessionSets,
  type PermissionSessionSets,
} from "../../features/agents/single-window/attention-snapshot";
import {
  areNumberSetsEqual,
  syncClearedRequestedAttentionIds,
} from "./execution-attention-helpers";
import type { SingleWindowPrimaryView } from "./single-window-types";

export interface UseExecutionAttentionArgs {
  sessions: readonly AgentSessionListItem[];
  activeView: SingleWindowPrimaryView;
  selectedSessionId: number | null;
  isDraftActive: boolean;
  projectScope: SingleWindowProjectScope;
  hiddenProjectIds?: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  externalSoftConfirmTriggerSessionIds?: ReadonlySet<number>;
  hiddenSessionIds?: ReadonlySet<number>;
  onClearRequestedAttention?: (session: AgentSessionListItem) => void;
}

export interface UseExecutionAttentionResult {
  pendingPermissionSessionIds: ReadonlySet<number>;
  unreadAttentionSessionIds: ReadonlySet<number>;
  attentionContext: ExecutionAttentionContext;
  attentionBadgeCount: number;
  execPanelFocus: ExecutionPanelFocus;
  setExecPanelFocus: (focus: ExecutionPanelFocus) => void;
  execActiveFilter: ExecutionActiveFilter;
  setExecActiveFilter: (filter: ExecutionActiveFilter) => void;
  markSessionAttentionRead: (sessionId: number) => void;
  applyOpenedSessionFocus: (session: AgentSessionListItem) => void;
  reconcileScopeFilter: (
    allSessions: readonly AgentSessionListItem[],
    targetProjectId: number,
    executionMetaBySessionId?: Readonly<
      Record<number, ExecutionActiveNodeMeta>
    >,
  ) => void;
  resetToActiveAll: () => void;
}

interface UnreadAttentionState {
  shimmerSessionIds: Set<number>;
  softConfirmSessionIds: Set<number>;
}

/**
 * 乐观清零本地会话列表中目标会话的 attention 标记，并异步同步到后端持久化。
 */
export function clearRequestedSessionAttention(
  session: AgentSessionListItem,
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>,
): void {
  setAllSessions((prev) =>
    prev.some(
      (item) =>
        item.sessionId === session.sessionId && item.attention === "requested",
    )
      ? prev.map((item) =>
          item.sessionId === session.sessionId
            ? { ...item, attention: "none" }
            : item,
        )
      : prev,
  );
  void setAgentSessionAttention({
    projectId: session.projectId,
    sessionId: session.sessionId,
    attention: "none",
  }).catch(() => {
    // 后台静默清零持久化，失败时不阻断当前选中切换。
  });
}

/**
 * 全局订阅 AGENT_SESSION_CONTROL_EVENT 与会话快照演进，聚合待确认集合并维护左导航未读角标计数。
 */
export function useExecutionAttention({
  sessions,
  activeView,
  selectedSessionId,
  isDraftActive,
  projectScope,
  hiddenProjectIds,
  externalWaitingConfirmSessionIds,
  externalSoftConfirmTriggerSessionIds,
  hiddenSessionIds,
  onClearRequestedAttention,
}: UseExecutionAttentionArgs): UseExecutionAttentionResult {
  const [permState, setPermState] = useState<PermissionSessionSets>(() => ({
    pending: new Set(),
    suppressed: new Set(),
  }));
  const [lastPrunedSessions, setLastPrunedSessions] = useState(sessions);
  if (permState.suppressed.size > 0 && lastPrunedSessions !== sessions) {
    setLastPrunedSessions(sessions);
    const suppressed = new Set(permState.suppressed);
    if (pruneSuppressed(suppressed, sessions)) {
      setPermState({ pending: permState.pending, suppressed });
    }
  }
  const [unreadState, setUnreadState] = useState<UnreadAttentionState>(() => ({
    shimmerSessionIds: new Set(),
    softConfirmSessionIds: new Set(),
  }));
  const [execPanelFocus, setExecPanelFocus] =
    useState<ExecutionPanelFocus>("active");
  const [execActiveFilter, setExecActiveFilter] =
    useState<ExecutionActiveFilter>("all");

  const pendingRequestIdsBySessionRef = useRef<Map<number, Set<string>>>(
    new Map(),
  );
  const previousSnapshotRef = useRef<
    Map<number, ExecutionSessionSnapshotState>
  >(new Map());
  const unreadStateRef = useRef<UnreadAttentionState>(unreadState);
  const clearedAttentionSessionIdsRef = useRef<Set<number>>(new Set());

  const visibleSessions = useMemo(
    () =>
      hiddenSessionIds
        ? sessions.filter((s) => !hiddenSessionIds.has(s.sessionId))
        : sessions,
    [hiddenSessionIds, sessions],
  );
  const visibleSessionsRef = useRef(visibleSessions);
  const focusedSessionId =
    activeView === "sessions" && !isDraftActive ? selectedSessionId : null;
  const focusedSessionIdRef = useRef<number | null>(focusedSessionId);
  const previousFocusedSessionIdRef = useRef<number | null>(focusedSessionId);
  const previousIsWindowFocusedRef = useRef<boolean>(true);
  const hiddenSessionIdsRef = useRef(hiddenSessionIds);
  const onClearRequestedAttentionRef = useRef(onClearRequestedAttention);

  useLayoutEffect(() => {
    focusedSessionIdRef.current = focusedSessionId;
    hiddenSessionIdsRef.current = hiddenSessionIds;
    onClearRequestedAttentionRef.current = onClearRequestedAttention;
    visibleSessionsRef.current = visibleSessions;
  }, [
    focusedSessionId,
    hiddenSessionIds,
    onClearRequestedAttention,
    visibleSessions,
  ]);

  const clearRequestedAttentionIfNeeded = useCallback((sessionId: number) => {
    const target = visibleSessionsRef.current.find(
      (session) => session.sessionId === sessionId,
    );
    if (
      !target ||
      target.sessionId <= 0 ||
      target.status !== "running" ||
      target.attention !== "requested" ||
      clearedAttentionSessionIdsRef.current.has(target.sessionId)
    ) {
      return;
    }
    clearedAttentionSessionIdsRef.current.add(target.sessionId);
    onClearRequestedAttentionRef.current?.(target);
  }, []);

  const markSessionAttentionRead = useCallback(
    (sessionId: number) => {
      clearRequestedAttentionIfNeeded(sessionId);
      const current = unreadStateRef.current;
      let changed = false;
      const nextShimmer = new Set(current.shimmerSessionIds);
      if (nextShimmer.delete(sessionId)) {
        changed = true;
      }
      const nextSoft = new Set(current.softConfirmSessionIds);
      if (nextSoft.delete(sessionId)) {
        changed = true;
      }
      if (!changed) {
        return;
      }
      const nextState: UnreadAttentionState = {
        shimmerSessionIds: nextShimmer,
        softConfirmSessionIds: nextSoft,
      };
      unreadStateRef.current = nextState;
      setUnreadState(nextState);
    },
    [clearRequestedAttentionIfNeeded],
  );

  const updateShimmer = (add: boolean, id: number) => {
    const cur = unreadStateRef.current;
    if (cur.shimmerSessionIds.has(id) === add) return;
    const shimmerSessionIds = new Set(cur.shimmerSessionIds);
    if (add) shimmerSessionIds.add(id);
    else shimmerSessionIds.delete(id);
    const next = {
      shimmerSessionIds,
      softConfirmSessionIds: cur.softConfirmSessionIds,
    };
    unreadStateRef.current = next;
    setUnreadState(next);
  };

  useTauriEvent<AgentSessionControlEventEnvelope>(
    AGENT_SESSION_CONTROL_EVENT,
    (envelope) => {
      const { sessionId, event } = envelope;
      if (event.type === "permission_requested") {
        const existing =
          pendingRequestIdsBySessionRef.current.get(sessionId) ?? new Set();
        existing.add(event.request.id);
        pendingRequestIdsBySessionRef.current.set(sessionId, existing);
        setPermState((cur) =>
          updatePermissionSessionSets(cur, true, sessionId),
        );
        if (
          focusedSessionIdRef.current !== sessionId &&
          !hiddenSessionIdsRef.current?.has(sessionId)
        ) {
          updateShimmer(true, sessionId);
        }
        return;
      }

      if (event.type === "permission_resolved") {
        const existing = pendingRequestIdsBySessionRef.current.get(sessionId);
        if (existing) {
          existing.delete(event.requestId);
          if (existing.size === 0) {
            pendingRequestIdsBySessionRef.current.delete(sessionId);
          } else {
            return;
          }
        }
        setPermState((cur) =>
          updatePermissionSessionSets(cur, false, sessionId),
        );
        updateShimmer(false, sessionId);
      }
    },
  );

  const effectivePendingIds = useMemo(
    () => mergePendingIds(permState.pending, sessions, permState.suppressed),
    [permState, sessions],
  );

  const reconcileAttention = useCallback(
    (isWindowFocused: boolean) => {
      const currentUnread = unreadStateRef.current;
      const previousFocusedSessionId = previousFocusedSessionIdRef.current;
      const previousIsWindowFocused = previousIsWindowFocusedRef.current;
      const {
        nextSnapshot,
        nextUnreadSessionIds,
        nextUnreadSoftConfirmSessionIds,
      } = reconcileAttentionSnapshot({
        sessions,
        previousSnapshot: previousSnapshotRef.current,
        currentUnreadSessionIds: currentUnread.shimmerSessionIds,
        currentUnreadSoftConfirmSessionIds: currentUnread.softConfirmSessionIds,
        pendingPermissionSessionIds: effectivePendingIds,
        externalWaitingConfirmSessionIds,
        externalSoftConfirmTriggerSessionIds,
        hiddenSessionIds,
        focusedSessionId,
        previousFocusedSessionId,
        isWindowFocused,
        previousIsWindowFocused,
      });
      previousFocusedSessionIdRef.current = focusedSessionId;
      previousIsWindowFocusedRef.current = isWindowFocused;
      previousSnapshotRef.current = nextSnapshot;

      syncClearedRequestedAttentionIds(
        visibleSessions,
        clearedAttentionSessionIdsRef.current,
      );
      const clearedByFocus =
        focusedSessionId !== null &&
        isWindowFocused &&
        (previousFocusedSessionId !== focusedSessionId ||
          previousIsWindowFocused === false);
      if (clearedByFocus) {
        clearRequestedAttentionIfNeeded(focusedSessionId);
      }

      if (
        areNumberSetsEqual(
          currentUnread.shimmerSessionIds,
          nextUnreadSessionIds,
        ) &&
        areNumberSetsEqual(
          currentUnread.softConfirmSessionIds,
          nextUnreadSoftConfirmSessionIds,
        )
      ) {
        return;
      }
      const nextState: UnreadAttentionState = {
        shimmerSessionIds: nextUnreadSessionIds,
        softConfirmSessionIds: nextUnreadSoftConfirmSessionIds,
      };
      unreadStateRef.current = nextState;
      setUnreadState(nextState);
    },
    [
      clearRequestedAttentionIfNeeded,
      externalSoftConfirmTriggerSessionIds,
      externalWaitingConfirmSessionIds,
      focusedSessionId,
      hiddenSessionIds,
      effectivePendingIds,
      sessions,
      visibleSessions,
    ],
  );

  const reconcileAttentionRef = useRef(reconcileAttention);
  useLayoutEffect(() => {
    reconcileAttentionRef.current = reconcileAttention;
  }, [reconcileAttention]);

  useEffect(() => {
    reconcileAttention(getAppWindowFocusSnapshot());
  }, [reconcileAttention]);

  useEffect(() => {
    previousIsWindowFocusedRef.current = getAppWindowFocusSnapshot();
    return subscribeAppWindowFocus(
      (nextFocused) => {
        reconcileAttentionRef.current(nextFocused);
      },
      { priority: "normal" },
    );
  }, []);

  const attentionContext = useMemo<ExecutionAttentionContext>(
    () => ({
      pendingPermissionSessionIds: effectivePendingIds,
      externalWaitingConfirmSessionIds,
      unreadSoftConfirmSessionIds: unreadState.softConfirmSessionIds,
    }),
    [
      externalWaitingConfirmSessionIds,
      effectivePendingIds,
      unreadState.softConfirmSessionIds,
    ],
  );

  const attentionContextRef = useRef(attentionContext);
  useEffect(() => {
    attentionContextRef.current = attentionContext;
  }, [attentionContext]);

  const applyOpenedSessionFocus = useCallback(
    (session: AgentSessionListItem) => {
      if (isExecutionCardConfirmStatus(session, attentionContextRef.current)) {
        requestConfirmReturnScroll(
          sessionConfirmReturnScrollKey(session.sessionId),
        );
        const runId = parseWorkflowRunId(session.workflowRunNodeId);
        if (runId !== null) {
          requestConfirmReturnScroll(teamCollabConfirmReturnScrollKey(runId));
        }
      }
      markSessionAttentionRead(session.sessionId);
      const baseTab = getSingleWindowSessionStatusTab(session);
      if (baseTab === "completed") {
        setExecPanelFocus("completed");
      } else {
        setExecPanelFocus("active");
        setExecActiveFilter(
          isHardConfirmSession(session, attentionContextRef.current)
            ? "review"
            : "all",
        );
      }
    },
    [markSessionAttentionRead],
  );

  const reconcileScopeFilter = useCallback(
    (
      allSessions: readonly AgentSessionListItem[],
      targetProjectId: number,
      executionMetaBySessionId?: Readonly<
        Record<number, ExecutionActiveNodeMeta>
      >,
    ) => {
      const counts = countExecutionSessions(
        allSessions,
        targetProjectId,
        attentionContextRef.current,
        undefined,
        executionMetaBySessionId,
      );
      setExecPanelFocus((currentFocus) =>
        currentFocus === "completed" && counts.completed === 0 && counts.all > 0
          ? "active"
          : currentFocus,
      );
      setExecActiveFilter((currentFilter) =>
        counts[currentFilter] > 0 || counts.all === 0 ? currentFilter : "all",
      );
    },
    [],
  );

  const resetToActiveAll = useCallback(() => {
    setExecPanelFocus("active");
    setExecActiveFilter("all");
  }, []);

  const attentionBadgeCount = useMemo(
    () =>
      countExecutionSessions(
        visibleSessions,
        projectScope,
        attentionContext,
        hiddenProjectIds,
      ).confirm,
    [attentionContext, hiddenProjectIds, projectScope, visibleSessions],
  );

  return {
    pendingPermissionSessionIds: effectivePendingIds,
    unreadAttentionSessionIds: unreadState.shimmerSessionIds,
    attentionContext,
    attentionBadgeCount,
    execPanelFocus,
    setExecPanelFocus,
    execActiveFilter,
    setExecActiveFilter,
    markSessionAttentionRead,
    applyOpenedSessionFocus,
    reconcileScopeFilter,
    resetToActiveAll,
  };
}
