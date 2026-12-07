import { open } from "@tauri-apps/plugin-dialog";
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
import type { CreateProjectDialogDraft } from "../../features/project/create-project-dialog";
import {
  createProject,
  initializeLocalData,
  listProjects,
  validateProjectRepoPath,
  type CreateProjectInput,
} from "../../features/project/project-commands";
import { initialWorktreeSetupCommand } from "../../features/project/worktree-setup-command";
import type { UnifiedSettingsSection } from "../../features/settings/unified-settings-types";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { ProjectSummary } from "../app";
import {
  mergeSingleWindowProject,
  toSingleWindowProjectSummary,
  type SingleWindowDraftSession,
  type SingleWindowPrimaryView,
  type SingleWindowProjectScope,
  type SingleWindowWorkspaceTab,
} from "./single-window-types";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";

const SESSION_LIST_REFRESH_DEBOUNCE_MS = 120;

export function useSingleWindowWorkbench() {
  const { t } = useI18n();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>([]);
  const [projectScope, setProjectScope] =
    useState<SingleWindowProjectScope>("all");
  const [anchoredProjectId, setAnchoredProjectId] = useState<number | null>(
    null,
  );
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
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [createProjectDraft, setCreateProjectDraft] =
    useState<CreateProjectDialogDraft | null>(null);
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
        setProjects(
          projectsResult.value.projects.map(toSingleWindowProjectSummary),
        );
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
  }, []);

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
      setAnchoredProjectId(target.projectId);
    },
    [refreshSessions, t],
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
    setAnchoredProjectId,
    setActiveView,
  });

  const handleSelectProjectScope = useCallback(
    (scope: SingleWindowProjectScope) => {
      setProjectScope(scope);
      if (scope !== "all") {
        setAnchoredProjectId(scope);
      }
      issueNavigation.clearIssueNavigationState();
    },
    [issueNavigation],
  );

  const handleAnchorProject = useCallback((projectId: number) => {
    setAnchoredProjectId(projectId);
  }, []);

  const handleStartDraft = useCallback((projectId: number) => {
    setDraftSession({ projectId });
    setActiveView("sessions");
    setAnchoredProjectId(projectId);
    setNoticeError(null);
  }, []);

  const handleSelectSession = useCallback((session: AgentSessionListItem) => {
    setDraftSession(null);
    setSelectedSessionId(session.sessionId);
    setActiveView("sessions");
    setAnchoredProjectId(session.projectId);
    setNoticeError(null);
  }, []);

  const handleDraftSessionCreated = useCallback(
    async (sessionId: number, projectId: number) => {
      setDraftSession(null);
      setStatusTab("running");
      setActiveView("sessions");
      setAnchoredProjectId(projectId);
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
    [refreshSessions, t],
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
      if (view === "prs") {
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

  const handleProjectUpdated = useCallback((project: ProjectSummary) => {
    setProjects((current) => mergeSingleWindowProject(current, project));
  }, []);

  const handleRequestAddProject = useCallback(async () => {
    if (isCreatingProject) {
      return;
    }

    setNoticeError(null);
    setIsCreatingProject(true);
    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: t("projectHome.selectGitRepository"),
      });

      if (typeof selectedPath !== "string") {
        return;
      }

      const validated = await validateProjectRepoPath({
        repoPath: selectedPath,
      });
      setCreateProjectDraft({
        name: validated.suggestedName,
        repoPath: validated.repoPath,
        suggestedName: validated.suggestedName,
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: initialWorktreeSetupCommand(
          "",
          validated.repoPath,
        ),
        host:
          validated.host === "github" || validated.host === "gitlab"
            ? validated.host
            : "none",
        completionAction: validated.completionAction,
        confirmCompletionAction: validated.confirmCompletionAction,
        existingProject: validated.existingProject ?? null,
        repoDefaultBranch: validated.repoDefaultBranch ?? null,
      });
    } catch (error: unknown) {
      setNoticeError(getCommandErrorMessage(error, t));
    } finally {
      setIsCreatingProject(false);
    }
  }, [isCreatingProject, t]);

  const handleCreateProjectConfirmed = useCallback(
    async (input: CreateProjectInput) => {
      const created = await createProject(input);
      const summary = toSingleWindowProjectSummary(created);
      setProjects((current) => mergeSingleWindowProject(current, summary));
      setAnchoredProjectId(summary.id);
      setCreateProjectDraft(null);
    },
    [],
  );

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
    handleRequestAddProject,
    handleCreateProjectConfirmed,
    handleProjectTerminalsStateChange,
  };
}
