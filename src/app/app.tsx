import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { AppShell } from "./app-shell";
import { resolveAppSurface } from "./app-surface";
import { Toaster } from "../components/ui/sonner";
import { PAGE_CENTER_TOASTER_ID } from "../shared/toast";
import { AlertDialog } from "../components/ui/alert-dialog";
import { LoadingDialog } from "../components/ui/loading-dialog";
import "./app.css";
import {
  CreateProjectDialog,
  type CreateProjectDialogDraft,
} from "../features/project/create-project-dialog";
import { ProjectHome } from "../features/project/project-home";
import { initialWorktreeSetupCommand } from "../features/project/worktree-setup-command";
import { I18nProvider, useI18n } from "../shared/i18n/i18n";
import i18next, { getDefaultLocale } from "../shared/i18n/i18n-instance";
import { WindowModeProvider } from "../shared/window-mode/window-mode-context";
import { useWindowMode } from "../shared/window-mode/use-window-mode";
import { SingleWindowWorkbenchApp } from "./single-window/single-window-workbench-app";
import {
  createProject,
  initializeLocalData,
  listProjects,
  openProject,
  openProjectWindow,
  validateProjectRepoPath,
  type CreateProjectInput,
  type ProjectWorktreeLocation,
  type ProjectRecord,
  type ProjectListItem,
} from "../features/project/project-commands";
import type { CodeWorkspaceRoot } from "../shared/workspace/workspace-commands";
import { SessionMonitorSurface } from "../features/agents/session-notifications/session-monitor-surface";
import {
  OPEN_AGENT_SESSION_EVENT,
  type OpenAgentSessionEventPayload,
} from "../features/agents/session-notifications/session-monitor-commands";
import { getCommandErrorMessage } from "../shared/commands/command-error";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../shared/commands/project-management-commands";
import { mergeProjectPreservingOrder } from "../shared/project/project-order";
import { subscribeTauriEvent } from "../shared/tauri-event/use-tauri-event";
import { installBlockEscapeDefaultAction } from "./block-escape-default-action";

export interface ProjectSummary {
  id: number;
  name: string;
  path: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  recentOpenedAt: string;
  status: "available" | "missing";
  hasOpenWindow: boolean;
  hiddenInAll?: boolean;
  pinnedAt?: number | null;
  lastIssueActivityAt?: number | null;
  createdAt?: number;
  codeWorkspaces?: CodeWorkspaceRoot[];
}

interface CreateProjectDraft extends CreateProjectDialogDraft {
  openInNewWindow: boolean;
}

export function App() {
  const appSurface = resolveAppSurface(window.location.search);

  useEffect(() => installBlockEscapeDefaultAction(), []);

  if (appSurface.type === "session-monitor") {
    return (
      <SessionMonitorSurface ownerWindowLabel={appSurface.ownerWindowLabel} />
    );
  }

  return (
    <I18nProvider initialLocale={getDefaultLocale()}>
      <WindowModeProvider>
        <WindowModeRouter />
      </WindowModeProvider>
    </I18nProvider>
  );
}

function WindowModeRouter() {
  const { runningWindowMode } = useWindowMode();

  if (runningWindowMode === "single") {
    return <SingleWindowWorkbenchApp />;
  }

  return <ProjectApp />;
}

