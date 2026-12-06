import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";

import {
  listAgentSessions,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "./agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "./agent-session-events";
import { createSessionListRefreshScheduler } from "./session-list-refresh-scheduler";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";

type Translate = ReturnType<typeof useI18n>["t"];

const SESSION_LIST_EVENT_REFRESH_DEBOUNCE_MS = 500;

interface UseAgentSessionListOptions {
  projectId: number;
  activeSessionId: number | null;
  allSessions: AgentSessionListItem[];
  isActivityVisible: boolean;
  isLoading: boolean;
  applySessionListOverlays: (
    sessions: AgentSessionListItem[],
  ) => AgentSessionListItem[];
  selectedSession: AgentSessionListItem | null;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  setShouldLoadDeferredContent: Dispatch<SetStateAction<boolean>>;
  setIsRenamingSessionTitle: Dispatch<SetStateAction<boolean>>;
  showCommandErrorAlert: (error: unknown) => void;
  t: Translate;
}

/**
 * agents-activity 的 session 列表数据层：加载 / 事件防抖刷新 / 缺失会话可见态补拉 / 改名。
 * 列表 state 留在容器（被完成流与跨簇编排共享），本 hook 只接收 setter 与上下文。
 */
export function useAgentSessionList({
  projectId,
  activeSessionId,
  allSessions,
  isActivityVisible,
  isLoading,
  applySessionListOverlays,
  selectedSession,
  setAllSessions,
  setIsLoading,
  setErrorMessage,
  setShouldLoadDeferredContent,
  setIsRenamingSessionTitle,
  showCommandErrorAlert,
  t,
}: UseAgentSessionListOptions) {
  const activeSessionIdRef = useRef(activeSessionId);
  const visibilityCycleRef = useRef(0);
  const prevVisibleRef = useRef(isActivityVisible);
  const checkedMissingSessionKeyRef = useRef<string | null>(null);
  const triggerImmediateRefreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    let isMounted = true;
    checkedMissingSessionKeyRef.current = null;

    async function loadSessions(showLoading: boolean) {
      if (showLoading) {
        const requestedSessionId = activeSessionIdRef.current;
        checkedMissingSessionKeyRef.current =
          requestedSessionId !== null
            ? `${projectId}:${visibilityCycleRef.current}:${requestedSessionId}`
            : null;
        setIsLoading(true);
      }
      setErrorMessage(null);

      try {
        const response = await listAgentSessions(projectId);
        if (!isMounted) {
          return;
        }

        setAllSessions(applySessionListOverlays(response.sessions));
      } catch (error) {
        if (!isMounted) {
          return;
        }

        setErrorMessage(getCommandErrorMessage(error, t));
      } finally {
        if (isMounted && showLoading) {
          setIsLoading(false);
          // session 列表加载完成后，延迟加载非关键内容，确保 UI 先响应
          window.requestIdleCallback(() => {
            setShouldLoadDeferredContent(true);
          });
        }
      }
    }

    const refreshScheduler = createSessionListRefreshScheduler({
      debounceMs: SESSION_LIST_EVENT_REFRESH_DEBOUNCE_MS,
      onRefresh: () => loadSessions(false),
    });

    triggerImmediateRefreshRef.current = refreshScheduler.runImmediate;

    void loadSessions(true);
    const unsubscribe = subscribeTauriEvent<AgentSessionListChangedEvent>(
      AGENT_SESSION_LIST_CHANGED_EVENT,
      (event) => {
        if (event.projectId !== projectId) {
          return;
        }
        if (event.reason === "session_started") {
          refreshScheduler.runImmediate();
          return;
        }
        refreshScheduler.schedule();
      },
    );

    return () => {
      isMounted = false;
      triggerImmediateRefreshRef.current = null;
      refreshScheduler.dispose();
      unsubscribe();
    };
  }, [
    applySessionListOverlays,
    projectId,
    setAllSessions,
    setErrorMessage,
    setIsLoading,
    setShouldLoadDeferredContent,
    t,
  ]);

  useEffect(() => {
    const becameVisible = !prevVisibleRef.current && isActivityVisible;
    prevVisibleRef.current = isActivityVisible;
    if (becameVisible) {
      visibilityCycleRef.current += 1;
    }

    if (!isActivityVisible || isLoading || activeSessionId === null) {
      return;
    }

    const missingSessionKey = `${projectId}:${visibilityCycleRef.current}:${activeSessionId}`;
    const hasActiveSession = allSessions.some(
      (session) => session.sessionId === activeSessionId,
    );
    if (hasActiveSession) {
      checkedMissingSessionKeyRef.current = missingSessionKey;
      return;
    }

    if (checkedMissingSessionKeyRef.current === missingSessionKey) {
      return;
    }
    checkedMissingSessionKeyRef.current = missingSessionKey;
    triggerImmediateRefreshRef.current?.();
  }, [activeSessionId, allSessions, isActivityVisible, isLoading, projectId]);

  const refreshSessions = useCallback(async () => {
    const response = await listAgentSessions(projectId);
    const nextSessions = applySessionListOverlays(response.sessions);
    setAllSessions(nextSessions);
    return nextSessions;
  }, [applySessionListOverlays, projectId, setAllSessions]);

  async function handleRenameSessionTitle(sessionId: number, title: string) {
    if (!selectedSession || selectedSession.sessionId !== sessionId) {
      return;
    }

    setIsRenamingSessionTitle(true);
    try {
      const result = await updateAgentSessionTitle({
        projectId,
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
  }

  return {
    refreshSessions,
    handleRenameSessionTitle,
  };
}
