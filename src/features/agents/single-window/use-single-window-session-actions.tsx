import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { useI18n } from "../../../shared/i18n/i18n";
import {
  agentTuiTerminalViewKey,
  clearTerminalViewState,
} from "../../../shared/terminal/terminal-view-state";
import { toast } from "../../../shared/toast";
import {
  deleteAgentSession,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../agent-session-commands";
import { clearComposerDraft } from "../composer/use-agent-composer";
import { clearMessageStreamReturnState } from "../message-stream/message-stream-return-state";
import type { SessionWorkspaceEntry } from "../session-pane/agents-session-pane";
import { clearArchiveReviewScrollState } from "../session-pane/archive-review-scroll-state";
import { useSessionPaneCache } from "../session-pane/use-session-pane-cache";
import { SessionBrowserTab } from "../session-workspace/session-browser-tab";
import { SessionTerminalTab } from "../session-workspace/session-terminal-tab";
import type { SessionInlineTerminalPanelState } from "../session-workspace/session-inline-terminal-panel-state";
import type { SessionWorkspaceToolTab } from "../session-workspace/session-workspace-tabs";
import {
  clearSessionWorkspaceCache,
  type SessionWorkspaceTabState,
} from "../session-workspace/use-session-workspace-cache";
import type { SessionBrowserToolTab } from "../use-session-tool-tabs";

const MAX_CACHED_SESSION_VIEWS = 5;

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
}: UseSingleWindowSessionActionsArgs) {
  const [isDeletingSession, setIsDeletingSession] = useState(false);
  const [deleteTargetSession, setDeleteTargetSession] =
    useState<AgentSessionListItem | null>(null);
  const [isRenamingSessionTitle, setIsRenamingSessionTitle] = useState(false);

  const currentSessionId = selectedSession?.sessionId ?? null;

  const isOpenSession = useCallback(
    (sessionId: number) => sessionsById.get(sessionId)?.status === "running",
    [sessionsById],
  );

  const { cachedSessionIds, remove: removeCachedSession } = useSessionPaneCache(
    {
      currentSessionId,
      maxCached: MAX_CACHED_SESSION_VIEWS,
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

  const sessionWorkspaces = useMemo<SessionWorkspaceEntry[]>(() => {
    void workspaceCacheVersion;
    return cachedSessionIds.flatMap((sessionId) => {
      const session = sessionsById.get(sessionId);
      if (!session) {
        return [];
      }
      const tabState = getWorkspaceTabState(sessionId);
      const terminals =
        terminalPanelStateBySessionId[sessionId]?.terminals ?? [];
      const browserTabs = browserTabsBySessionId[sessionId] ?? [];
      const toolTabs: SessionWorkspaceToolTab[] = [
        ...terminals.map((terminal) => ({
          id: `terminal:${terminal.terminalSessionId}` as const,
          kind: "terminal" as const,
          label: terminal.name,
          content: (
            <SessionTerminalTab
              projectId={session.projectId}
              sessionId={terminal.terminalSessionId}
            />
          ),
        })),
        ...browserTabs.map((tab, index) => ({
          id: `browser:${tab.id}` as const,
          kind: "browser" as const,
          label:
            index === 0
              ? messages.agentsFeature.browserTool
              : messages.agentsFeature.browserToolWithIndex(index + 1),
          content: <SessionBrowserTab />,
        })),
      ];
      return [
        {
          sessionId,
          projectId: session.projectId,
          issueId: session.issueId,
          agentType: session.agentType,
          agentProfileId: session.agentProfileId,
          agentProfileName: session.agentProfileName,
          sessionStatus: session.status,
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
        },
      ];
    });
  }, [
    browserTabsBySessionId,
    cachedSessionIds,
    getWorkspaceTabState,
    messages.agentsFeature,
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

  const handleDeleteSession = useCallback(() => {
    if (!selectedSession || selectedSession.issueId !== null) {
      return;
    }
    setDeleteTargetSession(selectedSession);
  }, [selectedSession]);

  const executeDeleteSession = useCallback(
    async (targetSession: AgentSessionListItem, deleteWorktree: boolean) => {
      const deletedSessionId = targetSession.sessionId;
      const deletedProjectId = targetSession.projectId;
      setIsTransitionMenuOpen(false);
      setIsDeletingSession(true);

      try {
        await deleteAgentSession({
          projectId: deletedProjectId,
          sessionId: deletedSessionId,
          deleteWorktree,
        });
        clearComposerDraft(deletedSessionId);
        clearToolTabsForSession(deletedSessionId);
        clearSessionWorkspaceCache(deletedSessionId);
        clearMessageStreamReturnState(deletedSessionId);
        clearArchiveReviewScrollState(deletedSessionId);
        clearTerminalViewState(
          agentTuiTerminalViewKey(deletedProjectId, deletedSessionId),
        );
        removeCachedSession(deletedSessionId);
        setAllSessions((currentSessions) =>
          currentSessions.filter(
            (session) => session.sessionId !== deletedSessionId,
          ),
        );
        await refreshSessions();
        if (currentSessionId === deletedSessionId) {
          onSelectSession?.(null);
        }
        toast.success(messages.toast.deleteSuccess);
      } catch (error) {
        showCommandErrorAlert(error);
        try {
          await refreshSessions();
        } catch {
          // Keep the command failure visible; future session events can retry refresh.
        }
      } finally {
        setIsDeletingSession(false);
      }
    },
    [
      clearToolTabsForSession,
      currentSessionId,
      messages.toast.deleteSuccess,
      onSelectSession,
      refreshSessions,
      removeCachedSession,
      setAllSessions,
      setIsTransitionMenuOpen,
      showCommandErrorAlert,
    ],
  );

  return {
    cachedSessionIds,
    sessionWorkspaces,
    isDeletingSession,
    deleteTargetSession,
    setDeleteTargetSession,
    isRenamingSessionTitle,
    handleRenameSessionTitle,
    handleDeleteSession,
    executeDeleteSession,
  };
}
