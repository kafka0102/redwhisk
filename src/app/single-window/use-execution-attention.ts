import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { AgentStreamEventEnvelope } from "../../features/agents/agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "../../features/agents/message-stream/agent-stream-events";
import {
  countExecutionSessions,
  countUnreadAttentionForScope,
  getExecutionSessionCategory,
  reconcileAttentionSnapshot,
  type ExecutionActiveFilter,
  type ExecutionAttentionContext,
  type ExecutionPanelFocus,
  type ExecutionSessionSnapshotState,
} from "../../features/agents/single-window/execution-attention";
import type { SingleWindowProjectScope } from "../../features/agents/single-window/single-window-session-grouping";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { SingleWindowPrimaryView } from "./single-window-types";

export interface UseExecutionAttentionArgs {
  sessions: readonly AgentSessionListItem[];
  activeView: SingleWindowPrimaryView;
  selectedSessionId: number | null;
  isDraftActive: boolean;
  projectScope: SingleWindowProjectScope;
  hiddenProjectIds?: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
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
  ) => void;
  resetToActiveAll: () => void;
}

function areSetsEqual(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const item of a) {
    if (!b.has(item)) {
      return false;
    }
  }
  return true;
}

/**
 * 全局订阅 AGENT_SESSION_STREAM_EVENT 与会话快照演进，聚合待确认集合并维护左导航未读角标计数。
 */
export function useExecutionAttention({
  sessions,
  activeView,
  selectedSessionId,
  isDraftActive,
  projectScope,
  hiddenProjectIds,
  externalWaitingConfirmSessionIds,
}: UseExecutionAttentionArgs): UseExecutionAttentionResult {
  const [pendingPermissionSessionIds, setPendingPermissionSessionIds] =
    useState<Set<number>>(() => new Set());
  const [unreadAttentionSessionIds, setUnreadAttentionSessionIds] = useState<
    Set<number>
  >(() => new Set());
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

  const focusedSessionId =
    activeView === "sessions" && !isDraftActive ? selectedSessionId : null;
  const focusedSessionIdRef = useRef<number | null>(focusedSessionId);
  useEffect(() => {
    focusedSessionIdRef.current = focusedSessionId;
  }, [focusedSessionId]);

  const markSessionAttentionRead = useCallback((sessionId: number) => {
    setUnreadAttentionSessionIds((current) => {
      if (!current.has(sessionId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(sessionId);
      return next;
    });
  }, []);

  useTauriEvent<AgentStreamEventEnvelope>(
    AGENT_SESSION_STREAM_EVENT,
    (envelope) => {
      const { sessionId, event } = envelope;
      if (event.type === "permission_requested") {
        const existing =
          pendingRequestIdsBySessionRef.current.get(sessionId) ?? new Set();
        existing.add(event.request.id);
        pendingRequestIdsBySessionRef.current.set(sessionId, existing);

        setPendingPermissionSessionIds((current) => {
          if (current.has(sessionId)) {
            return current;
          }
          const next = new Set(current);
          next.add(sessionId);
          return next;
        });

        if (focusedSessionIdRef.current !== sessionId) {
          setUnreadAttentionSessionIds((current) => {
            if (current.has(sessionId)) {
              return current;
            }
            const next = new Set(current);
            next.add(sessionId);
            return next;
          });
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

        setPendingPermissionSessionIds((current) => {
          if (!current.has(sessionId)) {
            return current;
          }
          const next = new Set(current);
          next.delete(sessionId);
          return next;
        });

        setUnreadAttentionSessionIds((current) => {
          if (!current.has(sessionId)) {
            return current;
          }
          const next = new Set(current);
          next.delete(sessionId);
          return next;
        });
      }
    },
  );

  useEffect(() => {
    setUnreadAttentionSessionIds((currentUnread) => {
      const { nextSnapshot, nextUnreadSessionIds } = reconcileAttentionSnapshot(
        {
          sessions,
          previousSnapshot: previousSnapshotRef.current,
          currentUnreadSessionIds: currentUnread,
          pendingPermissionSessionIds,
          externalWaitingConfirmSessionIds,
          focusedSessionId,
        },
      );
      previousSnapshotRef.current = nextSnapshot;
      return areSetsEqual(currentUnread, nextUnreadSessionIds)
        ? currentUnread
        : nextUnreadSessionIds;
    });
  }, [
    externalWaitingConfirmSessionIds,
    focusedSessionId,
    pendingPermissionSessionIds,
    sessions,
  ]);

  const attentionContext = useMemo<ExecutionAttentionContext>(
    () => ({
      pendingPermissionSessionIds,
      externalWaitingConfirmSessionIds,
    }),
    [externalWaitingConfirmSessionIds, pendingPermissionSessionIds],
  );

  const attentionContextRef = useRef(attentionContext);
  useEffect(() => {
    attentionContextRef.current = attentionContext;
  }, [attentionContext]);

  const applyOpenedSessionFocus = useCallback(
    (session: AgentSessionListItem) => {
      const category = getExecutionSessionCategory(
        session,
        attentionContextRef.current,
      );
      if (category === "completed") {
        setExecPanelFocus("completed");
      } else {
        setExecPanelFocus("active");
        setExecActiveFilter(category === "confirm" ? "confirm" : "all");
      }
      markSessionAttentionRead(session.sessionId);
    },
    [markSessionAttentionRead],
  );

  const reconcileScopeFilter = useCallback(
    (allSessions: readonly AgentSessionListItem[], targetProjectId: number) => {
      const counts = countExecutionSessions(
        allSessions,
        targetProjectId,
        attentionContextRef.current,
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
      countUnreadAttentionForScope(
        sessions,
        unreadAttentionSessionIds,
        projectScope,
        hiddenProjectIds,
      ),
    [hiddenProjectIds, projectScope, sessions, unreadAttentionSessionIds],
  );

  return {
    pendingPermissionSessionIds,
    unreadAttentionSessionIds,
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
