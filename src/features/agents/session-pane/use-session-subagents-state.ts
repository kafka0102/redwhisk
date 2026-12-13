import { useCallback, useMemo, useState } from "react";

import {
  shouldShowSubagentSidePanelTab,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import {
  getSubagentIdFromWorkspaceTab,
  type SessionSidePanelTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";

interface UseSessionSubagentsStateOptions {
  currentSessionId: number | null;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  sidePanelTab: SessionSidePanelTab;
  openSubagentTabForSession: (sessionId: number, subagentId: string) => void;
  hasTeamAgentsPanel?: boolean;
}

const EMPTY_SUBAGENTS: SubagentDisplayItem[] = [];

function areSubagentItemsEqual(
  prev: readonly SubagentDisplayItem[] | undefined,
  next: readonly SubagentDisplayItem[],
): boolean {
  if (!prev) {
    return next.length === 0;
  }
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.subagentId !== b.subagentId ||
      a.title !== b.title ||
      a.status !== b.status ||
      a.isRunning !== b.isRunning ||
      a.latestSummary !== b.latestSummary ||
      a.lastActivityOrder !== b.lastActivityOrder ||
      a.endedOrder !== b.endedOrder ||
      a.startedAtMs !== b.startedAtMs ||
      a.endedAtMs !== b.endedAtMs ||
      a.ordinal !== b.ordinal
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 在单/多窗口容器间共享的 Subagent 花名册状态与中区 Tab 打开协调 hook。
 */
export function useSessionSubagentsState({
  currentSessionId,
  activeWorkspaceTab,
  sidePanelTab,
  openSubagentTabForSession,
  hasTeamAgentsPanel = false,
}: UseSessionSubagentsStateOptions) {
  const [subagentsBySessionId, setSubagentsBySessionId] = useState<
    Record<number, SubagentDisplayItem[]>
  >({});

  const handleSessionSubagentsChange = useCallback(
    (sessionId: number, subagents: SubagentDisplayItem[]) => {
      setSubagentsBySessionId((prev) => {
        if (areSubagentItemsEqual(prev[sessionId], subagents)) {
          return prev;
        }
        if (subagents.length === 0) {
          if (!(sessionId in prev)) {
            return prev;
          }
          const { [sessionId]: _removed, ...rest } = prev;
          return rest;
        }
        return {
          ...prev,
          [sessionId]: subagents,
        };
      });
    },
    [],
  );

  const handleOpenSubagentTab = useCallback(
    (sessionId: number, subagentId: string) => {
      openSubagentTabForSession(sessionId, subagentId);
    },
    [openSubagentTabForSession],
  );

  const clearSubagentsForSession = useCallback((sessionId: number) => {
    setSubagentsBySessionId((prev) => {
      if (!(sessionId in prev)) {
        return prev;
      }
      const { [sessionId]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

  const activeSubagents = useMemo(
    () =>
      currentSessionId != null
        ? (subagentsBySessionId[currentSessionId] ?? EMPTY_SUBAGENTS)
        : EMPTY_SUBAGENTS,
    [currentSessionId, subagentsBySessionId],
  );

  const activeSubagentId = getSubagentIdFromWorkspaceTab(activeWorkspaceTab);
  const effectiveSidePanelTab: SessionSidePanelTab =
    sidePanelTab === "subagent" &&
    !hasTeamAgentsPanel &&
    !shouldShowSubagentSidePanelTab(activeSubagents)
      ? "issue"
      : sidePanelTab;

  return {
    activeSubagents,
    activeSubagentId,
    effectiveSidePanelTab,
    handleSessionSubagentsChange,
    handleOpenSubagentTab,
    clearSubagentsForSession,
  };
}
