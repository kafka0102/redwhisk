import { fireEvent, render, screen, within } from "@testing-library/react";
import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app";
import {
  createIssue,
  listIssues,
  updateIssue,
  type IssueRecord,
} from "../features/issues/issue-commands";
import {
  getUserProfile,
  listAgentProfiles,
  listProjectLabels,
  listSavedAgentSkills,
} from "../features/settings/settings-commands";
import {
  getWindowMode,
  WINDOW_MODE_STORAGE_KEY,
} from "../shared/commands/app-commands";
import { listAgentSessions } from "../features/agents/agent-session-commands";
import { getProjectIssueSourceSettings } from "../features/settings/issue-source-commands";
import {
  createProject,
  initializeLocalData,
  listProjects,
  openProject,
  openProjectWindow,
  validateProjectRepoPath,
  type ProjectListResponse,
  type ProjectRecord,
} from "../features/project/project-commands";
import { resetIssuePageStateCacheForTests } from "../features/issues/issues-activity-cache";
import {
  expectAlertDialog,
  expectNoAlertDialog,
} from "../test/alert-dialog-helpers";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const mockAppWindow = {
  label: "main",
  isMaximized: vi.fn(),
  maximize: vi.fn(),
  unmaximize: vi.fn(),
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => mockAppWindow),
}));

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: {
      payload: { projectId: number; sessionId?: number; reason?: string };
    }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: {
        payload: { projectId: number; sessionId?: number; reason?: string };
      }) => void,
    ) => {
      tauriEventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(tauriEventMocks.unlisten);
    },
  ),
}));

vi.mock("../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  openProject: vi.fn(),
  openProjectWindow: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock(
  "../features/agents/session-notifications/session-monitor-commands",
  () => ({
    closeSessionMonitorWindow: vi.fn(),
    OPEN_AGENT_SESSION_EVENT: "open-agent-session",
    openMonitoredAgentSession: vi.fn(),
    openSessionMonitorWindow: vi.fn().mockResolvedValue({
      windowLabel: "session-monitor-main",
    }),
  }),
);

vi.mock("../features/issues/issue-commands", () => ({
  createIssue: vi.fn(),
  listIssues: vi.fn(),
  updateIssue: vi.fn(),
  // completion-flow-client 在模块加载期绑定 defaultDependencies，mock 须提供同名导出。
  completeIssueFlow: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
}));

vi.mock("../features/settings/settings-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../features/settings/settings-commands")
    >();
  return {
    ...actual,
    getUserProfile: vi.fn(),
    listAgentProfiles: vi.fn(),
    listProjectLabels: vi.fn(),
    listSavedAgentSkills: vi.fn(),
  };
});

vi.mock("../shared/commands/app-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../shared/commands/app-commands")>();
  return {
    ...actual,
    getWindowMode: vi.fn(),
    setWindowMode: vi.fn(),
    restartApp: vi.fn(),
  };
});

vi.mock("../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../features/issues/issue-form/issue-description-editor", () => ({
  IssueDescriptionEditor: ({
    ariaLabel,
    onChange,
    placeholder,
    value,
  }: {
    ariaLabel: string;
    onChange: (value: string) => void;
    placeholder: string;
    value: string;
  }) => (
    <div>
      <textarea
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  ),
}));

vi.mock("../features/agents/agents-activity", () => ({
  AgentsActivity: ({
    activeSessionId,
  }: {
    activeSessionId?: number | null;
  }) => <div>agents activity {activeSessionId}</div>,
}));

vi.mock("../features/agents/agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../features/agents/agent-session-commands")
    >();
  return {
    ...actual,
    listAgentSessions: vi.fn(),
  };
});

const { open } = await import("@tauri-apps/plugin-dialog");
const { getCurrentWindow } = await import("@tauri-apps/api/window");
const { openSessionMonitorWindow } =
  await import("../features/agents/session-notifications/session-monitor-commands");
const openDialogMock = vi.mocked(open);
const getCurrentWindowMock = vi.mocked(getCurrentWindow);
const openSessionMonitorWindowMock = vi.mocked(openSessionMonitorWindow);
const createIssueMock = vi.mocked(createIssue);
const listIssuesMock = vi.mocked(listIssues);
const listAgentProfilesMock = vi.mocked(listAgentProfiles);
const listProjectLabelsMock = vi.mocked(listProjectLabels);
const listSavedAgentSkillsMock = vi.mocked(listSavedAgentSkills);
const getWindowModeMock = vi.mocked(getWindowMode);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);
const getUserProfileMock = vi.mocked(getUserProfile);
const updateIssueMock = vi.mocked(updateIssue);
const createProjectMock = vi.mocked(createProject);
const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const openProjectMock = vi.mocked(openProject);
const openProjectWindowMock = vi.mocked(openProjectWindow);
const validateProjectRepoPathMock = vi.mocked(validateProjectRepoPath);

