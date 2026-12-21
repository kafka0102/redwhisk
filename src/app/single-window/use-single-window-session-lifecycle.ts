import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import { createSessionListRefreshScheduler } from "../../features/agents/session-list-refresh-scheduler";
import {
  OPEN_AGENT_SESSION_EVENT,
  type OpenAgentSessionEventPayload,
} from "../../features/agents/session-notifications/session-monitor-commands";
import {
  clearAllTerminalsForSession,
  clearShellTerminalsForSession,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import {
  getSingleWindowSessionStatusTab,
  type SingleWindowSessionStatusTab,
} from "../../features/agents/single-window/single-window-session-grouping";
import {
  initializeLocalData,
  listProjects,
  type ProjectListItem,
} from "../../features/project/project-commands";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { mergeSessionsWithStructuralSharing } from "./session-list-structural-sharing";
import type {
  SingleWindowDraftSession,
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";

const SESSION_LIST_REFRESH_DEBOUNCE_MS = 120;

export interface UseSingleWindowSessionLifecycleOptions {
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  allSessionsRef: MutableRefObject<AgentSessionListItem[]>;
  projectScopeRef: MutableRefObject<SingleWindowProjectScope>;
  tRef: RefObject<ReturnType<typeof useI18n>["t"]>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  applyProjectList: (projects: ProjectListItem[]) => void;
  setProjectScope: Dispatch<SetStateAction<SingleWindowProjectScope>>;
  setActiveView: Dispatch<SetStateAction<SingleWindowPrimaryView>>;
  setDraftSession: Dispatch<SetStateAction<SingleWindowDraftSession | null>>;
  setStatusTab: Dispatch<SetStateAction<SingleWindowSessionStatusTab>>;
  setSelectedSessionId: Dispatch<SetStateAction<number | null>>;
  setNoticeError: Dispatch<SetStateAction<string | null>>;
  onTouchProjectMru: (projectId: number) => void;
  onSessionOpened?: (session: AgentSessionListItem) => void;
}

/** 管理单窗口工作台初始化数据加载、会话事件同步、终端清理与跨窗口会话直达。 */
export function useSingleWindowSessionLifecycle({
  allSessions,
  setAllSessions,
  allSessionsRef,
  projectScopeRef,
  tRef,
  refreshSessions,
  applyProjectList,
  setProjectScope,
  setActiveView,
  setDraftSession,
  setStatusTab,
  setSelectedSessionId,
  setNoticeError,
  onTouchProjectMru,
  onSessionOpened,
}: UseSingleWindowSessionLifecycleOptions) {
  const { t } = useI18n();
  const prevSessionsByIdRef = useRef<Map<number, AgentSessionListItem>>(
    new Map(),
  );

  useEffect(() => {
    const prevById = prevSessionsByIdRef.current;
    const nextById = new Map<number, AgentSessionListItem>();
    for (const session of allSessions) {
      nextById.set(session.sessionId, session);
      const prev = prevById.get(session.sessionId);
      const wasClosedOrCompleted = prev
        ? prev.status === "closed" ||
          prev.issueStatus === "completed" ||
          prev.issueStatus === "cancelled"
        : false;
      const isClosedOrCompleted =
        session.status === "closed" ||
        session.issueStatus === "completed" ||
        session.issueStatus === "cancelled";
      if (prev && !wasClosedOrCompleted && isClosedOrCompleted) {
        clearShellTerminalsForSession(session.sessionId);
      }
    }
    for (const prevSessionId of prevById.keys()) {
      if (!nextById.has(prevSessionId)) {
        clearAllTerminalsForSession(prevSessionId);
      }
    }
    prevSessionsByIdRef.current = nextById;
  }, [allSessions]);

  useEffect(() => {
    let isMounted = true;
    const applySessions = (nextSessions: AgentSessionListItem[]) => {
      const merged = mergeSessionsWithStructuralSharing(
        allSessionsRef.current,
        nextSessions,
      );
      allSessionsRef.current = merged;
      setAllSessions((prev) =>
        mergeSessionsWithStructuralSharing(prev, merged),
      );
    };
    const refreshScheduler = createSessionListRefreshScheduler({
      debounceMs: SESSION_LIST_REFRESH_DEBOUNCE_MS,
      onRefresh: async () => {
        try {
          const response = await listAgentSessions(null);
          if (isMounted) {
            applySessions(response.sessions);
          }
        } catch (error: unknown) {
          if (isMounted) {
            setNoticeError(getCommandErrorMessage(error, tRef.current));
          }
        }
      },
    });

    async function initialize() {
      try {
        await initializeLocalData();
      } catch (error: unknown) {
        if (isMounted) {
          setNoticeError(getCommandErrorMessage(error, tRef.current));
        }
        return;
      }

      const [projectsResult, sessionsResult] = await Promise.allSettled([
        listProjects(),
        listAgentSessions(null),
      ]);

      if (!isMounted) {
        return;
      }

      if (projectsResult.status === "fulfilled") {
        applyProjectList(projectsResult.value.projects);
      } else {
        setNoticeError(
          getCommandErrorMessage(projectsResult.reason, tRef.current),
        );
      }

      if (sessionsResult.status === "fulfilled") {
        applySessions(sessionsResult.value.sessions);
      } else {
        setNoticeError(
          getCommandErrorMessage(sessionsResult.reason, tRef.current),
        );
      }
    }

    void initialize();

    const unsubscribe = subscribeTauriEvent<AgentSessionListChangedEvent>(
      AGENT_SESSION_LIST_CHANGED_EVENT,
      (event) => {
        if (event.reason === "session_started") {
          refreshScheduler.runImmediate();
          return;
        }
        refreshScheduler.schedule();
      },
    );

    return () => {
      isMounted = false;
      refreshScheduler.dispose();
      unsubscribe();
    };
  }, [allSessionsRef, applyProjectList, setAllSessions, setNoticeError, tRef]);

  const openSessionById = useCallback(
    async (sessionId: number) => {
      setNoticeError(null);

      let target =
        allSessionsRef.current.find(
          (session) => session.sessionId === sessionId,
        ) ?? null;

      if (!target) {
        try {
          const refreshed = await refreshSessions();
          target =
            refreshed.find((session) => session.sessionId === sessionId) ??
            null;
        } catch (error: unknown) {
          const message = getCommandErrorMessage(error, t);
          setNoticeError(message);
          return;
        }
      }

      if (!target) {
        const notFoundMessage = t("singleWindow.openSessionNotFound", {
          sessionId,
        });
        setNoticeError(notFoundMessage);
        return;
      }

      const targetTab = getSingleWindowSessionStatusTab(target) ?? "running";
      setActiveView("sessions");
      setDraftSession(null);
      setStatusTab(targetTab);
      if (
        projectScopeRef.current !== "all" &&
        projectScopeRef.current !== target.projectId
      ) {
        projectScopeRef.current = "all";
        setProjectScope("all");
      }
      setSelectedSessionId(target.sessionId);
      onTouchProjectMru(target.projectId);
      onSessionOpened?.(target);
    },
    [
      allSessionsRef,
      onSessionOpened,
      onTouchProjectMru,
      projectScopeRef,
      refreshSessions,
      setActiveView,
      setDraftSession,
      setNoticeError,
      setProjectScope,
      setSelectedSessionId,
      setStatusTab,
      t,
    ],
  );

  useEffect(() => {
    const unsubscribe = subscribeTauriEvent<OpenAgentSessionEventPayload>(
      OPEN_AGENT_SESSION_EVENT,
      (payload) => {
        void openSessionById(payload.sessionId);
      },
    );
    return () => {
      unsubscribe();
    };
  }, [openSessionById]);

  return { openSessionById };
}