function ProjectApp() {
  const [selectedProject, setSelectedProject] = useState<ProjectSummary | null>(
    null,
  );
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [createProjectDraft, setCreateProjectDraft] =
    useState<CreateProjectDraft | null>(null);
  const [appError, setAppError] = useState<string | null>(null);
  const [isUrlProjectLoading, setIsUrlProjectLoading] = useState(() =>
    new URLSearchParams(window.location.search).has("projectId"),
  );
  // 点击项目到工作台出现之间可能等待数秒（后台首次解析交互式 PATH 等），
  // 用可关闭的 loading 弹窗给出反馈，避免用户以为没点上而重复点击。
  const [isOpeningProject, setIsOpeningProject] = useState(false);
  const [isOpeningProjectNoticeDismissed, setIsOpeningProjectNoticeDismissed] =
    useState(false);
  const [openAgentSessionRequest, setOpenAgentSessionRequest] = useState<{
    projectId: number;
    requestId: number;
    sessionId: number;
  } | null>(null);

  const { t } = useI18n();
  // ProjectApp 渲染 I18nProvider，自身位于 provider 之外；用 getFixedT 绑定 app 的
  // 当前 locale（首启 zh / 持久化值），保证启动状态文案与目录选择标题与界面语言一致。
  // getFixedT 每次调用都会返回新的函数引用，必须用 useMemo 固定，否则下方初始化 effect
  // 的依赖每次渲染都变，会与 setProjects 触发的重渲染形成闭环：旧 closure 在 openProject
  // (真实 Tauri IPC，毫秒级) resolve 前被清理，setSelectedProject 被跳过，新窗口永远停在
  // ProjectHome（项目列表）而打不开项目工作台。
  const translate = useMemo(() => i18next.getFixedT(getDefaultLocale()), []);

  useEffect(() => {
    let isMounted = true;

    async function initializeApp() {
      try {
        await initializeLocalData();
      } catch (error: unknown) {
        if (isMounted) {
          setAppError(getCommandErrorMessage(error, translate));
          setIsUrlProjectLoading(false);
        }

        return;
      }

      // 项目列表与 openProject 并行：新窗口 ?projectId= 路径不应被 listProjects 串行拖住，
      // 以便尽快结束「正在打开项目…」并进入默认 Issues 工作台。
      const listProjectsTask = listProjects()
        .then((response) => {
          if (isMounted) {
            setProjects(response.projects.map(toProjectSummary));
          }
        })
        .catch((error: unknown) => {
          if (isMounted) {
            setAppError(getCommandErrorMessage(error, translate));
          }
        });

      try {
        const project = await openInitialProjectFromUrl();
        if (isMounted && project) {
          const projectSummary = toProjectSummary(project);
          setProjects((currentProjects) =>
            mergeProject(currentProjects, projectSummary),
          );
          setSelectedProject(projectSummary);
        }
      } catch (error: unknown) {
        if (isMounted) {
          setAppError(getCommandErrorMessage(error, translate));
        }
      } finally {
        if (isMounted) {
          setIsUrlProjectLoading(false);
        }
      }

      await listProjectsTask;
    }

    void initializeApp();

    return () => {
      isMounted = false;
    };
  }, [translate]);

  useEffect(() => {
    let isDisposed = false;
    let requestId = 0;

    async function openProjectForAgentSession(
      payload: OpenAgentSessionEventPayload,
      nextRequestId: number,
    ) {
      setAppError(null);

      try {
        if (selectedProject?.id !== payload.projectId) {
          const openedProject = await openProject({
            projectId: payload.projectId,
          });
          const projectSummary = toProjectSummary(openedProject);

          if (isDisposed) {
            return;
          }

          setProjects((currentProjects) =>
            mergeProject(currentProjects, projectSummary),
          );
          setSelectedProject(projectSummary);
        }

        if (!isDisposed) {
          setOpenAgentSessionRequest({
            projectId: payload.projectId,
            requestId: nextRequestId,
            sessionId: payload.sessionId,
          });
        }
      } catch (error: unknown) {
        if (!isDisposed) {
          setAppError(getCommandErrorMessage(error, translate));
        }
      }
    }

    const unsubscribe = subscribeTauriEvent<OpenAgentSessionEventPayload>(
      OPEN_AGENT_SESSION_EVENT,
      (payload) => {
        requestId += 1;
        void openProjectForAgentSession(payload, requestId);
      },
    );

    return () => {
      isDisposed = true;
      unsubscribe();
    };
  }, [selectedProject?.id, translate]);

  useEffect(() => {
    let isDisposed = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let requestId = 0;

    async function refreshSilently(currentRequestId: number) {
      try {
        const response = await listProjects();
        if (!isDisposed && currentRequestId === requestId) {
          setProjects(response.projects.map(toProjectSummary));
        }
      } catch {
        // 后台项目列表事件同步静默刷新，失败时不打断当前交互。
      }
    }

    const unsubscribe = subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        if (timerId !== null) {
          clearTimeout(timerId);
        }
        requestId += 1;
        const nextRequestId = requestId;
        timerId = setTimeout(() => {
          timerId = null;
          void refreshSilently(nextRequestId);
        }, 60);
      },
    );

    return () => {
      isDisposed = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      unsubscribe();
    };
  }, []);

  const startCreateProject = useCallback(
    async (openInNewWindow: boolean) => {
      if (isCreatingProject) {
        return;
      }

      setAppError(null);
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

        const validatedProject = await validateProjectRepoPath({
          repoPath: selectedPath,
        });
        setCreateProjectDraft({
          name: validatedProject.suggestedName,
          openInNewWindow,
          repoPath: validatedProject.repoPath,
          suggestedName: validatedProject.suggestedName,
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: initialWorktreeSetupCommand(
            "",
            validatedProject.repoPath,
          ),
          host:
            validatedProject.host === "github" ||
            validatedProject.host === "gitlab"
              ? validatedProject.host
              : "none",
          completionAction: validatedProject.completionAction,
          confirmCompletionAction: validatedProject.confirmCompletionAction,
          existingProject: validatedProject.existingProject ?? null,
          repoDefaultBranch: validatedProject.repoDefaultBranch ?? null,
        });
      } catch (error) {
        setAppError(getCommandErrorMessage(error, t));
      } finally {
        setIsCreatingProject(false);
      }
    },
    [t, isCreatingProject, setCreateProjectDraft],
  );

  function handleCreateProject() {
    void startCreateProject(false);
  }

  function handleCreateProjectFromSwitcher() {
    void startCreateProject(true);
  }

  async function handleOpenInCurrentWindow(project: ProjectSummary) {
    setAppError(null);
    setIsOpeningProjectNoticeDismissed(false);
    setIsOpeningProject(true);

    try {
      const openedProject = await openProject({ projectId: project.id });
      const projectSummary = toProjectSummary(openedProject);
      setProjects((currentProjects) =>
        mergeProject(currentProjects, projectSummary),
      );
      setSelectedProject(projectSummary);
    } catch (error) {
      setAppError(getCommandErrorMessage(error, t));
    } finally {
      setIsOpeningProject(false);
    }
  }

  async function handleProjectOpen(project: ProjectSummary) {
    setAppError(null);
    setIsOpeningProjectNoticeDismissed(false);
    setIsOpeningProject(true);

    try {
      if (project.hasOpenWindow) {
        await openProjectWindow({ projectId: project.id });
        return;
      }

      const openedProject = await openProject({ projectId: project.id });
      const projectSummary = toProjectSummary(openedProject);
      setProjects((currentProjects) =>
        mergeProject(currentProjects, projectSummary),
      );
      setSelectedProject(projectSummary);
    } catch (error) {
      setAppError(getCommandErrorMessage(error, t));
    } finally {
      setIsOpeningProject(false);
    }
  }

  const refreshProjects = useCallback(async () => {
    const response = await listProjects();
    setProjects(response.projects.map(toProjectSummary));
  }, []);

  const handleProjectUpdated = useCallback((project: ProjectSummary) => {
    setSelectedProject((currentProject) =>
      currentProject?.id === project.id ? project : currentProject,
    );
    setProjects((currentProjects) => mergeProject(currentProjects, project));
  }, []);

  const handleCreateProjectConfirmed = useCallback(
    async (input: CreateProjectInput) => {
      const project = await createProject(input);
      const projectSummary = toProjectSummary(project);
      setProjects((currentProjects) =>
        mergeProject(currentProjects, projectSummary),
      );

      if (createProjectDraft?.openInNewWindow) {
        await openProjectWindow({ projectId: project.id });
      } else {
        setSelectedProject(projectSummary);
      }

      setCreateProjectDraft(null);
    },
    [createProjectDraft],
  );

  // 新窗口以 ?projectId=X 启动时，selectedProject 初始为 null，首帧会渲染 ProjectHome
  // （项目列表），openProject IPC resolve 后才切到 AppShell——用户看到“项目列表一闪而过
  // 再出现目标项目窗口”。这段加载窗口内改渲染轻量加载占位，避免项目列表页被绘出。
  if (isUrlProjectLoading) {
    return (
      <main className="project-opening">
        <header
          className="project-opening__window-header"
          data-tauri-drag-region
        />
        <p className="project-opening__status" role="status">
          {translate("app.openingProject")}
        </p>
      </main>
    );
  }

  const appErrorDialog = appError ? (
    <AlertDialog
      acknowledgeLabel={t("alertDialog.confirm")}
      message={appError}
      open
      type="error"
      onOpenChange={() => setAppError(null)}
    />
  ) : null;

  if (!selectedProject) {
    return (
      <>
        <ProjectHome
          isCreatingProject={isCreatingProject}
          projects={projects}
          onCreateProject={handleCreateProject}
          onProjectOpen={handleProjectOpen}
          onOpenInCurrentWindow={handleOpenInCurrentWindow}
          onProjectsRefresh={refreshProjects}
        />
        {createProjectDraft ? (
          <CreateProjectDialog
            key={createProjectDraft.repoPath}
            initialDraft={createProjectDraft}
            onClose={() => setCreateProjectDraft(null)}
            onCreate={handleCreateProjectConfirmed}
          />
        ) : null}
        <LoadingDialog
          closeLabel={translate("projectHome.dismissOpeningProjectNotice")}
          message={translate("app.openingProject")}
          open={isOpeningProject && !isOpeningProjectNoticeDismissed}
          onOpenChange={() => setIsOpeningProjectNoticeDismissed(true)}
        />
        {appErrorDialog}
      </>
    );
  }

  return (
    <>
      <AppShell
        onOpenInCurrentWindow={handleOpenInCurrentWindow}
        onCreateProject={handleCreateProjectFromSwitcher}
        onProjectUpdated={handleProjectUpdated}
        project={selectedProject}
        projects={projects}
        onProjectsRefresh={refreshProjects}
        openAgentSessionRequest={openAgentSessionRequest}
      />
      <Toaster />
      <Toaster
        id={PAGE_CENTER_TOASTER_ID}
        className="toaster toaster--center"
        position="top-center"
      />
      {createProjectDraft ? (
        <CreateProjectDialog
          key={createProjectDraft.repoPath}
          initialDraft={createProjectDraft}
          onClose={() => setCreateProjectDraft(null)}
          onCreate={handleCreateProjectConfirmed}
        />
      ) : null}
      {appErrorDialog}
    </>
  );
}

