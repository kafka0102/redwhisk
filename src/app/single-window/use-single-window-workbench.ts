import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { toast } from "sonner";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import {
  clearAllTerminalsForSession,
  clearShellTerminalsForSession,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import { createSessionListRefreshScheduler } from "../../features/agents/session-list-refresh-scheduler";
import {
  OPEN_AGENT_SESSION_EVENT,
  type OpenAgentSessionEventPayload,
} from "../../features/agents/session-notifications/session-monitor-commands";
import {
  getSingleWindowSessionStatusTab,
  type SingleWindowSessionStatusTab,
} from "../../features/agents/single-window/single-window-session-grouping";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import type { UnifiedSettingsSection } from "../../features/settings/unified-settings-types";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type {
  SingleWindowAnchoredProjectState,
  SingleWindowDraftSession,
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
  SingleWindowWorkspaceTab,
} from "./single-window-types";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";
import { useSingleWindowProjectSync } from "./use-single-window-project-sync";

const SESSION_LIST_REFRESH_DEBOUNCE_MS = 120;

export function useSingleWindowWorkbench() {
  const { t } = useI18n();
  const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([]);
  const [projectScope, setProjectScope] =
    useState<SingleWindowProjectScope>("all");
  const [anchoredProjectState, setAnchoredProjectState] =
    useState<SingleWindowAnchoredProjectState>({
      projectId: null,
      isLocked: false,
    });
  const anchoredProjectId = anchoredProjectState.projectId;
  const [activeView, setActiveView] =
    useState<SingleWindowPrimaryView>("sessions");
  const [statusTab, setStatusTab] =
    useState<SingleWindowSessionStatusTab>("running");
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(
    null,
  );
  const [draftSession, setDraftSession] =
    useState<SingleWindowDraftSession | null>(null);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<UnifiedSettingsSection>("general");
  const [workspaceTab, setWorkspaceTab] =
    useState<SingleWindowWorkspaceTab>("code");
  const [
    projectTerminalsStateByProjectId,
    setProjectTerminalsStateByProjectId,
  ] = useState<Record<number, ProjectTerminalsActivityState>>({});
  const [noticeError, setNoticeError] = useState<string | null>(null);

  const allSessionsRef = useRef(allSessions);
  const prevSessionsByIdRef = useRef<Map<number, AgentSessionListItem>>(
    new Map(),
  );
  const projectScopeRef = useRef(projectScope);
  const tRef = useRef(t);

  useEffect(() => {
    allSessionsRef.current = allSessions;
    projectScopeRef.current = projectScope;
    tRef.current = t;
  }, [allSessions, projectScope, t]);

  useEffect(() => {
    const prevById = prevSessionsByIdRef.current;
    const nextById = new Map<number, AgentSessionListItem>();
    for (const session of allSessions) {
      nextById.set(session.sessionId, session);
      const prev = prevById.get(session.sessionId);
      const wasClosedOrCompleted = prev
        ? prev.status === "closed" || prev.issueStatus === "completed"
        : false;
      const isClosedOrCompleted =
        session.status === "closed" || session.issueStatus === "completed";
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

  const refreshSessions = useCallback(async () => {
    const response = await listAgentSessions(null);
    setAllSessions(response.sessions);
    allSessionsRef.current = response.sessions;
    return response.sessions;
  }, []);

  const followSessionProject = useCallback((projectId: number) => {
    setAnchoredProjectState((current) =>
      current.isLocked ? current : { projectId, isLocked: false },
    );
  }, []);

  const {
    projects,
    createProjectDraft,
    setCreateProjectDraft,
    applyProjectList,
    refreshProjects,
    handleProjectUpdated,
    handleProjectRemoved,
    handleRequestAddProject,
    handleCreateProjectConfirmed,
  } = useSingleWindowProjectSync({
    setNoticeError,
    allSessionsRef,
    refreshSessions,
    setProjectScope,
    setAnchoredProjectState,
    setSelectedSessionId,
    setDraftSession,
  });

  useEffect(() => {
    let isMounted = true;
    const refreshScheduler = createSessionListRefreshScheduler({
      debounceMs: SESSION_LIST_REFRESH_DEBOUNCE_MS,
      onRefresh: async () => {
        try {
          const response = await listAgentSessions(null);
          if (isMounted) {
            setAllSessions(response.sessions);
            allSessionsRef.current = response.sessions;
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
        setAllSessions(sessionsResult.value.sessions);
        allSessionsRef.current = sessionsResult.value.sessions;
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
  }, [applyProjectList]);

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
          toast.error(message);
          return;
        }
      }

      if (!target) {
        const notFoundMessage = t("singleWindow.openSessionNotFound", {
          sessionId,
        });
        setNoticeError(notFoundMessage);
        toast.error(notFoundMessage);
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
        setProjectScope("all");
      }
      setSelectedSessionId(target.sessionId);
      followSessionProject(target.projectId);
    },
    [followSessionProject, refreshSessions, t],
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

  const issueNavigation = useSingleWindowIssueNavigation({
    projectScopeRef,
    anchoredProjectId,
    setProjectScope,
    onFollowSessionProject: followSessionProject,
    setActiveView,
  });

  const handleSelectProjectScope = useCallback(
    (scope: SingleWindowProjectScope) => {
      setProjectScope(scope);
      if (scope !== "all") {
        setAnchoredProjectState({ projectId: scope, isLocked: true });
      }
      issueNavigation.clearIssueNavigationState();
    },
    [issueNavigation],
  );

  const handleAnchorProject = useCallback((projectId: number) => {
    setAnchoredProjectState({ projectId, isLocked: true });
  }, []);

  const handleStartDraft = useCallback(
    (projectId: number) => {
      setDraftSession({ projectId });
      setActiveView("sessions");
      followSessionProject(projectId);
      setNoticeError(null);
    },
    [followSessionProject],
  );

  const handleSelectSession = useCallback(
    (session: AgentSessionListItem) => {
      setDraftSession(null);
      setSelectedSessionId(session.sessionId);
      setActiveView("sessions");
      followSessionProject(session.projectId);
      setNoticeError(null);
    },
    [followSessionProject],
  );

  const handleDraftSessionCreated = useCallback(
    async (sessionId: number, projectId: number) => {
      setDraftSession(null);
      setStatusTab("running");
      setActiveView("sessions");
      followSessionProject(projectId);
      setProjectScope((current) =>
        current !== "all" && current !== projectId ? "all" : current,
      );
      setSelectedSessionId(sessionId);
      try {
        await refreshSessions();
      } catch (error: unknown) {
        setNoticeError(getCommandErrorMessage(error, t));
      }
    },
    [followSessionProject, refreshSessions, t],
  );

  const handleDraftSubmitError = useCallback((message: string) => {
    setNoticeError(message);
    toast.error(message);
  }, []);

  const handleSelectPrimaryView = useCallback(
    (view: SingleWindowPrimaryView) => {
      if (view === "issues" && activeView === "issues") {
        issueNavigation.triggerIssuesReturnSignal();
        return;
      }
      setActiveView(view);
      if (view === "workspace") {
        setAnchoredProjectState((current) =>
          current.projectId === null
            ? current
            : { projectId: current.projectId, isLocked: true },
        );
      } else if (view === "prs") {
        issueNavigation.clearPrOpenDetail();
      } else if (view === "settings") {
        setActiveSettingsSection("general");
      }
    },
    [activeView, issueNavigation],
  );

  const openSettingsSection = useCallback((section: UnifiedSettingsSection) => {
    setActiveSettingsSection(section);
    setActiveView("settings");
  }, []);

  const handleProjectTerminalsStateChange = useCallback(
    (
      projectId: number,
      nextState: SetStateAction<ProjectTerminalsActivityState>,
    ) => {
      setProjectTerminalsStateByProjectId((currentByProjectId) => {
        const current =
          currentByProjectId[projectId] ??
          getDefaultProjectTerminalsActivityState();
        return {
          ...currentByProjectId,
          [projectId]:
            typeof nextState === "function" ? nextState(current) : nextState,
        };
      });
    },
    [],
  );

  const anchoredProject = useMemo(
    () => projects.find((project) => project.id === anchoredProjectId) ?? null,
    [projects, anchoredProjectId],
  );

  const selectedSession = useMemo(
    () =>
      allSessions.find((session) => session.sessionId === selectedSessionId) ??
      null,
    [allSessions, selectedSessionId],
  );

  const draftProject = useMemo(
    () =>
      draftSession
        ? (projects.find((project) => project.id === draftSession.projectId) ??
          null)
        : null,
    [draftSession, projects],
  );

  return {
    projects,
    allSessions,
    setAllSessions,
    projectScope,
    anchoredProject,
    activeView,
    statusTab,
    setStatusTab,
    selectedSessionId,
    setSelectedSessionId,
    selectedSession,
    draftProject,
    activeSettingsSection,
    setActiveSettingsSection,
    workspaceTab,
    setWorkspaceTab,
    ...issueNavigation,
    projectTerminalsStateByProjectId,
    createProjectDraft,
    setCreateProjectDraft,
    noticeError,
    dismissNoticeError: () => setNoticeError(null),
    refreshProjects,
    refreshSessions,
    openSessionById,
    handleSelectProjectScope,
    handleAnchorProject,
    handleStartDraft,
    handleSelectSession,
    handleDraftSessionCreated,
    handleDraftSubmitError,
    handleSelectPrimaryView,
    openSettingsSection,
    handleProjectUpdated,
    handleProjectRemoved,
    handleRequestAddProject,
    handleCreateProjectConfirmed,
    handleProjectTerminalsStateChange,
  };
}
