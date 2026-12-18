import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  isSessionInProjectScope,
  type SingleWindowSessionStatusTab,
} from "../../features/agents/single-window/single-window-session-grouping";
import type { UnifiedSettingsSection } from "../../features/settings/unified-settings-types";
import type { StudioSection } from "../../features/studio/studio-types";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { clearProjectCaches } from "./clear-project-caches";
import type {
  SingleWindowDraftSession,
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
  SingleWindowQuickJumpTarget,
} from "./single-window-types";
import {
  clearRequestedSessionAttention,
  useExecutionAttention,
} from "./use-execution-attention";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";
import { useSingleWindowProjectMru } from "./use-single-window-project-mru";
import { useSingleWindowProjectSync } from "./use-single-window-project-sync";
import { useSingleWindowSessionLifecycle } from "./use-single-window-session-lifecycle";

export interface UseSingleWindowWorkbenchOptions {
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  hiddenSessionIds?: ReadonlySet<number>;
}

export function useSingleWindowWorkbench(
  options?: UseSingleWindowWorkbenchOptions,
) {
  const { t } = useI18n();
  const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([]);
  const [projectScope, setProjectScope] =
    useState<SingleWindowProjectScope>("all");
  const [workspaceProjectId, setWorkspaceProjectId] = useState<number | null>(
    null,
  );
  const [activeView, setActiveView] =
    useState<SingleWindowPrimaryView>("issues");
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(
    null,
  );
  const [draftSession, setDraftSession] =
    useState<SingleWindowDraftSession | null>(null);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<UnifiedSettingsSection>("general");
  const [activeStudioSection, setActiveStudioSection] =
    useState<StudioSection>("agents");
  const [
    projectTerminalsStateByProjectId,
    setProjectTerminalsStateByProjectId,
  ] = useState<Record<number, ProjectTerminalsActivityState>>({});
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const effectiveWorkspaceProjectId =
    projectScope !== "all" ? projectScope : workspaceProjectId;
  const {
    mruProjectIds,
    openedTerminalProjectIds,
    touchProjectMru,
    markTerminalProjectOpened,
    syncTerminalProjectActiveState,
    removeProjectFromMruAndTerminals,
  } = useSingleWindowProjectMru();

  const allSessionsRef = useRef(allSessions);
  const projectScopeRef = useRef(projectScope);
  const projectTerminalsStateByProjectIdRef = useRef(
    projectTerminalsStateByProjectId,
  );
  const tRef = useRef(t);

  useEffect(() => {
    allSessionsRef.current = allSessions;
    projectScopeRef.current = projectScope;
    projectTerminalsStateByProjectIdRef.current =
      projectTerminalsStateByProjectId;
    tRef.current = t;
  }, [allSessions, projectScope, projectTerminalsStateByProjectId, t]);

  const refreshSessions = useCallback(async () => {
    const response = await listAgentSessions(null);
    setAllSessions(response.sessions);
    allSessionsRef.current = response.sessions;
    return response.sessions;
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
    setWorkspaceProjectId,
    onProjectCreated: touchProjectMru,
    onProjectRemovedCleanup: (projectId) => {
      removeProjectFromMruAndTerminals(projectId);
      clearProjectCaches(projectId);
    },
    setSelectedSessionId,
    setDraftSession,
  });

  const hiddenProjectIds = useMemo(
    () =>
      new Set(
        projects.filter((project) => project.hiddenInAll).map((p) => p.id),
      ),
    [projects],
  );

  const handleClearRequestedAttention = useCallback(
    (session: AgentSessionListItem) =>
      clearRequestedSessionAttention(session, setAllSessions),
    [],
  );

  const {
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
  } = useExecutionAttention({
    sessions: allSessions,
    activeView,
    selectedSessionId,
    isDraftActive: draftSession !== null,
    projectScope,
    hiddenProjectIds,
    externalWaitingConfirmSessionIds: options?.externalWaitingConfirmSessionIds,
    hiddenSessionIds: options?.hiddenSessionIds,
    onClearRequestedAttention: handleClearRequestedAttention,
  });

  const noopSetLegacyStatusTab = useCallback<
    (value: SetStateAction<SingleWindowSessionStatusTab>) => void
  >(() => {}, []);

  const { openSessionById } = useSingleWindowSessionLifecycle({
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
    setStatusTab: noopSetLegacyStatusTab,
    setSelectedSessionId,
    setNoticeError,
    onTouchProjectMru: touchProjectMru,
    onSessionOpened: applyOpenedSessionFocus,
  });

  const issueNavigation = useSingleWindowIssueNavigation({
    projectScopeRef,
    workspaceProjectId,
    setProjectScope,
    onTouchProjectMru: touchProjectMru,
    setActiveView,
  });
  const {
    handleLinkedIssueReturnedToBacklog: navigateToIssuesAfterBacklogReturn,
  } = issueNavigation;

  const handleLinkedIssueReturnedToBacklog = useCallback(
    (
      returnedProjectId: number,
      _returnedIssueId: number,
      errorMessage?: string | null,
    ) => {
      navigateToIssuesAfterBacklogReturn(returnedProjectId);
      if (errorMessage) {
        setNoticeError(errorMessage);
      }
    },
    [navigateToIssuesAfterBacklogReturn],
  );

  const reconcileSessionScope = useCallback(
    (targetProjectId: number) => {
      setSelectedSessionId((currentSessionId) => {
        if (currentSessionId === null) {
          return null;
        }
        const currentSession = allSessionsRef.current.find(
          (session) => session.sessionId === currentSessionId,
        );
        if (
          currentSession &&
          !isSessionInProjectScope(currentSession, targetProjectId)
        ) {
          return null;
        }
        return currentSessionId;
      });
      setDraftSession((currentDraft) =>
        currentDraft !== null && currentDraft.projectId !== targetProjectId
          ? null
          : currentDraft,
      );
      reconcileScopeFilter(allSessionsRef.current, targetProjectId);
    },
    [reconcileScopeFilter],
  );

  const handleSelectProjectScope = useCallback(
    (scope: SingleWindowProjectScope) => {
      projectScopeRef.current = scope;
      setProjectScope(scope);
      if (scope !== "all") {
        setWorkspaceProjectId(scope);
        touchProjectMru(scope);
        reconcileSessionScope(scope);
      }
      issueNavigation.clearIssueNavigationState();
    },
    [issueNavigation, reconcileSessionScope, touchProjectMru],
  );

  const handleSelectWorkspaceProject = useCallback(
    (projectId: number) => {
      setWorkspaceProjectId(projectId);
      touchProjectMru(projectId);
    },
    [touchProjectMru],
  );

  const handleBackToWorkspaceProjectList = useCallback(() => {
    setWorkspaceProjectId(null);
  }, []);

  const handleStartDraft = useCallback(
    (projectId: number) => {
      setDraftSession({ projectId });
      setActiveView("sessions");
      touchProjectMru(projectId);
      setNoticeError(null);
    },
    [touchProjectMru],
  );

  const handleSelectSession = useCallback(
    (session: AgentSessionListItem) => {
      setDraftSession(null);
      setSelectedSessionId(session.sessionId);
      setActiveView("sessions");
      markSessionAttentionRead(session.sessionId);
      touchProjectMru(session.projectId);
      setNoticeError(null);
    },
    [markSessionAttentionRead, touchProjectMru],
  );

  const handleDraftSessionCreated = useCallback(
    async (sessionId: number, projectId: number) => {
      setDraftSession(null);
      resetToActiveAll();
      setActiveView("sessions");
      touchProjectMru(projectId);
      setProjectScope((current) => {
        const next =
          current !== "all" && current !== projectId ? "all" : current;
        projectScopeRef.current = next;
        return next;
      });
      setSelectedSessionId(sessionId);
      try {
        await refreshSessions();
      } catch (error: unknown) {
        setNoticeError(getCommandErrorMessage(error, t));
      }
    },
    [refreshSessions, resetToActiveAll, t, touchProjectMru],
  );

  const handleDraftSubmitError = useCallback((message: string) => {
    setNoticeError(message);
  }, []);

  const handleSelectPrimaryView = useCallback(
    (view: SingleWindowPrimaryView) => {
      if (view === "issues" && activeView === "issues") {
        issueNavigation.triggerIssuesReturnSignal();
        return;
      }
      setActiveView(view);
      if (view === "sessions" && projectScopeRef.current !== "all") {
        const currentProjectId = projectScopeRef.current;
        const currentSelected =
          selectedSessionId === null
            ? null
            : (allSessionsRef.current.find(
                (session) => session.sessionId === selectedSessionId,
              ) ?? null);
        if (
          currentSelected &&
          !isSessionInProjectScope(currentSelected, currentProjectId)
        ) {
          reconcileSessionScope(currentProjectId);
        }
      } else if (view === "terminals" && projectScopeRef.current !== "all") {
        const currentProjectId = projectScopeRef.current;
        const terminalsState =
          projectTerminalsStateByProjectIdRef.current[currentProjectId];
        if (
          !terminalsState?.hasHydrated ||
          terminalsState.terminalCards.some((card) => card.sessionId !== 0)
        ) {
          markTerminalProjectOpened(currentProjectId);
        }
      } else if (view === "settings") {
        setActiveSettingsSection("general");
      }
    },
    [
      activeView,
      issueNavigation,
      markTerminalProjectOpened,
      reconcileSessionScope,
      selectedSessionId,
    ],
  );

  const jumpToProjectView = useCallback(
    (projectId: number, target: SingleWindowQuickJumpTarget) => {
      if (
        projectScopeRef.current !== "all" &&
        projectScopeRef.current !== projectId
      ) {
        projectScopeRef.current = projectId;
        setProjectScope(projectId);
        reconcileSessionScope(projectId);
        issueNavigation.clearIssueNavigationState();
      }
      setWorkspaceProjectId(projectId);
      touchProjectMru(projectId);
      if (target === "terminals") {
        markTerminalProjectOpened(projectId);
      }
      setActiveView(target);
    },
    [
      issueNavigation,
      markTerminalProjectOpened,
      reconcileSessionScope,
      touchProjectMru,
    ],
  );

  const openSettingsSection = useCallback((section: UnifiedSettingsSection) => {
    setActiveSettingsSection(section);
    setActiveView("settings");
  }, []);

  const openStudioSection = useCallback((section: StudioSection) => {
    setActiveStudioSection(section);
    setActiveView("studio");
  }, []);

  const handleProjectTerminalsStateChange = useCallback(
    (
      projectId: number,
      nextState: SetStateAction<ProjectTerminalsActivityState>,
    ) => {
      const current =
        projectTerminalsStateByProjectIdRef.current[projectId] ??
        getDefaultProjectTerminalsActivityState();
      const resolvedNextState =
        typeof nextState === "function" ? nextState(current) : nextState;
      const nextByProjectId = {
        ...projectTerminalsStateByProjectIdRef.current,
        [projectId]: resolvedNextState,
      };
      projectTerminalsStateByProjectIdRef.current = nextByProjectId;
      setProjectTerminalsStateByProjectId(nextByProjectId);
    },
    [],
  );

  const effectiveWorkspaceProject = useMemo(
    () =>
      projects.find((project) => project.id === effectiveWorkspaceProjectId) ??
      null,
    [effectiveWorkspaceProjectId, projects],
  );

  const selectedSession = useMemo(() => {
    const matched =
      allSessions.find((session) => session.sessionId === selectedSessionId) ??
      null;
    if (matched !== null && !isSessionInProjectScope(matched, projectScope)) {
      return null;
    }
    return matched;
  }, [allSessions, projectScope, selectedSessionId]);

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
    workspaceProjectId,
    effectiveWorkspaceProject,
    mruProjectIds,
    openedTerminalProjectIds,
    touchProjectMru,
    markTerminalProjectOpened,
    syncTerminalProjectActiveState,
    activeView,
    execPanelFocus,
    setExecPanelFocus,
    execActiveFilter,
    setExecActiveFilter,
    unreadAttentionSessionIds,
    attentionContext,
    attentionBadgeCount,
    selectedSessionId: selectedSession?.sessionId ?? null,
    setSelectedSessionId,
    selectedSession,
    draftProject,
    activeSettingsSection,
    setActiveSettingsSection,
    activeStudioSection,
    setActiveStudioSection,
    ...issueNavigation,
    handleLinkedIssueReturnedToBacklog,
    projectTerminalsStateByProjectId,
    createProjectDraft,
    setCreateProjectDraft,
    noticeError,
    dismissNoticeError: () => setNoticeError(null),
    refreshProjects,
    refreshSessions,
    openSessionById,
    handleSelectProjectScope,
    handleSelectWorkspaceProject,
    handleBackToWorkspaceProjectList,
    handleStartDraft,
    handleSelectSession,
    handleDraftSessionCreated,
    handleDraftSubmitError,
    handleSelectPrimaryView,
    jumpToProjectView,
    openSettingsSection,
    openStudioSection,
    handleProjectUpdated,
    handleProjectRemoved,
    handleRequestAddProject,
    handleCreateProjectConfirmed,
    handleProjectTerminalsStateChange,
  };
}
