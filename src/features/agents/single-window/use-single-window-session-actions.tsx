import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { useI18n } from "../../../shared/i18n/i18n";
import {
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../agent-session-commands";
import type { SessionWorkspaceEntry } from "../session-pane/agents-session-pane";
import { useSessionPaneCache } from "../session-pane/use-session-pane-cache";
import { SessionBrowserTab } from "../session-workspace/session-browser-tab";
import { LazySessionTerminalTab } from "../session-workspace/session-workspace-lazy-views";
import type {
  SessionInlineTerminal,
  SessionInlineTerminalPanelState,
} from "../session-workspace/session-inline-terminal-panel-state";
import type { SessionWorkspaceToolTab } from "../session-workspace/session-workspace-tabs";
import type { SessionWorkspaceTabState } from "../session-workspace/use-session-workspace-cache";
import type { SessionBrowserToolTab } from "../use-session-tool-tabs";
import { useStandaloneSessionDelete } from "../use-standalone-session-delete";

const MAX_CACHED_SESSION_VIEWS = 3;
const MAX_HARD_CACHED_SESSION_VIEWS = 5;
const EMPTY_TERMINALS: readonly SessionInlineTerminal[] = [];
const EMPTY_BROWSER_TABS: readonly SessionBrowserToolTab[] = [];

interface CachedSessionWorkspace {
  entry: SessionWorkspaceEntry;
  openSubagentIds: readonly string[];
  terminals: readonly SessionInlineTerminal[];
  browserTabs: readonly SessionBrowserToolTab[];
}

function areArraysShallowEqual<T>(
  left: readonly T[],
  right: readonly T[],
): boolean {
  if (left === right) {
    return true;
  }
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function isSameSessionWorkspaceEntry(
  prev: CachedSessionWorkspace,
  session: AgentSessionListItem,
  tabState: SessionWorkspaceTabState,
  toolTabs: SessionWorkspaceToolTab[],
): boolean {
  const prevEntry = prev.entry;
  const isTurnRunning =
    session.status === "running" && session.isTurnRunning === true;
  return (
    prevEntry.projectId === session.projectId &&
    prevEntry.issueId === session.issueId &&
    prevEntry.issueNumber === session.issueNumber &&
    prevEntry.agentType === session.agentType &&
    prevEntry.agentProfileId === session.agentProfileId &&
    prevEntry.agentProfileName === session.agentProfileName &&
    prevEntry.sessionStatus === session.status &&
    prevEntry.attention === session.attention &&
    prevEntry.issueStatus === (session.issueStatus ?? null) &&
    prevEntry.isTurnRunning === isTurnRunning &&
    prevEntry.displayMode === session.displayMode &&
    prevEntry.logPath === session.logPath &&
    prevEntry.runtimeLogPath === session.runtimeLogPath &&
    prevEntry.workspacePath === session.workspacePath &&
    prevEntry.activeWorkspaceTab === tabState.activeWorkspaceTab &&
    prevEntry.changeTab === tabState.changeTab &&
    prevEntry.fileTab === tabState.fileTab &&
    prevEntry.toolTabs === toolTabs &&
    areArraysShallowEqual(prev.openSubagentIds, tabState.openSubagentIds)
  );
}

type Messages = ReturnType<typeof useI18n>["messages"];

interface UseSingleWindowSessionActionsArgs {
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
  selectedSession: AgentSessionListItem | null;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  onSelectSession?: (sessionId: number | null) => void;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  showCommandErrorAlert: (error: unknown) => void;
  messages: Messages;
  workspaceCacheVersion: number;
  getWorkspaceTabState: (sessionId: number) => SessionWorkspaceTabState;
  terminalPanelStateBySessionId: Record<
    number,
    SessionInlineTerminalPanelState
  >;
  browserTabsBySessionId: Record<number, SessionBrowserToolTab[]>;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
}

function createSessionWorkspaceEntriesReconciler() {
  let prevEntries: SessionWorkspaceEntry[] = [];
  let prevBySessionId: ReadonlyMap<number, CachedSessionWorkspace> = new Map();

  return (input: {
    cachedSessionIds: readonly number[];
    sessionsById: ReadonlyMap<number, AgentSessionListItem>;
    getWorkspaceTabState: (sessionId: number) => SessionWorkspaceTabState;
    terminalPanelStateBySessionId: Record<
      number,
      SessionInlineTerminalPanelState
    >;
    browserTabsBySessionId: Record<number, SessionBrowserToolTab[]>;
    messages: Messages;
  }): SessionWorkspaceEntry[] => {
    const nextEntries: SessionWorkspaceEntry[] = [];
    const nextBySessionId = new Map<number, CachedSessionWorkspace>();
    let changed = false;

    for (const sessionId of input.cachedSessionIds) {
      const session = input.sessionsById.get(sessionId);
      if (!session) {
        continue;
      }
      const prev = prevBySessionId.get(sessionId);
      const tabState = input.getWorkspaceTabState(sessionId);
      const terminals =
        input.terminalPanelStateBySessionId[sessionId]?.terminals ??
        EMPTY_TERMINALS;
      const browserTabs =
        input.browserTabsBySessionId[sessionId] ?? EMPTY_BROWSER_TABS;
      const getBrowserTabLabel = (index: number) =>
        index === 0
          ? input.messages.agentsFeature.browserTool
          : input.messages.agentsFeature.browserToolWithIndex(index + 1);
      const canReuseToolTabs =
        prev !== undefined &&
        prev.entry.projectId === session.projectId &&
        areArraysShallowEqual(prev.terminals, terminals) &&
        areArraysShallowEqual(prev.browserTabs, browserTabs) &&
        browserTabs.every(
          (_, index) =>
            prev.entry.toolTabs[terminals.length + index]?.label ===
            getBrowserTabLabel(index),
        );
      const toolTabs: SessionWorkspaceToolTab[] = canReuseToolTabs
        ? prev.entry.toolTabs
        : [
            ...terminals.map((terminal) => ({
              id: `terminal:${terminal.terminalSessionId}` as const,
              kind: "terminal" as const,
              label: terminal.name,
              content: (
                <Suspense fallback={null}>
                  <LazySessionTerminalTab
                    projectId={session.projectId}
                    sessionId={terminal.terminalSessionId}
                  />
                </Suspense>
              ),
            })),
            ...browserTabs.map((tab, index) => ({
              id: `browser:${tab.id}` as const,
              kind: "browser" as const,
              label: getBrowserTabLabel(index),
              content: <SessionBrowserTab />,
            })),
          ];

      const entry: SessionWorkspaceEntry =
        prev !== undefined &&
        isSameSessionWorkspaceEntry(prev, session, tabState, toolTabs)
          ? prev.entry
          : {
              sessionId,
              projectId: session.projectId,
              issueId: session.issueId,
              issueNumber: session.issueNumber,
              agentType: session.agentType,
              agentProfileId: session.agentProfileId,
              agentProfileName: session.agentProfileName,
              sessionStatus: session.status,
              attention: session.attention,
              issueStatus: session.issueStatus ?? null,
              isTurnRunning:
                session.status === "running" && session.isTurnRunning === true,
              displayMode: session.displayMode,
              logPath: session.logPath,
              runtimeLogPath: session.runtimeLogPath,
              activeWorkspaceTab: tabState.activeWorkspaceTab,
              changeTab: tabState.changeTab,
              fileTab: tabState.fileTab,
              openSubagentIds: tabState.openSubagentIds,
              toolTabs,
              workspacePath: session.workspacePath,
            };

      if (prevEntries[nextEntries.length] !== entry) {
        changed = true;
      }
      nextEntries.push(entry);
      nextBySessionId.set(sessionId, {
        entry,
        openSubagentIds: tabState.openSubagentIds,
        terminals,
        browserTabs,
      });
    }

    if (nextEntries.length !== prevEntries.length) {
      changed = true;
    }
    if (!changed) {
      return prevEntries;
    }
    prevEntries = nextEntries;
    prevBySessionId = nextBySessionId;
    return nextEntries;
  };
}

/**
 * 单窗口跨项目会话的实例池保活、多项目工作区条目组装、内联改名与删除清理。
 */
export function useSingleWindowSessionActions({
  sessionsById,
  selectedSession,
  setAllSessions,
  refreshSessions,
  onSelectSession,
  setIsTransitionMenuOpen,
  showCommandErrorAlert,
  messages,
  workspaceCacheVersion,
  getWorkspaceTabState,
  terminalPanelStateBySessionId,
  browserTabsBySessionId,
  clearToolTabsForSession,
  clearSubagentsForSession,
}: UseSingleWindowSessionActionsArgs) {
  const [isRenamingSessionTitle, setIsRenamingSessionTitle] = useState(false);

  const currentSessionId = selectedSession?.sessionId ?? null;

  // 仅保护当前正在执行 Turn 的会话；空闲或 review 态但 status="running" 的会话
  // 允许按 LRU 淘汰，避免长时运行下保活池与工作区缓存无界增长。
  const isOpenSession = useCallback(
    (sessionId: number) => {
      const session = sessionsById.get(sessionId);
      return session?.status === "running" && session.isTurnRunning === true;
    },
    [sessionsById],
  );

  const { cachedSessionIds, remove: removeCachedSession } = useSessionPaneCache(
    {
      currentSessionId,
      maxCached: MAX_CACHED_SESSION_VIEWS,
      hardMaxCached: MAX_HARD_CACHED_SESSION_VIEWS,
      isOpenSession,
    },
  );

  // 当缓存中的某个 sessionId 已被删除不再存在于全量列表时，从实例池移除。
  useEffect(() => {
    for (const cachedSessionId of cachedSessionIds) {
      if (!sessionsById.has(cachedSessionId)) {
        removeCachedSession(cachedSessionId);
      }
    }
  }, [cachedSessionIds, removeCachedSession, sessionsById]);

  const [reconcileSessionWorkspaces] = useState(() =>
    createSessionWorkspaceEntriesReconciler(),
  );

  const sessionWorkspaces = useMemo(() => {
    void workspaceCacheVersion;
    return reconcileSessionWorkspaces({
      cachedSessionIds,
      sessionsById,
      getWorkspaceTabState,
      terminalPanelStateBySessionId,
      browserTabsBySessionId,
      messages,
    });
  }, [
    browserTabsBySessionId,
    cachedSessionIds,
    getWorkspaceTabState,
    messages,
    reconcileSessionWorkspaces,
    sessionsById,
    terminalPanelStateBySessionId,
    workspaceCacheVersion,
  ]);

  const handleRenameSessionTitle = useCallback(
    async (sessionId: number, title: string) => {
      const targetSession = sessionsById.get(sessionId);
      if (!targetSession) {
        return;
      }

      setIsRenamingSessionTitle(true);
      try {
        const result = await updateAgentSessionTitle({
          projectId: targetSession.projectId,
          sessionId,
          title,
        });
        setAllSessions((currentSessions) =>
          currentSessions.map((session) =>
            session.sessionId === result.sessionId
              ? {
                  ...session,
                  title: result.title,
                  lastActiveAt: session.lastActiveAt + 1,
                }
              : session,
          ),
        );
        await refreshSessions();
      } catch (error) {
        showCommandErrorAlert(error);
        throw error;
      } finally {
        setIsRenamingSessionTitle(false);
      }
    },
    [refreshSessions, sessionsById, setAllSessions, showCommandErrorAlert],
  );

  const {
    isDeletingSession,
    deleteTargetSession,
    setDeleteTargetSession,
    handleDeleteSession,
    executeDeleteSession,
    deleteProgressDialogProps,
  } = useStandaloneSessionDelete({
    selectedSession,
    currentSessionId,
    setAllSessions,
    refreshSessions,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    messages,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
    onSelectSession,
  });

  return {
    cachedSessionIds,
    sessionWorkspaces,
    removeCachedSession,
    isDeletingSession,
    deleteTargetSession,
    setDeleteTargetSession,
    deleteProgressDialogProps,
    isRenamingSessionTitle,
    handleRenameSessionTitle,
    handleDeleteSession,
    executeDeleteSession,
  };
}
