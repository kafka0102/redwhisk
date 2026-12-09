import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app";
import { OPEN_AGENT_SESSION_EVENT } from "../features/agents/session-notifications/session-monitor-commands";
import { listIssues } from "../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
  openProject,
  validateProjectRepoPath,
  type LocalDataStatus,
  type ProjectListResponse,
  type ProjectRecord,
} from "../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../features/settings/issue-source-commands";
import {
  listAgentProfiles,
  listProjectLabels,
  listSavedAgentSkills,
} from "../features/settings/settings-commands";
import {
  getWindowMode,
  WINDOW_MODE_STORAGE_KEY,
} from "../shared/commands/app-commands";
import { listAgentSessions } from "../features/agents/agent-session-commands";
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
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        tauriEventMocks.unlisten();
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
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

vi.mock("../features/agents/agents-activity", () => ({
  AgentsActivity: () => <div>agents activity</div>,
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
const openDialogMock = vi.mocked(open);
const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const openProjectMock = vi.mocked(openProject);
const validateProjectRepoPathMock = vi.mocked(validateProjectRepoPath);
const listIssuesMock = vi.mocked(listIssues);
const listAgentProfilesMock = vi.mocked(listAgentProfiles);
const listProjectLabelsMock = vi.mocked(listProjectLabels);
const listSavedAgentSkillsMock = vi.mocked(listSavedAgentSkills);
const getWindowModeMock = vi.mocked(getWindowMode);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);

const PROJECT_LIST: ProjectListResponse = {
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

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ProjectApp centered error dialogs", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    window.localStorage.setItem("redwhisk.locale", "zh");
    window.localStorage.setItem(WINDOW_MODE_STORAGE_KEY, "multi");
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    resetIssuePageStateCacheForTests();
    openDialogMock.mockReset();
    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "0001_core",
      appliedVersions: [],
    });
    listProjectsMock.mockReset().mockResolvedValue(PROJECT_LIST);
    openProjectMock.mockReset().mockImplementation(async ({ projectId }) => {
      const project = PROJECT_LIST.projects.find((p) => p.id === projectId);
      if (!project || project.pathStatus === "missing") {
        throw {
          code: "PROJECT_REPO_PATH_UNAVAILABLE",
          message: "Project 路径不存在或不可访问。",
        };
      }
      return {
        ...project,
        codeWorkspaces: [],
      };
    });
    validateProjectRepoPathMock.mockReset();
    listIssuesMock.mockReset().mockResolvedValue({ issues: [] });
    listAgentProfilesMock.mockReset().mockResolvedValue({ profiles: [] });
    listProjectLabelsMock.mockReset().mockResolvedValue({ labels: [] });
    listSavedAgentSkillsMock.mockReset().mockResolvedValue({ skills: [] });
    getWindowModeMock.mockReset().mockResolvedValue({
      runningWindowMode: "multi",
      savedWindowMode: "multi",
    });
    listAgentSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
    getProjectIssueSourceSettingsMock.mockReset().mockResolvedValue({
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
  });

  it("项目工作台内经切换器创建项目选择非 Git 目录时弹出居中错误弹窗并保持工作台不变", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValueOnce("/tmp/plain-dir");
    validateProjectRepoPathMock.mockRejectedValueOnce({
      code: "PROJECT_REPO_NOT_GIT_REPOSITORY",
      message: "所选目录不是 Git Repository。",
    });

    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "创建项目" }));

    const dialog = await expectAlertDialog("所选目录不是 Git Repository。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(document.querySelector(".local-data-status-stack")).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "新建项目" }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("项目工作台内收到 OPEN_AGENT_SESSION_EVENT 打开失败时弹出居中错误弹窗", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await screen.findByRole("button", { name: "当前项目 RedWhisk" });

    const sessionListener = tauriEventMocks.listeners.find(
      (item) => item.eventName === OPEN_AGENT_SESSION_EVENT,
    );
    expect(sessionListener).toBeDefined();

    await act(async () => {
      sessionListener?.callback({ payload: { projectId: 2, sessionId: 99 } });
    });

    const dialog = await expectAlertDialog("Project 路径不存在或不可访问。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("button", { name: "当前项目 RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("?projectId=1 启动时 initializeLocalData 失败退出加载态并弹窗，openProject 在途卸载不回写状态", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?projectId=1");
    initializeLocalDataMock.mockRejectedValueOnce({
      code: "LOCAL_DATA_INITIALIZATION_FAILED",
      message: "本地数据初始化失败。",
    });

    const firstView = render(<App />);

    const dialog = await expectAlertDialog("本地数据初始化失败。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    expect(screen.queryByText("正在打开项目…")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    expect(
      screen.getByRole("searchbox", { name: "搜索项目" }),
    ).toBeInTheDocument();
    firstView.unmount();

    // openProject 在途时卸载组件，覆盖 initializeApp 卸载分支（不报错）
    const initDeferred = createDeferred<LocalDataStatus>();
    const projectDeferred = createDeferred<ProjectRecord>();
    initializeLocalDataMock.mockReturnValueOnce(initDeferred.promise);
    openProjectMock.mockReturnValueOnce(projectDeferred.promise);

    const secondView = render(<App />);
    initDeferred.resolve({
      databaseExists: true,
      currentVersion: "0001_core",
      appliedVersions: [],
    });
    await waitFor(() => {
      expect(openProjectMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    secondView.unmount();

    await act(async () => {
      projectDeferred.resolve({
        ...PROJECT_LIST.projects[0]!,
        codeWorkspaces: [],
      });
      await projectDeferred.promise;
    });
  });

  it("在当前窗口打开失败与 listProjects 初始化失败均通过居中错误弹窗提示", async () => {
    const user = userEvent.setup();
    listProjectsMock.mockRejectedValueOnce({
      code: "PROJECT_LIST_FAILED",
      message: "读取项目列表失败。",
    });

    const firstView = render(<App />);
    const listDialog = await expectAlertDialog("读取项目列表失败。", {
      type: "error",
      acknowledgeLabel: "确定",
    });
    await user.click(within(listDialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    firstView.unmount();

    // 在当前窗口打开失败路径
    listProjectsMock.mockResolvedValue(PROJECT_LIST);
    const secondView = render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "打开项目 RedWhisk" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "当前项目 RedWhisk" }),
    );
    const switcherMenu = screen.getByRole("menu", { name: "项目切换器" });
    const moreBtn = within(switcherMenu).getByRole("button", {
      name: "更多操作",
    });
    await user.click(moreBtn);
    await user.click(await screen.findByText("在当前窗口打开"));

    const openDialog = await expectAlertDialog(
      "Project 路径不存在或不可访问。",
      {
        type: "error",
        acknowledgeLabel: "确定",
      },
    );
    await user.click(within(openDialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
    secondView.unmount();
  });
});
