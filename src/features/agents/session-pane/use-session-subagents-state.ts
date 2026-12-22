import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  shouldShowSubagentSidePanelTab,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import {
  getSubagentIdFromWorkspaceTab,
  resolveEffectiveSidePanelTab,
  type SessionSidePanelTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";

interface UseSessionSubagentsStateOptions {
  currentSessionId: number | null;
  /** 可选：覆写右侧 Subagent 面板读取的目标 Session ID；未传时回退 currentSessionId。 */
  targetSessionId?: number | null;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  sidePanelTab: SessionSidePanelTab;
  openSubagentTabForSession: (sessionId: number, subagentId: string) => void;
  hasTeamAgentsPanel?: boolean;
}

const EMPTY_SUBAGENTS: SubagentDisplayItem[] = [];
const SUBAGENT_SUMMARY_THROTTLE_MS = 250;

type SubagentItemsDiff = "equal" | "summary_only" | "structural";

function diffSubagentItems(
  prev: readonly SubagentDisplayItem[] | undefined,
  next: readonly SubagentDisplayItem[],
): SubagentItemsDiff {
  if (!prev) {
    return next.length === 0 ? "equal" : "structural";
  }
  if (prev.length !== next.length) {
    return "structural";
  }
  let summaryChanged = false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.subagentId !== b.subagentId ||
      a.title !== b.title ||
      a.status !== b.status ||
      a.isRunning !== b.isRunning ||
      a.startedAtMs !== b.startedAtMs ||
      a.endedAtMs !== b.endedAtMs ||
      a.ordinal !== b.ordinal
    ) {
      return "structural";
    }
    if (a.latestSummary !== b.latestSummary) {
      summaryChanged = true;
    }
  }
  return summaryChanged ? "summary_only" : "equal";
}

/**
 * 在单/多窗口容器间共享的 Subagent 花名册状态与中区 Tab 打开协调 hook。
 */
export function useSessionSubagentsState({
  currentSessionId,
  targetSessionId,
  activeWorkspaceTab,
  sidePanelTab,
  openSubagentTabForSession,
  hasTeamAgentsPanel = false,
}: UseSessionSubagentsStateOptions) {
  const [subagentsBySessionId, setSubagentsBySessionId] = useState<
    Record<number, SubagentDisplayItem[]>
  >({});
  const committedBySessionRef = useRef<Record<number, SubagentDisplayItem[]>>(
    {},
  );
  const pendingBySessionRef = useRef<Record<number, SubagentDisplayItem[]>>({});
  const timersRef = useRef<Record<number, number>>({});

  const clearPendingTimer = useCallback((sessionId: number) => {
    const timer = timersRef.current[sessionId];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      delete timersRef.current[sessionId];
    }
    delete pendingBySessionRef.current[sessionId];
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    const pending = pendingBySessionRef.current;
    return () => {
      for (const key of Object.keys(timers)) {
        const sessionId = Number(key);
        window.clearTimeout(timers[sessionId]);
        delete timers[sessionId];
        delete pending[sessionId];
      }
    };
  }, []);

  const handleSessionSubagentsChange = useCallback(
    (sessionId: number, subagents: SubagentDisplayItem[]) => {
      const committed = committedBySessionRef.current[sessionId];
      const diff = diffSubagentItems(committed, subagents);
      if (diff === "equal") {
        clearPendingTimer(sessionId);
        return;
      }
      if (diff === "summary_only") {
        pendingBySessionRef.current[sessionId] = subagents;
        if (timersRef.current[sessionId] === undefined) {
          timersRef.current[sessionId] = window.setTimeout(() => {
            delete timersRef.current[sessionId];
            const pending = pendingBySessionRef.current[sessionId];
            delete pendingBySessionRef.current[sessionId];
            committedBySessionRef.current[sessionId] = pending;
            setSubagentsBySessionId((prev) => ({
              ...prev,
              [sessionId]: pending,
            }));
          }, SUBAGENT_SUMMARY_THROTTLE_MS);
        }
        return;
      }
      clearPendingTimer(sessionId);
      if (subagents.length === 0) {
        delete committedBySessionRef.current[sessionId];
        setSubagentsBySessionId((prev) => {
          const { [sessionId]: _removed, ...rest } = prev;
          return rest;
        });
        return;
      }
      committedBySessionRef.current[sessionId] = subagents;
      setSubagentsBySessionId((prev) => ({
        ...prev,
        [sessionId]: subagents,
      }));
    },
    [clearPendingTimer],
  );

  const handleOpenSubagentTab = useCallback(
    (sessionId: number, subagentId: string) => {
      openSubagentTabForSession(sessionId, subagentId);
    },
    [openSubagentTabForSession],
  );

  const clearSubagentsForSession = useCallback(
    (sessionId: number) => {
      clearPendingTimer(sessionId);
      delete committedBySessionRef.current[sessionId];
      setSubagentsBySessionId((prev) => {
        if (!(sessionId in prev)) {
          return prev;
        }
        const { [sessionId]: _removed, ...rest } = prev;
        return rest;
      });
    },
    [clearPendingTimer],
  );

  const resolvedTargetId =
    targetSessionId !== undefined ? targetSessionId : currentSessionId;
  const activeSubagents = useMemo(
    () =>
      resolvedTargetId != null
        ? (subagentsBySessionId[resolvedTargetId] ?? EMPTY_SUBAGENTS)
        : EMPTY_SUBAGENTS,
    [resolvedTargetId, subagentsBySessionId],
  );

  const activeSubagentId = getSubagentIdFromWorkspaceTab(activeWorkspaceTab);
  const effectiveSidePanelTab = resolveEffectiveSidePanelTab(sidePanelTab, {
    hasMembersPanel: hasTeamAgentsPanel,
    hasSubagentsPanel: shouldShowSubagentSidePanelTab(activeSubagents),
  });

  return {
    subagentsBySessionId,
    activeSubagents,
    activeSubagentId,
    effectiveSidePanelTab,
    handleSessionSubagentsChange,
    handleOpenSubagentTab,
    clearSubagentsForSession,
  };
}
