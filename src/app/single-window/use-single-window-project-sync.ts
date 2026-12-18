import { open } from "@tauri-apps/plugin-dialog";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { CreateProjectDialogDraft } from "../../features/project/create-project-dialog";
import {
  createProject,
  listProjects,
  validateProjectRepoPath,
  type CreateProjectInput,
  type ProjectListItem,
} from "../../features/project/project-commands";
import { initialWorktreeSetupCommand } from "../../features/project/worktree-setup-command";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { ProjectSummary } from "../app";
import {
  mergeSingleWindowProject,
  toSingleWindowProjectSummary,
  type SingleWindowDraftSession,
  type SingleWindowProjectScope,
} from "./single-window-types";

const PROJECT_LIST_REFRESH_DEBOUNCE_MS = 60;

export interface UseSingleWindowProjectSyncOptions {
  setNoticeError: Dispatch<SetStateAction<string | null>>;
  allSessionsRef: RefObject<AgentSessionListItem[]>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  setProjectScope: Dispatch<SetStateAction<SingleWindowProjectScope>>;
  setWorkspaceProjectId: Dispatch<SetStateAction<number | null>>;
  onProjectCreated: (projectId: number) => void;
  onProjectRemovedCleanup: (projectId: number) => void;
  setSelectedSessionId: Dispatch<SetStateAction<number | null>>;
  setDraftSession: Dispatch<SetStateAction<SingleWindowDraftSession | null>>;
}

/** 管理单窗口项目列表状态、事件防抖同步、新增/保序更新与移除后的关联状态清理。 */
export function useSingleWindowProjectSync({
  setNoticeError,
  allSessionsRef,
  refreshSessions,
  setProjectScope,
  setWorkspaceProjectId,
  onProjectCreated,
  onProjectRemovedCleanup,
  setSelectedSessionId,
  setDraftSession,
}: UseSingleWindowProjectSyncOptions) {
  const { t } = useI18n();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [createProjectDraft, setCreateProjectDraft] =
    useState<CreateProjectDialogDraft | null>(null);
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const projectsRef = useRef<ProjectSummary[]>([]);
  const onProjectRemovedCleanupRef = useRef(onProjectRemovedCleanup);

  useEffect(() => {
    onProjectRemovedCleanupRef.current = onProjectRemovedCleanup;
  }, [onProjectRemovedCleanup]);

  const applyReconciledProjects = useCallback(
    (nextProjects: ProjectSummary[]) => {
      const nextIds = new Set(nextProjects.map((project) => project.id));
      const disappearedIds = projectsRef.current
        .map((project) => project.id)
        .filter((id) => !nextIds.has(id));
      projectsRef.current = nextProjects;
      setProjects(nextProjects);
      for (const disappearedId of disappearedIds) {
        onProjectRemovedCleanupRef.current(disappearedId);
      }
    },
    [],
  );

  const applyProjectList = useCallback(
    (items: readonly ProjectListItem[]) => {
      requestIdRef.current += 1;
      applyReconciledProjects(items.map(toSingleWindowProjectSummary));
    },
    [applyReconciledProjects],
  );

  const refreshProjects = useCallback(async (): Promise<ProjectSummary[]> => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const response = await listProjects();
    const mapped = response.projects.map(toSingleWindowProjectSummary);
    if (isMountedRef.current && requestId === requestIdRef.current) {
      applyReconciledProjects(mapped);
    }
    return mapped;
  }, [applyReconciledProjects]);

  useEffect(() => {
    isMountedRef.current = true;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const unsubscribe = subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        if (timerId !== null) {
          clearTimeout(timerId);
        }
        timerId = setTimeout(() => {
          timerId = null;
          void refreshProjects().catch(() => {
            // 后台项目列表变更事件静默刷新，失败时不打断当前交互。
          });
        }, PROJECT_LIST_REFRESH_DEBOUNCE_MS);
      },
    );

    return () => {
      isMountedRef.current = false;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      unsubscribe();
    };
  }, [refreshProjects]);

  const handleProjectUpdated = useCallback((project: ProjectSummary) => {
    requestIdRef.current += 1;
    const next = mergeSingleWindowProject(projectsRef.current, project);
    projectsRef.current = next;
    setProjects(next);
  }, []);

  const handleProjectRemoved = useCallback(
    (projectId: number) => {
      // 使在途的旧刷新请求失效，避免移除后被过期的 listProjects 响应写回。
      requestIdRef.current += 1;
      const next = projectsRef.current.filter(
        (project) => project.id !== projectId,
      );
      projectsRef.current = next;
      setProjects(next);
      setProjectScope((current) => (current === projectId ? "all" : current));
      setWorkspaceProjectId((current) =>
        current === projectId ? null : current,
      );
      onProjectRemovedCleanupRef.current(projectId);
      setSelectedSessionId((currentSessionId) => {
        if (currentSessionId === null) {
          return null;
        }
        const currentSession = allSessionsRef.current.find(
          (session) => session.sessionId === currentSessionId,
        );
        return currentSession?.projectId === projectId
          ? null
          : currentSessionId;
      });
      setDraftSession((current) =>
        current?.projectId === projectId ? null : current,
      );
      void refreshSessions().catch(() => {
        // 移除项目后的会话列表同步失败时保留已清理的本地选择态。
      });
    },
    [
      allSessionsRef,
      refreshSessions,
      setDraftSession,
      setProjectScope,
      setSelectedSessionId,
      setWorkspaceProjectId,
    ],
  );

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
  }, [isCreatingProject, setNoticeError, t]);

  const handleCreateProjectConfirmed = useCallback(
    async (input: CreateProjectInput) => {
      const created = await createProject(input);
      requestIdRef.current += 1;
      const summary = toSingleWindowProjectSummary(created);
      const next = mergeSingleWindowProject(projectsRef.current, summary);
      projectsRef.current = next;
      setProjects(next);
      setWorkspaceProjectId((current) =>
        current === null ? summary.id : current,
      );
      onProjectCreated(summary.id);
      setCreateProjectDraft(null);
    },
    [onProjectCreated, setWorkspaceProjectId],
  );

  return {
    projects,
    createProjectDraft,
    setCreateProjectDraft,
    applyProjectList,
    refreshProjects,
    handleProjectUpdated,
    handleProjectRemoved,
    handleRequestAddProject,
    handleCreateProjectConfirmed,
  };
}