describe("App project entry", () => {
  let currentProjectList: ProjectListResponse;
  let currentIssues: Array<IssueRecord & { source: "local" }>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    // 用例断言中文文案；统一以 zh 作为测试 locale，默认/未存储行为由专门用例覆盖。
    window.localStorage.setItem("redwhisk.locale", "zh");
    // 既有测试覆盖多窗口旧版 ProjectApp / ProjectHome / AppShell；显式设为 multi 保护全量回归，
    // 默认 single 模式顶层分流由末尾专门用例覆盖。
    window.localStorage.setItem(WINDOW_MODE_STORAGE_KEY, "multi");
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    resetIssuePageStateCacheForTests();
    openDialogMock.mockReset();
    createProjectMock.mockReset();
    initializeLocalDataMock.mockReset();
    listProjectsMock.mockReset();
    openProjectMock.mockReset();
    openProjectWindowMock.mockReset();
    validateProjectRepoPathMock.mockReset();
    createIssueMock.mockReset();
    listIssuesMock.mockReset();
    listAgentProfilesMock.mockReset();
    listProjectLabelsMock.mockReset();
    listSavedAgentSkillsMock.mockReset();
    getWindowModeMock.mockReset();
    listAgentSessionsMock.mockReset();
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    getUserProfileMock.mockReset();
    getProjectIssueSourceSettingsMock.mockReset();
    getProjectIssueSourceSettingsMock.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "local",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: null,
        hostUrl: null,
        repoPath: null,
        login: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 1,
      },
    });
    updateIssueMock.mockReset();
    getCurrentWindowMock.mockClear();
    openSessionMonitorWindowMock.mockReset();
    openSessionMonitorWindowMock.mockResolvedValue({
      windowLabel: "session-monitor",
    });
    mockAppWindow.isMaximized.mockReset();
    mockAppWindow.maximize.mockReset();
    mockAppWindow.unmaximize.mockReset();
    mockAppWindow.isMaximized.mockResolvedValue(false);
    mockAppWindow.maximize.mockResolvedValue(undefined);
    mockAppWindow.unmaximize.mockResolvedValue(undefined);
    initializeLocalDataMock.mockResolvedValue({
      databaseExists: true,
      currentVersion: "0001_core",
      appliedVersions: [],
    });
    currentProjectList = {
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_581_600_000,
          lastOpenedAt: 1_780_624_800_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 2,
          name: "Local Agents Lab",
          repoPath: "/Users/kafka0102/workspace/local-agents",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_578_000_000,
          lastOpenedAt: 1_780_621_200_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "missing",
          hasOpenWindow: false,
        },
      ],
    };
    listProjectsMock.mockImplementation(async () => currentProjectList);
    currentIssues = [];
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    listProjectLabelsMock.mockResolvedValue({ labels: [] });
    listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
    getWindowModeMock.mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "multi",
    });
    getUserProfileMock.mockResolvedValue({ id: 1, name: "", avatarPath: null });
    listIssuesMock.mockImplementation(async ({ projectId }) => {
      expect(projectId).toBe(1);
      return { issues: currentIssues };
    });
    createIssueMock.mockImplementation(
      async ({ projectId, title, description }) => {
        const createdIssue: IssueRecord & { source: "local" } = {
          id: 10,
          number: 10,
          projectId,
          title,
          description,
          attachments: [],
          labels: [],
          status: "backlog" as const,
          linkedSessionId: null,
          linkedSessionStatus: null,
          linkedSessionAttention: null,
          linkedSessionLogPath: null,
          linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          createdAt: 1_780_632_000_000,
          updatedAt: 1_780_632_000_000,
          statusChangedAt: 1_780_632_000_000,
          source: "local",
        };
        currentIssues = [createdIssue, ...currentIssues];
        return createdIssue;
      },
    );
    updateIssueMock.mockImplementation(
      async ({ projectId, issueId, title, description }) => {
        const updatedIssue: IssueRecord & { source: "local" } = {
          id: issueId,
          number: issueId,
          projectId,
          title,
          description,
          attachments: [],
          labels: [],
          status: "backlog" as const,
          linkedSessionId: null,
          linkedSessionStatus: null,
          linkedSessionAttention: null,
          linkedSessionLogPath: null,
          linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          createdAt: 1_780_632_000_000,
          updatedAt: 1_780_635_600_000,
          statusChangedAt: 1_780_635_600_000,
          source: "local",
        };
        currentIssues = currentIssues.map((issue) =>
          issue.id === issueId ? updatedIssue : issue,
        );
        return updatedIssue;
      },
    );
    openProjectMock.mockImplementation(async ({ projectId }) => {
      const project = currentProjectList.projects.find(
        (item) => item.id === projectId,
      );

      if (!project || project.pathStatus === "missing") {
        throw {
          code: "PROJECT_REPO_PATH_UNAVAILABLE",
          message: "Project 路径不存在或不可访问。",
        };
      }

      return {
        id: project.id,
        name: project.name,
        repoPath: project.repoPath,
        worktreeLocation: project.worktreeLocation,
        worktreeSetupCommand: project.worktreeSetupCommand,
        completionAction: "merge_to_base",
        prTarget: "issue_base",
        prDraft: true,
        confirmCompletionAction: false,
        createdAt: project.createdAt,
        lastOpenedAt: 1_780_628_400_000,
        hiddenInAll: false,
        pinnedAt: null,
        lastIssueActivityAt: null,
        codeWorkspaces: [],
      };
    });
    openProjectWindowMock.mockResolvedValue({
      projectId: 3,
      windowLabel: "project-3",
    });
    validateProjectRepoPathMock.mockImplementation(async ({ repoPath }) => ({
      repoPath,
      suggestedName: repoPath.split("/").pop() ?? "repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    }));
  });

  it("initializes local data on app start", async () => {
    render(<App />);

    expect(initializeLocalDataMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(listProjectsMock).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
  });

  it("does not open the global desktop session monitor on app start", async () => {
    window.localStorage.setItem("redwhisk.sessionMonitor.enabled", "true");

    render(<App />);

    await waitFor(() => expect(initializeLocalDataMock).toHaveBeenCalled());
    expect(openSessionMonitorWindowMock).not.toHaveBeenCalled();
  });

  it("opens to Project Home without the 活动栏", async () => {
    render(<App />);

    expect(
      await screen.findByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "新建项目" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Projects" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Local Git repositories available/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();

    const projectList = screen.getByRole("list", { name: "本地项目" });
    const projectRows = within(projectList).getAllByRole("listitem");
    expect(projectRows).toHaveLength(2);
    expect(
      within(projectRows[0]).getByRole("button", {
        name: "打开项目 RedWhisk",
      }),
    ).toBeInTheDocument();
  });

  it("filters projects locally by project name and clears the search", async () => {
    const user = userEvent.setup();

    render(<App />);

    expect(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开项目 Local Agents Lab" }),
    ).toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "搜索项目" }), "red");

    expect(
      screen.getByRole("button", { name: "打开项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "打开项目 Local Agents Lab" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "清空搜索" }));

    expect(
      screen.getByRole("button", { name: "打开项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开项目 Local Agents Lab" }),
    ).toBeInTheDocument();
  });

  it("shortens project paths under the user home directory", async () => {
    render(<App />);

    expect(
      await screen.findByText("~/workspace/kafka/redwhisk"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("/Users/kafka0102/workspace/kafka/redwhisk"),
    ).not.toBeInTheDocument();
  });

  it("marks the Project Home window header as a Tauri drag region without React maximize handlers", async () => {
    render(<App />);

    await screen.findByRole("searchbox", { name: "搜索项目" });
    const header = document.querySelector(".project-home__window-header");

    expect(header).toHaveAttribute("data-tauri-drag-region");
    getCurrentWindowMock.mockClear();
    mockAppWindow.isMaximized.mockClear();
    mockAppWindow.maximize.mockClear();
    mockAppWindow.unmaximize.mockClear();

    // 回归：Tauri drag.js 已在 double-click 时 internal_toggle_maximize；
    // React 再 toggle 会把刚最大化的窗口立刻 unmaximize。
    fireEvent.doubleClick(header!);

    expect(getCurrentWindowMock).not.toHaveBeenCalled();
    expect(mockAppWindow.isMaximized).not.toHaveBeenCalled();
    expect(mockAppWindow.maximize).not.toHaveBeenCalled();
    expect(mockAppWindow.unmaximize).not.toHaveBeenCalled();
  });

  it("opens directly to a project workbench when the window URL carries a project id", async () => {
    window.history.replaceState(null, "", "/?projectId=1");

    render(<App />);

    expect(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Issues" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Projects" }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "当前项目 RedWhisk" })
        .closest(".workbench__header")?.parentElement,
    ).toHaveClass("workbench");
    expect(
      screen
        .getByRole("button", { name: "当前项目 RedWhisk" })
        .closest(".workbench__header"),
    ).toHaveAttribute("data-tauri-drag-region");
    await waitFor(() =>
      expect(listIssuesMock).toHaveBeenCalledWith({
        projectId: 1,
        perStatusLimit: 20,
      }),
    );
  });

  it("opens the project workbench in a new window even when openProject IPC is slow", async () => {
    // 回归：getFixedT 每次渲染返回新引用曾导致初始化 effect 反复重跑，setProjects 触发的
    // 重渲染在 openProject resolve 前清理了旧 closure，setSelectedProject 被跳过，新窗口
    // 永远停在 ProjectHome。真实 Tauri IPC 是毫秒级，这里用 50ms 延迟复现该时序。
    window.history.replaceState(null, "", "/?projectId=1");
    openProjectMock.mockImplementation(async ({ projectId }) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const project = currentProjectList.projects.find(
        (item) => item.id === projectId,
      );
      if (!project || project.pathStatus === "missing") {
        throw {
          code: "PROJECT_REPO_PATH_UNAVAILABLE",
          message: "Project 路径不存在或不可访问。",
        };
      }
      return {
        id: project.id,
        name: project.name,
        repoPath: project.repoPath,
        worktreeLocation: project.worktreeLocation,
        worktreeSetupCommand: project.worktreeSetupCommand,
        completionAction: "merge_to_base",
        prTarget: "issue_base",
        prDraft: true,
        confirmCompletionAction: false,
        createdAt: project.createdAt,
        lastOpenedAt: 1_780_628_400_000,
        hiddenInAll: false,
        pinnedAt: null,
        lastIssueActivityAt: null,
        codeWorkspaces: [],
      };
    });

    render(<App />);

    expect(
      await screen.findByRole(
        "button",
        { name: "当前项目 RedWhisk" },
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
  });

  it("does not flash the project list page while opening a project window by projectId", async () => {
    // 回归：新窗口以 ?projectId=X 启动时 selectedProject 初始为 null，首帧会渲染
    // ProjectHome（项目列表），openProject IPC resolve 后才切到 AppShell，
    // 用户看到“项目列表一闪而过再出现目标项目窗口”。用 pending 的 openProject
    // 把加载窗口拉长到可观测，断言加载期间项目列表页（“搜索项目”搜索框）不出现。
    window.history.replaceState(null, "", "/?projectId=1");

    let resolveOpenProject: (project: ProjectRecord) => void = () => {};
    openProjectMock.mockImplementation(
      () =>
        new Promise<ProjectRecord>((resolve) => {
          resolveOpenProject = resolve;
        }),
    );

    render(<App />);

    expect(
      screen.queryByRole("searchbox", { name: "搜索项目" }),
    ).not.toBeInTheDocument();

    // 等 openProject 真正被调用，确保 resolveOpenProject 已接到真实 resolve
    await waitFor(() => expect(openProjectMock).toHaveBeenCalled());

    resolveOpenProject({
      id: 1,
      name: "RedWhisk",
      repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_628_400_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    expect(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("opens URL project workbench without waiting for a slow listProjects", async () => {
    window.history.replaceState(null, "", "/?projectId=1");

    let resolveListProjects: (response: ProjectListResponse) => void = () => {};
    listProjectsMock.mockImplementation(
      () =>
        new Promise<ProjectListResponse>((resolve) => {
          resolveListProjects = resolve;
        }),
    );

    render(<App />);

    expect(
      await screen.findByRole(
        "button",
        { name: "当前项目 RedWhisk" },
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(openProjectMock).toHaveBeenCalledWith({ projectId: 1 });

    resolveListProjects({
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_581_600_000,
          lastOpenedAt: 1_780_628_400_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
      ],
    });
  });

  it("opens a monitored session from the desktop monitor while on Project Home", async () => {
    render(<App />);

    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (listener) => listener.eventName === "open-agent-session",
        ),
      ).toBe(true);
    });

    const openSessionListener = tauriEventMocks.listeners.find(
      (listener) => listener.eventName === "open-agent-session",
    );
    expect(openSessionListener).toBeDefined();
    openSessionListener?.callback({
      payload: { projectId: 1, sessionId: 77 },
    });

    expect(openProjectMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(await screen.findByText("agents activity 77")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "智能体" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("keeps workbench header maximize ownership on Tauri drag-region only", async () => {
    window.history.replaceState(null, "", "/?projectId=1");

    render(<App />);

    const switcher = await screen.findByRole("button", {
      name: "当前项目 RedWhisk",
    });
    const header = switcher.closest(".workbench__header");

    expect(header).not.toBeNull();
    expect(header).toHaveAttribute("data-tauri-drag-region");
    getCurrentWindowMock.mockClear();
    mockAppWindow.isMaximized.mockClear();
    mockAppWindow.maximize.mockClear();
    mockAppWindow.unmaximize.mockClear();

    // 回归：原生 drag-region 已 maximize 后，React onDoubleClick 再读 isMaximized
    // 并 unmaximize，用户看到「最大化后又缩回来」。
    fireEvent.doubleClick(header!);

    expect(getCurrentWindowMock).not.toHaveBeenCalled();
    expect(mockAppWindow.isMaximized).not.toHaveBeenCalled();
    expect(mockAppWindow.maximize).not.toHaveBeenCalled();
    expect(mockAppWindow.unmaximize).not.toHaveBeenCalled();
  });

  it("does not maximize the window when clicking the project switcher trigger", async () => {
    window.history.replaceState(null, "", "/?projectId=1");
    const user = userEvent.setup();

    render(<App />);

    const switcher = await screen.findByRole("button", {
      name: "当前项目 RedWhisk",
    });
    getCurrentWindowMock.mockClear();

    await user.click(switcher);

    expect(mockAppWindow.isMaximized).not.toHaveBeenCalled();
    expect(mockAppWindow.maximize).not.toHaveBeenCalled();
    expect(screen.getByRole("menu", { name: "项目切换器" })).toBeVisible();
  });

  it("uses Chinese as the default UI language when no preference is stored", async () => {
    window.history.replaceState(null, "", "/?projectId=1");
    window.localStorage.removeItem("redwhisk.locale");

    render(<App />);

    expect(
      await screen.findByRole("navigation", { name: "活动栏" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "智能体" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "终端" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "项目设置" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "全局设置" }),
    ).not.toBeInTheDocument();
  });

  it("shows URL project open failures as project open errors", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?projectId=2");

    render(<App />);

    const dialog = await expectAlertDialog("Project 路径不存在或不可访问。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
  });

  it("opens the Project workbench with Issues selected by default", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );

    expect(openProjectMock).toHaveBeenCalledWith({ projectId: 1 });
    const activityBar = screen.getByRole("navigation", {
      name: "活动栏",
    });
    const activityButtons = within(activityBar).getAllByRole("button");

    expect(
      activityButtons.map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Issues", "智能体", "代码", "变更", "终端", "设置"]);
    expect(
      within(activityBar).getByRole("button", { name: "Issues" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(activityBar).getByRole("button", { name: "设置" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("tab", { name: "Issues" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("PROJECT")).not.toBeInTheDocument();
    expect(
      screen.getByRole("main").querySelector(".eyebrow"),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).queryByText("RedWhisk"),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(listIssuesMock).toHaveBeenCalledWith({
        projectId: 1,
        perStatusLimit: 20,
      }),
    );
  });

  it("shows a dismissible loading notice while opening a project from the list", async () => {
    // 点击项目到工作台出现之间可能等待数秒，期间必须有反馈，否则用户会以为没点上而重复点击。
    const user = userEvent.setup();
    let resolveOpenProject: (project: ProjectRecord) => void = () => {};
    openProjectMock.mockImplementation(
      () =>
        new Promise<ProjectRecord>((resolve) => {
          resolveOpenProject = resolve;
        }),
    );

    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );

    const loadingDialog = await screen.findByRole("dialog", {
      name: "正在打开项目…",
    });
    await user.click(
      within(loadingDialog).getByRole("button", {
        name: "关闭打开项目提示",
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: "正在打开项目…" }),
    ).not.toBeInTheDocument();

    resolveOpenProject({
      id: 1,
      name: "RedWhisk",
      repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_628_400_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    expect(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("hides the opening notice as soon as the project is open", async () => {
    const user = userEvent.setup();
    let resolveOpenProject: (project: ProjectRecord) => void = () => {};
    openProjectMock.mockImplementation(
      () =>
        new Promise<ProjectRecord>((resolve) => {
          resolveOpenProject = resolve;
        }),
    );

    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "正在打开项目…" }),
    ).toBeInTheDocument();

    resolveOpenProject({
      id: 1,
      name: "RedWhisk",
      repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_628_400_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    expect(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "正在打开项目…" }),
    ).not.toBeInTheDocument();
  });

  it("opens unified settings from the bottom activity bar icon without resetting project activities", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?projectId=1");

    render(<App />);

    expect(
      await screen.findByRole("button", { name: "Issues" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "智能体" }));
    await user.click(screen.getByRole("button", { name: "设置" }));

    expect(
      await screen.findByRole("heading", { name: "通用设置" }),
    ).toBeInTheDocument();
    const activityBar = screen.getByRole("navigation", { name: "活动栏" });
    expect(
      within(activityBar).getByRole("button", { name: "设置" }),
    ).toHaveAttribute("aria-pressed", "true");
    // 统一设置打开时，之前选中的活动按钮（智能体）应变为未选中态
    expect(
      within(activityBar).getByRole("button", { name: "智能体" }),
    ).toHaveAttribute("aria-pressed", "false");

    await user.click(
      within(activityBar).getByRole("button", { name: "Issues" }),
    );
    expect(
      within(activityBar).getByRole("button", { name: "Issues" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("mounts WindowModeProvider at the App root so pending restart state reaches the Settings button", async () => {
    window.history.replaceState(null, "", "/?projectId=1");
    getWindowModeMock.mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "single",
    });

    render(<App />);

    const settingsButton = await screen.findByRole("button", { name: "设置" });
    await waitFor(() => {
      expect(
        within(settingsButton).getByTestId("settings-pending-restart-dot"),
      ).toBeInTheDocument();
    });
    expect(settingsButton).toHaveAttribute("title", "窗口模式变更待重启生效");
  });

  it("creates a minimal issue with title and description only", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    expect(
      await screen.findByPlaceholderText("Issue 标题"),
    ).toBeInTheDocument();
    expect(await screen.findByLabelText("描述")).toBeInTheDocument();
    expect(await screen.findByLabelText("添加标签")).toBeInTheDocument();
    await user.type(await screen.findByLabelText("标题"), "draft local issue");
    await user.type(await screen.findByLabelText("描述"), "small task shape");
    await user.click(screen.getByRole("button", { name: "创建 Issue" }));

    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "draft local issue",
      description: "small task shape",
      attachments: [],
      labelIds: [],
    });
    expect(
      await screen.findByRole("button", { name: "draft local issue" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("dialog", { name: "新建 Issue" }),
    ).not.toBeInTheDocument();
  });

  it("edits an issue by updating only title and description", async () => {
    const user = userEvent.setup();
    currentIssues = [
      {
        id: 20,
        number: 20,
        projectId: 1,
        title: "Existing issue",
        description: "Existing description",
        attachments: [],
        labels: [],
        status: "backlog",
        linkedSessionId: null,
        linkedSessionStatus: null,
        linkedSessionAttention: null,
        linkedSessionLogPath: null,
        linkedSessionLatestOutput: null,
        linkedSessionAgentProfileId: null,
        linkedSessionDisplayMode: null,
        linkedSessionProviderSessionId: null,
        linkedSessionAgentType: null,
        createdAt: 1_780_632_000_000,
        updatedAt: 1_780_632_000_000,
        statusChangedAt: 1_780_632_000_000,
        source: "local",
      },
    ];
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Existing issue" }),
    );
    await user.clear(await screen.findByLabelText("标题"));
    await user.type(await screen.findByLabelText("标题"), "Updated issue");
    await user.clear(await screen.findByLabelText("描述"));
    await user.type(
      await screen.findByLabelText("描述"),
      "Updated description",
    );
    expect(await screen.findByLabelText("添加标签")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(updateIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 20,
      title: "Updated issue",
      description: "Updated description",
      attachments: [],
      labelIds: [],
    });
    expect(
      screen.queryByRole("dialog", { name: "Issue 详情" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Updated issue" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the project toolbar and an empty list when there are no saved projects", async () => {
    currentProjectList = { projects: [] };

    render(<App />);

    expect(
      await screen.findByRole("searchbox", { name: "搜索项目" }),
    ).toHaveAttribute("placeholder", "搜索项目");
    expect(
      screen.getByRole("button", { name: "新建项目" }),
    ).toBeInTheDocument();
    const projectList = screen.getByRole("list", { name: "本地项目" });
    expect(within(projectList).queryAllByRole("listitem")).toHaveLength(0);
    expect(
      screen.queryByRole("heading", { name: "Projects" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("RedWhisk")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Local Git repositories available/i),
    ).not.toBeInTheDocument();
  });

  it("shows missing project path errors without opening the 活动栏", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", {
        name: "打开项目 Local Agents Lab",
      }),
    );

    expect(openProjectMock).toHaveBeenCalledWith({
      projectId: 2,
    });
    const dialog = await expectAlertDialog("Project 路径不存在或不可访问。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("路径不可用")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
  });

  it("creates a project from the toolbar and opens Issues", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValue("/Users/kafka0102/workspace/new-repo");
    createProjectMock.mockResolvedValue({
      id: 3,
      name: "new-repo",
      repoPath: "/Users/kafka0102/workspace/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_581_600_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    render(<App />);

    await user.click(await screen.findByRole("button", { name: "新建项目" }));

    expect(openDialogMock).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: "选择 Git 仓库",
    });
    expect(validateProjectRepoPathMock).toHaveBeenCalledWith({
      repoPath: "/Users/kafka0102/workspace/new-repo",
    });
    expect(
      await screen.findByRole("dialog", { name: "新建项目" }),
    ).toBeInTheDocument();
    const projectDialog = screen.getByRole("dialog", { name: "新建项目" });
    expect(within(projectDialog).getByLabelText("项目名称")).toHaveValue(
      "new-repo",
    );
    expect(within(projectDialog).getByLabelText("仓库路径")).toHaveValue(
      "/Users/kafka0102/workspace/new-repo",
    );
    expect(
      within(projectDialog).getByLabelText("工作树路径"),
    ).toHaveTextContent("~/workspace/new-repo.worktrees");
    expect(
      within(projectDialog).getByLabelText("创建工作树后的初始化命令"),
    ).toHaveValue("");
    expect(
      within(projectDialog).getByLabelText("创建工作树后的初始化命令"),
    ).toHaveAttribute("placeholder", "请输入创建工作树后的初始化命令");
    await user.click(
      within(projectDialog).getByRole("button", { name: "下一步" }),
    );
    await user.click(
      within(projectDialog).getByRole("button", { name: "创建项目" }),
    );
    expect(createProjectMock).toHaveBeenCalledWith({
      name: "new-repo",
      repoPath: "/Users/kafka0102/workspace/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
      prTarget: "issue_base",
      prDraft: false,
      issueSourceMode: "local",
      issueSyncScope: "assigned_to_me",
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: true,
      issueWritebackCloseOnPrMerge: true,
      issueWritebackComment: true,
    });
    expect(
      await screen.findByRole("tab", { name: "Issues" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "当前项目 new-repo" }),
    ).toBeInTheDocument();
  });

  it("shows project creation failure without opening the 活动栏", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValue("/Users/kafka0102/workspace/plain-dir");
    validateProjectRepoPathMock.mockRejectedValue({
      code: "PROJECT_REPO_NOT_GIT_REPOSITORY",
      message: "所选目录不是 Git Repository。",
      details: [
        {
          "@type": "RepoPath",
          path: "/Users/kafka0102/workspace/plain-dir",
        },
      ],
    });

    render(<App />);

    await user.click(await screen.findByRole("button", { name: "新建项目" }));

    const dialog = await expectAlertDialog("所选目录不是 Git Repository。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();
    expect(
      screen.queryByRole("status", { name: "创建项目状态" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "新建项目" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
  });

  it("shows dialog failures without opening the 活动栏", async () => {
    const user = userEvent.setup();
    openDialogMock.mockRejectedValue(new Error("dialog unavailable"));

    render(<App />);

    await user.click(await screen.findByRole("button", { name: "新建项目" }));

    const dialog = await expectAlertDialog("dialog unavailable", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();
    expect(createProjectMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
  });

  it("disables create while the directory dialog is pending", async () => {
    const user = userEvent.setup();
    let resolveDialog: (path: string | null) => void = () => {};
    openDialogMock.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveDialog = resolve;
        }),
    );

    render(<App />);

    await user.click(await screen.findByRole("button", { name: "新建项目" }));
    await user.click(screen.getByRole("button", { name: "创建项目中" }));

    expect(openDialogMock).toHaveBeenCalledTimes(1);

    resolveDialog(null);
    expect(
      await screen.findByRole("button", { name: "新建项目" }),
    ).toBeEnabled();
  });

  it("keeps project creation failures inside the confirmation dialog", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValue("/Users/kafka0102/workspace/new-repo");
    createProjectMock.mockRejectedValue({
      code: "PROJECT_PERSISTENCE_FAILED",
      message: "Project 保存失败。",
    });

    render(<App />);

    await user.click(await screen.findByRole("button", { name: "新建项目" }));
    const projectDialog = await screen.findByRole("dialog", {
      name: "新建项目",
    });
    await user.click(
      within(projectDialog).getByRole("button", { name: "下一步" }),
    );
    await user.click(
      within(projectDialog).getByRole("button", { name: "创建项目" }),
    );

    expect(
      await screen.findByRole("status", { name: "创建项目状态" }),
    ).toHaveTextContent("Project 保存失败。");
    expect(
      screen.getByRole("dialog", { name: "新建项目" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "活动栏" }),
    ).not.toBeInTheDocument();
  });

  it("shows a local data initialization failure without hiding Project Home", async () => {
    const user = userEvent.setup();
    initializeLocalDataMock.mockRejectedValue({
      code: "LOCAL_DATA_INITIALIZATION_FAILED",
      message: "本地数据初始化失败。",
    });

    render(<App />);

    const dialog = await expectAlertDialog("本地数据初始化失败。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
  });

  it("opens the project switcher with saved projects and marks the current project", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));

    const switcher = screen.getByRole("menu", { name: "项目切换器" });
    const currentItem = within(switcher).getByRole("menuitem", {
      name: /RedWhisk/,
    });
    expect(currentItem).toHaveTextContent(
      "/Users/kafka0102/workspace/kafka/redwhisk",
    );
    // 当前项仅以可访问标签/对勾标识，不依赖选中 border。
    expect(within(currentItem).getByLabelText("当前项目")).toBeInTheDocument();
    const otherItem = within(switcher).getByRole("menuitem", {
      name: /Local Agents Lab/,
    });
    expect(
      within(otherItem).queryByLabelText("当前项目"),
    ).not.toBeInTheDocument();
    expect(
      within(switcher).getByRole("menuitem", { name: /Local Agents Lab/ }),
    ).toHaveTextContent("路径不可用");
  });

  it("selects another project from the switcher by opening a new window only", async () => {
    const user = userEvent.setup();
    currentProjectList = {
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_581_600_000,
          lastOpenedAt: 1_780_624_800_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 3,
          name: "Other Project",
          repoPath: "/Users/kafka0102/workspace/other-project",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_578_000_000,
          lastOpenedAt: 1_780_621_200_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
      ],
    };
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));
    await user.click(screen.getByRole("menuitem", { name: /Other Project/ }));

    expect(openProjectWindowMock).toHaveBeenCalledWith({
      projectId: 3,
    });
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menu", { name: "项目切换器" }),
    ).not.toBeInTheDocument();
  });

  it("creates a project from the switcher and opens it in a new window", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValue("/Users/kafka0102/workspace/new-repo");
    createProjectMock.mockResolvedValue({
      id: 4,
      name: "new-repo",
      repoPath: "/Users/kafka0102/workspace/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_581_600_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });
    openProjectWindowMock.mockResolvedValue({
      projectId: 4,
      windowLabel: "project-4",
    });

    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));
    await user.click(screen.getByRole("menuitem", { name: "创建项目" }));

    expect(openDialogMock).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: "选择 Git 仓库",
    });
    expect(validateProjectRepoPathMock).toHaveBeenCalledWith({
      repoPath: "/Users/kafka0102/workspace/new-repo",
    });
    const projectDialog = await screen.findByRole("dialog", {
      name: "新建项目",
    });
    expect(within(projectDialog).getByLabelText("项目名称")).toHaveValue(
      "new-repo",
    );
    expect(within(projectDialog).getByLabelText("仓库路径")).toHaveValue(
      "/Users/kafka0102/workspace/new-repo",
    );

    await user.click(
      within(projectDialog).getByRole("button", { name: "下一步" }),
    );
    await user.click(
      within(projectDialog).getByRole("button", { name: "创建项目" }),
    );

    expect(createProjectMock).toHaveBeenCalledWith({
      name: "new-repo",
      repoPath: "/Users/kafka0102/workspace/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
      prTarget: "issue_base",
      prDraft: false,
      issueSourceMode: "local",
      issueSyncScope: "assigned_to_me",
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: true,
      issueWritebackCloseOnPrMerge: true,
      issueWritebackComment: true,
    });
    expect(openProjectWindowMock).toHaveBeenCalledWith({
      projectId: 4,
    });
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "新建项目" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the switcher in the current window when selecting the current project", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));
    await user.click(screen.getByRole("menuitem", { name: /RedWhisk/ }));

    expect(openProjectWindowMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("menu", { name: "项目切换器" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("focuses an already open project window from the home list", async () => {
    const user = userEvent.setup();
    currentProjectList = {
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_574_400_000,
          lastOpenedAt: 1_780_624_800_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 3,
          name: "Other Project",
          repoPath: "/Users/kafka0102/workspace/other-project",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_578_000_000,
          lastOpenedAt: 1_780_621_200_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: true,
        },
      ],
    };
    openProjectWindowMock.mockResolvedValue({
      projectId: 3,
      windowLabel: "project-3",
    });

    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 Other Project" }),
    );

    expect(openProjectWindowMock).toHaveBeenCalledWith({ projectId: 3 });
    expect(openProjectMock).not.toHaveBeenCalled();
  });

  it("hides more actions for projects that already have an open window", async () => {
    const user = userEvent.setup();
    currentProjectList = {
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_574_400_000,
          lastOpenedAt: 1_780_624_800_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 3,
          name: "Other Project",
          repoPath: "/Users/kafka0102/workspace/other-project",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_578_000_000,
          lastOpenedAt: 1_780_621_200_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: true,
        },
      ],
    };

    render(<App />);

    await screen.findByRole("button", { name: "打开项目 RedWhisk" });
    // home list more buttons: only for closed window projects
    const moreButtons = screen.getAllByRole("button", { name: "更多操作" });
    expect(moreButtons).toHaveLength(1);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));

    // switcher: current project no more; open-window project no more
    expect(screen.queryAllByRole("button", { name: "更多操作" })).toHaveLength(
      0,
    );
  });

  it("opens a project in the current window from the home more menu", async () => {
    const user = userEvent.setup();
    currentProjectList = {
      projects: [
        {
          id: 1,
          name: "RedWhisk",
          repoPath: "/Users/kafka0102/workspace/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_574_400_000,
          lastOpenedAt: 1_780_624_800_000,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: null,
          pathStatus: "available",
          hasOpenWindow: false,
        },
      ],
    };
    render(<App />);

    await screen.findByRole("button", { name: "打开项目 RedWhisk" });
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByText("在当前窗口打开"));

    await waitFor(() => {
      expect(openProjectMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    expect(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("closes the project switcher with Escape", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));

    expect(
      screen.getByRole("menu", { name: "项目切换器" }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("menu", { name: "项目切换器" }),
    ).not.toBeInTheDocument();
  });

  it("marks Escape keydown as handled so the fullscreen window keeps its state", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "打开项目 RedWhisk" });

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
  });

  it("closes the project switcher when clicking outside it", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("button", { name: "当前项目 RedWhisk" }));

    expect(
      screen.getByRole("menu", { name: "项目切换器" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Issues" }));

    expect(
      screen.queryByRole("menu", { name: "项目切换器" }),
    ).not.toBeInTheDocument();
  });

  it("defaults to single-window mode and renders SingleWindowWorkbenchApp instead of ProjectHome", async () => {
    window.localStorage.removeItem(WINDOW_MODE_STORAGE_KEY);
    getWindowModeMock.mockResolvedValue({
      runningWindowMode: "single",
      savedWindowMode: "single",
    });

    render(<App />);

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledWith(null);
      expect(
        screen.getByRole("button", { name: /^所有项目$/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("region", { name: "全局 Issues 看板" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("navigation", { name: "主导航" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "打开项目 RedWhisk" }),
    ).not.toBeInTheDocument();
  });

  it("routes multi-window mode to legacy ProjectApp and ProjectHome", async () => {
    window.localStorage.setItem(WINDOW_MODE_STORAGE_KEY, "multi");
    getWindowModeMock.mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "multi",
    });

    render(<App />);

    expect(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^所有项目$/ }),
    ).not.toBeInTheDocument();
  });

  it("打开低优先级未置顶项目后按优先级保留排序，不将其强行插到首位", async () => {
    const user = userEvent.setup();
    currentProjectList = {
      projects: [
        {
          id: 10,
          name: "Pinned Project",
          repoPath: "/Users/kafka0102/workspace/pinned",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 100,
          lastOpenedAt: 100,
          hiddenInAll: false,
          pinnedAt: 1000,
          lastIssueActivityAt: 100,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 11,
          name: "Active Project",
          repoPath: "/Users/kafka0102/workspace/active",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 50,
          lastOpenedAt: 200,
          hiddenInAll: false,
          pinnedAt: null,
          lastIssueActivityAt: 900,
          pathStatus: "available",
          hasOpenWindow: false,
        },
        {
          id: 12,
          name: "Quiet Project",
          repoPath: "/Users/kafka0102/workspace/quiet",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 500,
          lastOpenedAt: 100,
          hiddenInAll: true,
          pinnedAt: null,
          lastIssueActivityAt: 100,
          pathStatus: "available",
          hasOpenWindow: false,
        },
      ],
    };
    listIssuesMock.mockResolvedValue({ issues: [] });
    openProjectMock.mockImplementation(async ({ projectId }) => {
      const project = currentProjectList.projects.find(
        (item) => item.id === projectId,
      )!;
      return {
        id: project.id,
        name: project.name,
        repoPath: project.repoPath,
        worktreeLocation: project.worktreeLocation,
        worktreeSetupCommand: project.worktreeSetupCommand,
        completionAction: "merge_to_base",
        prTarget: "issue_base",
        prDraft: true,
        confirmCompletionAction: false,
        createdAt: project.createdAt,
        lastOpenedAt: 9_999,
        hiddenInAll: project.hiddenInAll,
        pinnedAt: project.pinnedAt,
        lastIssueActivityAt: project.lastIssueActivityAt,
        codeWorkspaces: [],
      };
    });

    render(<App />);

    await screen.findByRole("button", { name: "打开项目 Quiet Project" });
    // 打开切换器时会触发一次 onProjectsRefresh()；悬置后续 listProjects 以直接观测 openProject 后的 mergeProject 结果。
    listProjectsMock.mockImplementation(() => new Promise(() => {}));

    await user.click(
      screen.getByRole("button", { name: "打开项目 Quiet Project" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "当前项目 Quiet Project" }),
    );

    const switcherMenu = screen.getByRole("menu", { name: "项目切换器" });
    const listItems = Array.from(
      switcherMenu.querySelectorAll(".project-switcher__item-name"),
    ).map((node) => node.textContent);

    expect(listItems).toEqual([
      "Pinned Project",
      "Active Project",
      "Quiet Project",
    ]);
  });

  it("订阅 project-list-changed 去抖静默刷新项目列表，并在卸载时取消订阅", async () => {
    const { unmount } = render(<App />);

    await screen.findByRole("button", { name: "打开项目 RedWhisk" });
    expect(listProjectsMock).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (listener) => listener.eventName === "project-list-changed",
        ),
      ).toBe(true);
    });

    const listener = tauriEventMocks.listeners.find(
      (item) => item.eventName === "project-list-changed",
    );
    expect(listener).toBeDefined();

    currentProjectList = {
      projects: [
        {
          ...currentProjectList.projects[1]!,
          pinnedAt: 5000,
        },
        currentProjectList.projects[0]!,
      ],
    };

    listener?.callback({ payload: { projectId: 2, reason: "pinned" } });
    listener?.callback({ payload: { projectId: 2, reason: "issue_activity" } });

    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalledTimes(2);
    });

    const projectList = screen.getByRole("list", { name: "本地项目" });
    const projectRows = within(projectList).getAllByRole("listitem");
    expect(
      within(projectRows[0]!).getByRole("button", {
        name: "打开项目 Local Agents Lab",
      }),
    ).toBeInTheDocument();

    listProjectsMock.mockRejectedValueOnce(new Error("silent failure"));
    listener?.callback({ payload: { projectId: 1, reason: "issue_activity" } });

    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalledTimes(3);
    });
    expectNoAlertDialog();
    expect(document.querySelector(".local-data-status-stack")).toBeNull();

    const unlistenCountBeforeUnmount =
      tauriEventMocks.unlisten.mock.calls.length;
    unmount();
    expect(tauriEventMocks.unlisten.mock.calls.length).toBeGreaterThan(
      unlistenCountBeforeUnmount,
    );
  });
});