function toProjectSummary(
  project: ProjectRecord | ProjectListItem,
): ProjectSummary {
  // ProjectListItem（Omit 了 codeWorkspaces）不带该字段；只有完整 ProjectRecord 才有。
  const codeWorkspaces =
    "codeWorkspaces" in project ? (project.codeWorkspaces ?? []) : [];
  return {
    id: project.id,
    name: project.name,
    path: project.repoPath,
    worktreeLocation: project.worktreeLocation,
    worktreeSetupCommand: project.worktreeSetupCommand,
    recentOpenedAt: `Opened ${formatLocalTimestamp(project.lastOpenedAt)}`,
    status: "pathStatus" in project ? project.pathStatus : "available",
    hasOpenWindow:
      "hasOpenWindow" in project ? Boolean(project.hasOpenWindow) : false,
    hiddenInAll: Boolean(project.hiddenInAll),
    pinnedAt: project.pinnedAt ?? null,
    lastIssueActivityAt: project.lastIssueActivityAt ?? null,
    createdAt: project.createdAt,
    codeWorkspaces,
  };
}

function formatLocalTimestamp(epochMilliseconds: number): string {
  return new Date(epochMilliseconds).toLocaleString();
}

function mergeProject(
  currentProjects: ProjectSummary[],
  nextProject: ProjectSummary,
): ProjectSummary[] {
  return mergeProjectPreservingOrder(currentProjects, nextProject);
}

function openInitialProjectFromUrl(): Promise<ProjectRecord | null> {
  const projectIdParam = new URLSearchParams(window.location.search).get(
    "projectId",
  );

  if (!projectIdParam) {
    return Promise.resolve(null);
  }

  const projectId = Number(projectIdParam);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    return Promise.reject({
      code: "PROJECT_NOT_FOUND",
      message: i18next.getFixedT(getDefaultLocale())("app.projectNotFound"),
    });
  }

  return openProject({ projectId });
}
