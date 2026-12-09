import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { open } from "@tauri-apps/plugin-dialog";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { createDefaultSessionInlineTerminalPanelState } from "../../features/agents/session-workspace/session-inline-terminal-panel-state";
import {
  clearSessionTerminalPanelsStoreForTest,
  getSessionTerminalPanelsState,
  setSessionTerminalPanelsState,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";
import { OPEN_AGENT_SESSION_EVENT } from "../../features/agents/session-notifications/session-monitor-commands";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  createProject,
  getProjectIcon,
  initializeLocalData,
  listProjects,
  validateProjectRepoPath,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { selectShadcnOption } from "../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

const childPropsCapture = vi.hoisted(() => ({
  unifiedSettingsProps: null as Record<string, unknown> | null,
  sessionsPaneProps: null as Record<string, unknown> | null,
  draftViewProps: null as Record<string, unknown> | null,
  issuesActivityProps: null as Record<string, unknown> | null,
}));

const windowFullscreenMocks = vi.hoisted(() => ({
  useWindowFullscreen: vi.fn(() => false),
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => windowFullscreenMocks.useWindowFullscreen(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      tauriEventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(tauriEventMocks.unlisten);
    },
  ),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: (props: {
    project: { id: number; name: string };
    onSessionCreated: (sessionId: number, projectId: number) => void;
    onSubmitError?: (message: string) => void;
    onOpenSettings?: () => void;
  }) => {
    childPropsCapture.draftViewProps = props;
    const { project, onSessionCreated, onSubmitError, onOpenSettings } = props;
    return (
      <div data-testid="mock-draft-view">
        <span>Draft:{project.name}</span>
        <button type="button" onClick={() => onSessionCreated(999, project.id)}>
          模拟首条发送
        </button>
        <button
          type="button"
          onClick={() => onSubmitError?.("后台启动失败：command not found")}
        >
          模拟卸载后报错
        </button>
        <button type="button" onClick={() => onOpenSettings?.()}>
          打开 Agents 设置
        </button>
      </div>
    );
  },
}));

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: (props: {
      selectedSession: AgentSessionListItem | null;
      onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
    }) => {
      childPropsCapture.sessionsPaneProps = props;
      return (
        <div data-testid="mock-sessions-pane">
          {props.selectedSession
            ? `SessionPane:${props.selectedSession.sessionId}:${props.selectedSession.title ?? props.selectedSession.issueTitle ?? ""}`
            : "SessionPane:empty"}
        </div>
      );
    },
  }),
);

vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: (props: Record<string, unknown>) => {
    childPropsCapture.unifiedSettingsProps = props;
    return (
      <div data-testid="mock-unified-settings">
        UnifiedSettings:{String(props.runningWindowMode)}
      </div>
    );
  },
}));

vi.mock("../../features/issues/issues-activity", () => ({
  IssuesActivity: (props: {
    projectId: number;
    requestedIssue?: { issueId?: number } | null;
    onOpenChangeRequest?: (ref: { provider: string; number: number }) => void;
    onOpenProjectSettingsLabels?: () => void;
    onOpenProjectSettings?: () => void;
  }) => {
    childPropsCapture.issuesActivityProps = props;
    const {
      projectId,
      requestedIssue,
      onOpenChangeRequest,
      onOpenProjectSettingsLabels,
      onOpenProjectSettings,
    } = props;
    return (
      <div data-testid="mock-issues-activity">
        <span>
          Issues:{projectId}:{requestedIssue?.issueId ?? "none"}
        </span>
        <button
          type="button"
          onClick={() =>
            onOpenChangeRequest?.({ provider: "github", number: 88 })
          }
        >
          打开关联 PR 88
        </button>
        <button type="button" onClick={() => onOpenProjectSettingsLabels?.()}>
          打开标签设置
        </button>
        <button type="button" onClick={() => onOpenProjectSettings?.()}>
          打开项目 Issues 设置
        </button>
      </div>
    );
  },
}));
vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: ({
    projectId,
    sourceMode,
    openDetail,
    onOpenDetailConsumed,
    onOpenLinkedIssue,
    onOpenProjectSettings,
  }: {
    projectId: number | null;
    sourceMode: string | null;
    openDetail?: {
      projectId?: number;
      provider: string;
      number: number;
    } | null;
    onOpenDetailConsumed?: () => void;
    onOpenLinkedIssue?: (issueId: number, projectId: number) => void;
    onOpenProjectSettings?: () => void;
  }) => (
    <div data-testid="mock-pr-panel">
      <span>
        PRs:{String(projectId)}:{String(sourceMode)}
      </span>
      {openDetail ? (
        <span>
          PRDetail:{String(openDetail.projectId)}:{openDetail.provider}:
          {openDetail.number}
        </span>
      ) : null}
      <button type="button" onClick={() => onOpenDetailConsumed?.()}>
        返回 PR 列表
      </button>
      <button type="button" onClick={() => onOpenLinkedIssue?.(99, 2)}>
        打开关联 Issue 99
      </button>
      <button type="button" onClick={() => onOpenProjectSettings?.()}>
        打开 PR 项目设置
      </button>
    </div>
  ),
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({
    projectId,
    onOpenAgentSession,
  }: {
    projectId: number;
    onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  }) => (
    <div data-testid="mock-changes-activity">
      <span>Changes:{projectId}</span>
      <button
        type="button"
        onClick={() => onOpenAgentSession?.(909, projectId)}
      >
        打开冲突修复会话
      </button>
    </div>
  ),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => {
    void ensureProjectTerminals({ projectId });
    return (
      <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
    );
  },
}));

const openDialogMock = vi.mocked(open);
const createProjectMock = vi.mocked(createProject);
const getProjectIconMock = vi.mocked(getProjectIcon);
const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const validateProjectRepoPathMock = vi.mocked(validateProjectRepoPath);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const updateAgentSessionTitleMock = vi.mocked(updateAgentSessionTitle);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const syncProjectChangeRequestsMock = vi.mocked(syncProjectChangeRequests);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);

const PROJECTS = [
  makeSingleWindowProjectItem(1, "redwhisk"),
  makeSingleWindowProjectItem(2, "acme-api"),
];

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <WindowModeProvider
        initialState={{
          runningWindowMode: "single",
          savedWindowMode: "single",
        }}
      >
        <SingleWindowWorkbenchApp />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of tauriEventMocks.listeners) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

describe("SingleWindowWorkbenchApp", () => {
  beforeEach(() => {
    clearSessionTerminalPanelsStoreForTest();
    resetIssuePageStateCacheForTests();
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    childPropsCapture.unifiedSettingsProps = null;
    childPropsCapture.sessionsPaneProps = null;
    childPropsCapture.draftViewProps = null;
    childPropsCapture.issuesActivityProps = null;
    openDialogMock.mockReset();
    createProjectMock.mockReset();
    getProjectIconMock
      .mockReset()
      .mockImplementation(async ({ projectId }) => ({
        projectId,
        dataUri: null,
      }));
    validateProjectRepoPathMock.mockReset();
    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockReset().mockResolvedValue({ projects: PROJECTS });
    listAgentSessionsMock.mockReset().mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "单窗口运行会话",
        }),
        makeAgentSession({
          sessionId: 202,
          projectId: 2,
          projectName: "acme-api",
          issueId: 18,
          issueTitle: "评审 API 变更",
          issueStatus: "review",
          status: "running",
        }),
      ],
    });
    updateAgentSessionTitleMock.mockReset();
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [],
      statusTotals: { backlog: 0, running: 0, review: 0, completed: 0 },
    });
    listProjectChangeRequestsMock
      .mockReset()
      .mockResolvedValue(makeEmptyChangeRequestListResponse());
    syncProjectChangeRequestsMock.mockReset().mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
    ensureProjectTerminalsMock.mockReset();
  });

  it("启动时加载跨项目 listAgentSessions(null) 且不渲染 ProjectHome，支持单项目过滤与 Draft 生命周期", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledWith(null);
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });
    expect(screen.queryByText("选择项目")).not.toBeInTheDocument();

    // All 态点 + 选 acme-api 进入 Draft：左栏不新增占位项
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:acme-api",
    );
    expect(
      within(screen.getByRole("list", { name: "会话列表" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(1);

    // 未发消息点击左侧已有 Session，清除 Draft 不污染列表
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:单窗口运行会话",
    );

    // 切单项目过滤到 redwhisk，并验证 Review 计数归 0
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    expect(screen.getByRole("tab", { name: /Review/ })).toHaveTextContent("0");

    // 单项目态直接点 + 进 Draft，模拟发送首条消息成功后入列「运行中」顶部并选中
    const newSession = makeStandaloneSession({
      sessionId: 999,
      projectId: 1,
      projectName: "redwhisk",
      title: "新建的首条消息会话",
    });
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        newSession,
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "单窗口运行会话",
        }),
      ],
    });

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
    );
    await user.click(screen.getByRole("button", { name: "模拟首条发送" }));

    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:999:新建的首条消息会话",
      );
    });
    const rows = within(
      screen.getByRole("list", { name: "会话列表" }),
    ).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("新建的首条消息会话");
  });

  it("open-agent-session 覆盖跨 Tab/单项目放开、内存外先刷新打开、仍缺失时显式报错", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 先过滤到 redwhisk (id=1)，此时 acme-api 的 Review 会话 202 被隐藏
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));

    // 场景 1：目标在内存列表内但跨项目且跨 Tab（Review）
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 202,
      });
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^所有项目$/ }),
      ).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Review/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(
        within(screen.getByRole("list", { name: "会话列表" })).getByRole(
          "button",
          { name: /评审 API 变更/ },
        ),
      ).toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:202:评审 API 变更",
      );
    });

    // 场景 2：目标不在当前内存列表，先刷新 listAgentSessions(null) 后打开
    const refreshedSession = makeStandaloneSession({
      sessionId: 303,
      projectId: 2,
      projectName: "acme-api",
      title: "远程刷新出来的会话",
      status: "closed",
    });
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [refreshedSession],
    });

    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 303,
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /已完成/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:303:远程刷新出来的会话",
      );
    });

    // 场景 3：刷新后仍不存在时显式展示错误提示
    listAgentSessionsMock.mockResolvedValueOnce({ sessions: [] });
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 404,
      });
    });

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("未找到会话 #404");
      expect(alert).toHaveAttribute("data-tauri-drag-region", "deep");
      expect(isTauriDragRegionTarget(alert)).toBe(true);
      expect(isTauriDragRegionTarget(alert.querySelector("button")!)).toBe(
        false,
      );
    });
  });

  it("停留在 settings 或 Draft 态时收到 open-agent-session 自动切回 sessions、清除 Draft 并选中目标会话", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 停留在 settings 视图
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-unified-settings")).toBeInTheDocument();
    });

    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 202,
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("mock-unified-settings"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:202:评审 API 变更",
      );
    });

    // 进入 Draft 态后收到 open-agent-session
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
    );

    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: 101,
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:101:单窗口运行会话",
      );
    });
  });

  it("从 Draft、Issues 与 PRs 触发设置深链直达对应分区，底部设置按钮打开 general", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // Draft -> agents
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "打开 Agents 设置" }));

    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-unified-settings")).toBeInTheDocument();
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeSection: "agents",
      });
    });

    // 底部设置按钮回到 general
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeSection: "general",
      });
    });

    // 切换单项目范围 redwhisk 后触发 Issues -> labels
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: "打开标签设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeSection: "labels",
      });
    });

    // Issues -> project-issues
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(
      screen.getByRole("button", { name: "打开项目 Issues 设置" }),
    );
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeSection: "project-issues",
      });
    });

    // All 态 Pull requests Tab -> project-issues
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("tab", { name: /Pull requests/ }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-pr-panel")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "打开 PR 项目设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeSection: "project-issues",
      });
    });
  });

  it("冷启动经 All 选中单项目同步 anchoredProjectId，并支持添加项目复用 CreateProjectDialog", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 冷启动 anchoredProjectId 为 null，经 All 下拉选单项目 acme-api
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));

    // 直接点底部工作区应直接挂载 Code:2，而不出现未选项目引导
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });
    expect(screen.queryByText("选择一个项目以继续")).not.toBeInTheDocument();

    // 经项目选择器点击「添加项目…」复用 CreateProjectDialog 完成创建并加入列表
    openDialogMock.mockResolvedValueOnce("/tmp/gamma-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce({
      repoPath: "/tmp/gamma-repo",
      suggestedName: "gamma-repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    });
    createProjectMock.mockResolvedValueOnce({
      id: 3,
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    await user.click(screen.getByRole("button", { name: /acme-api/ }));
    await user.click(screen.getByRole("button", { name: "添加项目…" }));

    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    await user.click(within(dialog).getByRole("button", { name: "下一步" }));
    await user.click(within(dialog).getByRole("button", { name: "创建项目" }));

    await waitFor(() => {
      expect(createProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "gamma-repo",
          repoPath: "/tmp/gamma-repo",
        }),
      );
      expect(
        screen.queryByRole("dialog", { name: "新建项目" }),
      ).not.toBeInTheDocument();
    });

    // 新项目已加入项目列表（下拉菜单中可见）
    await user.click(screen.getByRole("button", { name: /acme-api/ }));
    expect(
      screen.getByRole("button", { name: "gamma-repo" }),
    ).toBeInTheDocument();
  });

  it("点击底部设置渲染 UnifiedSettingsActivity 并透传 runningWindowMode=single、projects 与 activeProject", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 选中 redwhisk 会话以锚定项目 1
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "设置" }));

    await waitFor(() => {
      expect(screen.getByTestId("mock-unified-settings")).toHaveTextContent(
        "UnifiedSettings:single",
      );
    });
    expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
      runningWindowMode: "single",
      activeProject: expect.objectContaining({ id: 1, name: "redwhisk" }),
      projects: expect.arrayContaining([
        expect.objectContaining({ id: 1 }),
        expect.objectContaining({ id: 2 }),
      ]),
    });
  });

  it("冷启动未锚定项目时点击工作区/Issues/PRs 仅展示项目引导且绝不调用 ensureProjectTerminals，选定后按需挂载", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByText("选择一个项目以继续")).toBeInTheDocument();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // All 态冷启动点击 Issues 直接渲染全局 Issues 看板
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "全局 Issues 看板" }),
      ).toBeInTheDocument();
      expect(listIssuesMock).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: null }),
      );
    });
    expect(screen.queryByText("选择一个项目以继续")).not.toBeInTheDocument();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // All 态冷启动在 Issues 内切 Pull requests Tab 直接渲染跨项目 PR 列表，不展示项目引导也不加载终端
    await user.click(screen.getByRole("tab", { name: /Pull requests/ }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-pr-panel")).toHaveTextContent(
        "PRs:null:mixed",
      );
      expect(listProjectChangeRequestsMock).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: null }),
      );
    });
    expect(screen.queryByText("选择一个项目以继续")).not.toBeInTheDocument();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 切到单项目 redwhisk 后直接挂载单项目 IssuesActivity（且不传外部 onOpenChangeRequest）
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-issues-activity")).toHaveTextContent(
      "Issues:1:none",
    );
    expect(
      childPropsCapture.issuesActivityProps?.onOpenChangeRequest,
    ).toBeUndefined();

    // 切到工作区默认停在代码视图，不触发终端加载；点击终端才加载
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "终端" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:1",
      );
    });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
  });

  it("收到任意项目的 agent-session-list-changed 事件时全局刷新跨项目列表", async () => {
    renderWorkbench();

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
    });

    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 888,
          projectId: 2,
          projectName: "acme-api",
          title: "事件驱动刷新会话",
        }),
      ],
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 888,
        reason: "turn_started",
      });
    });

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("事件驱动刷新会话")).toBeInTheDocument();
    });
  });

  it("reason=session_started 立即刷新并取消未到期防抖，普通事件保持 120ms 防抖", async () => {
    vi.useFakeTimers();
    try {
      renderWorkbench();

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      const startedSession = makeStandaloneSession({
        sessionId: 777,
        projectId: 1,
        projectName: "redwhisk",
        title: "立即刷出的 TUI 会话",
      });
      listAgentSessionsMock
        .mockResolvedValueOnce({ sessions: [startedSession] })
        .mockResolvedValueOnce({ sessions: [startedSession] });

      // 普通事件先进入 120ms 防抖，不会立即发起请求
      act(() => {
        emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
          projectId: 1,
          sessionId: 101,
          reason: "turn_started",
        });
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

      // 紧接着到达 session_started：取消防抖并立即刷新
      await act(async () => {
        emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
          projectId: 1,
          sessionId: 777,
          reason: "session_started",
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("立即刷出的 TUI 会话")).toBeInTheDocument();

      // 推进 120ms 后原防抖不应重复触发
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("open-agent-session 命中缓存外会话时先完成刷新再切到 sessions，避免闪现空会话页", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-unified-settings")).toBeInTheDocument();
    });

    let resolveRefresh!: (value: { sessions: AgentSessionListItem[] }) => void;
    const pendingRefresh = new Promise<{ sessions: AgentSessionListItem[] }>(
      (resolve) => {
        resolveRefresh = resolve;
      },
    );
    listAgentSessionsMock.mockReturnValueOnce(pendingRefresh);

    act(() => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 606,
      });
    });

    // 刷新未返回前保留当前视图，不提前切到空的 sessions 面板
    expect(screen.getByTestId("mock-unified-settings")).toBeInTheDocument();
    expect(screen.queryByText("SessionPane:empty")).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh({
        sessions: [
          makeStandaloneSession({
            sessionId: 606,
            projectId: 2,
            projectName: "acme-api",
            title: "延迟返回的新 TUI 会话",
          }),
        ],
      });
      await pendingRefresh;
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("mock-unified-settings"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:606:延迟返回的新 TUI 会话",
      );
    });
  });

  it("在工作台宿主内双击左侧独立 Session 改名并按 Enter 调用 updateAgentSessionTitle 并刷新列表，失败时弹出错误提示", async () => {
    const user = userEvent.setup();
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");

    try {
      renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
      });

      updateAgentSessionTitleMock.mockResolvedValueOnce({
        sessionId: 101,
        title: "重命名后的独立会话",
      });
      listAgentSessionsMock.mockResolvedValueOnce({
        sessions: [
          makeStandaloneSession({
            sessionId: 101,
            projectId: 1,
            projectName: "redwhisk",
            title: "重命名后的独立会话",
          }),
          makeAgentSession({
            sessionId: 202,
            projectId: 2,
            projectName: "acme-api",
            issueId: 18,
            issueTitle: "评审 API 变更",
            issueStatus: "review",
            status: "running",
          }),
        ],
      });

      await user.dblClick(
        screen.getByRole("button", { name: /单窗口运行会话/ }),
      );
      const input = await screen.findByRole("textbox", { name: "会话标题" });
      await user.clear(input);
      await user.type(input, "重命名后的独立会话{Enter}");

      await waitFor(() => {
        expect(updateAgentSessionTitleMock).toHaveBeenCalledWith({
          projectId: 1,
          sessionId: 101,
          title: "重命名后的独立会话",
        });
        expect(
          screen.getByRole("button", { name: /重命名后的独立会话/ }),
        ).toBeInTheDocument();
      });

      // 失败路径：updateAgentSessionTitle 抛错时调用 toast.error 提示
      updateAgentSessionTitleMock.mockRejectedValueOnce(
        new Error("重命名接口失败"),
      );
      await user.dblClick(
        screen.getByRole("button", { name: /重命名后的独立会话/ }),
      );
      const retryInput = await screen.findByRole("textbox", {
        name: "会话标题",
      });
      await user.clear(retryInput);
      await user.type(retryInput, "失败后的标题{Enter}");

      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith("重命名接口失败");
      });
    } finally {
      toastErrorSpy.mockRestore();
    }
  });

  it("单项目直挂 IssuesActivity 不传外部 PR 回调；All 态支持跨 Tab Issue↔PR 双向直达与消费返回", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 切到单项目 redwhisk -> Issues：直挂 IssuesActivity 且不传 onOpenChangeRequest
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(screen.getByTestId("mock-issues-activity")).toHaveTextContent(
      "Issues:1:none",
    );
    expect(
      childPropsCapture.issuesActivityProps?.onOpenChangeRequest,
    ).toBeUndefined();

    // 切回 All 态并打开 Pull requests Tab，点击项目 2 关联 Issue 99，同容器切到 Issues Tab 并打开 Issues:2:99（无双层返回栏）
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /^所有项目/ }));
    await user.click(screen.getByRole("tab", { name: /Pull requests/ }));
    await user.click(screen.getByRole("button", { name: "打开关联 Issue 99" }));

    await waitFor(() => {
      expect(screen.getByTestId("mock-issues-activity")).toHaveTextContent(
        "Issues:2:99",
      );
    });
    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 在 All 态下钻 IssuesActivity 中点关联 PR 88，同容器切回 Pull requests Tab 并打开 PR 详情
    await user.click(screen.getByRole("button", { name: "打开关联 PR 88" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-pr-panel")).toHaveTextContent(
        "PRDetail:2:github:88",
      );
    });
    expect(screen.getByRole("tab", { name: /Pull requests/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 返回列表时消费并清除 prsOpenDetail
    await user.click(screen.getByRole("button", { name: "返回 PR 列表" }));
    expect(screen.queryByText(/PRDetail:/)).not.toBeInTheDocument();
  });

  it("点击顶部收起按钮折叠左侧栏并展示展开按钮，点击展开按钮恢复侧栏", async () => {
    const user = userEvent.setup();
    const { container } = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    const workbench = container.querySelector(".sw-workbench");
    expect(workbench).not.toHaveClass("sw-workbench--sidebar-collapsed");

    const collapseBtn = screen.getByRole("button", { name: "收起侧边栏" });
    await user.click(collapseBtn);

    expect(workbench).toHaveClass("sw-workbench--sidebar-collapsed");
    expect(container.querySelector(".sw-sidebar-container")).toHaveAttribute(
      "hidden",
    );

    const expandBtn = screen.getByRole("button", { name: "展开侧边栏" });
    const expandAnchor = expandBtn.closest(".sw-collapsed-expand-anchor");
    expect(expandAnchor).not.toBeNull();
    expect(expandAnchor).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(expandAnchor!)).toBe(false);
    expect(isTauriDragRegionTarget(expandBtn)).toBe(false);

    await user.click(expandBtn);
    expect(workbench).not.toHaveClass("sw-workbench--sidebar-collapsed");
    expect(
      container.querySelector(".sw-sidebar-container"),
    ).not.toHaveAttribute("hidden");
    expect(
      screen.queryByRole("button", { name: "展开侧边栏" }),
    ).not.toBeInTheDocument();
  });

  it("single-window-workbench.css 为顶栏交互控件设置 no-drag 并在折叠态保留红黄绿灯安全区", () => {
    const css = readFileSync(
      resolve(__dirname, "single-window-workbench.css"),
      "utf8",
    );

    expect(css).toContain(".sw-sidebar-chrome");
    expect(css).toContain("padding: 0 8px 0 78px;");
    expect(css).toContain(".sw-collapsed-expand-anchor");
    expect(css).toContain(".sw-workbench--sidebar-collapsed .sw-workspace-bar");
    expect(css).toContain(
      ".sw-workbench--sidebar-collapsed .single-window-draft__topbar",
    );
    expect(css).toContain(
      ".sw-workbench--sidebar-collapsed .session-workspace-tabs__topbar",
    );
    expect(css).toContain(
      ".sw-workbench--sidebar-collapsed .issue-surface-header",
    );
    expect(css).not.toContain(".sw-issues-drill-bar");
    expect(css).not.toContain(".sw-prs-shell");
    expect(css).toContain("padding-left: 112px;");
    expect(css).toContain(".sw-workbench--sidebar-collapsed .settings-menu");
    expect(css).toContain("padding-top: 44px;");
    expect(css).toContain("-webkit-app-region: no-drag;");
    expect(css).toContain(
      ".session-workspace-tabs__topbar .session-workspace-tabs__tab,",
    );
    expect(css).toContain(
      ".session-workspace-tabs__topbar .session-workspace-tabs__closable-tab,",
    );
    expect(css).toContain(
      ".session-workspace-tabs__topbar .session-workspace-tabs__add,",
    );
    expect(css).not.toContain(
      ".session-workspace-tabs__topbar .session-workspace-tabs__list,",
    );
    expect(css).toContain(
      ".session-side-panel__tabs[data-tauri-drag-region] button",
    );
    expect(css).toContain(".sw-notice-bar button");
    expect(css).toContain(".sw-window-drag-strip");
    expect(css).toContain(
      ".sw-workbench--window-fullscreen .sw-collapsed-expand-anchor",
    );
    expect(css).toContain("left: 8px;");
    expect(css).toContain("padding-left: 42px;");
  });

  it("窗口处于原生全屏时给 .sw-workbench 附加 sw-workbench--window-fullscreen，非全屏时不附加", async () => {
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    const nonFullscreen = renderWorkbench();
    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });
    expect(
      nonFullscreen.container.querySelector(".sw-workbench"),
    ).not.toHaveClass("sw-workbench--window-fullscreen");
    nonFullscreen.unmount();

    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    const fullscreen = renderWorkbench();
    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });
    expect(fullscreen.container.querySelector(".sw-workbench")).toHaveClass(
      "sw-workbench--window-fullscreen",
    );
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
  });

  it("非全屏时（useWindowFullscreen 返回 false）侧栏顶部不渲染 .sw-sidebar-brand", async () => {
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    const { container } = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    const chrome = container.querySelector(".sw-sidebar-chrome");
    expect(chrome).not.toBeNull();
    expect(chrome?.querySelector(".sw-sidebar-brand")).toBeNull();
    expect(screen.queryByText("RedWhisk")).not.toBeInTheDocument();
  });

  it("全屏且侧栏展开时（useWindowFullscreen 返回 true）在 .sw-sidebar-chrome 展示方形 logo 与 RedWhisk 名称", async () => {
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    try {
      const { container } = renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
      });

      const chrome = container.querySelector(".sw-sidebar-chrome");
      const brand = chrome?.querySelector(".sw-sidebar-brand") ?? null;
      expect(brand).not.toBeNull();

      const logo = brand?.querySelector("img.sw-sidebar-brand__logo") ?? null;
      expect(logo).not.toBeNull();
      expect(logo).toHaveAttribute("alt", "");
      expect(logo).toHaveAttribute("width", "18");
      expect(logo).toHaveAttribute("height", "18");
      expect(logo).toHaveAttribute("draggable", "false");
      expect(logo).toHaveAttribute(
        "src",
        expect.stringContaining("app-logo.png"),
      );

      const name = brand?.querySelector("span.sw-sidebar-brand__name") ?? null;
      expect(name).toHaveTextContent("RedWhisk");
    } finally {
      windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    }
  });

  it("全屏且点击收起侧栏后，.sw-sidebar-container 带 hidden 且 .sw-collapsed-expand-anchor 仅包含展开按钮而不包含品牌标识", async () => {
    const user = userEvent.setup();
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    try {
      const { container } = renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: "收起侧边栏" }));

      expect(container.querySelector(".sw-sidebar-container")).toHaveAttribute(
        "hidden",
      );

      const expandAnchor = container.querySelector(
        ".sw-collapsed-expand-anchor",
      ) as HTMLElement | null;
      expect(expandAnchor).not.toBeNull();
      const expandButtons = within(expandAnchor as HTMLElement).getAllByRole(
        "button",
      );
      expect(expandButtons).toHaveLength(1);
      expect(expandButtons[0]).toHaveAccessibleName("展开侧边栏");
      expect(expandAnchor?.querySelector(".sw-sidebar-brand")).toBeNull();
      expect(
        within(expandAnchor as HTMLElement).queryByText("RedWhisk"),
      ).toBeNull();
      expect(expandAnchor?.textContent?.trim()).toBe("");
    } finally {
      windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    }
  });

  afterEach(() => {
    clearSessionTerminalPanelsStoreForTest();
  });

  it("agent-session-list-changed 带来 session 关闭/完成迁移或删除时清理其 store 终端状态", async () => {
    const runningLinked = makeAgentSession({
      sessionId: 202,
      projectId: 2,
      projectName: "acme-api",
      issueId: 18,
      issueTitle: "评审 API 变更",
      issueStatus: "review",
      status: "running",
    });
    const standalone = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "单窗口运行会话",
    });
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [standalone, runningLinked],
    });

    setSessionTerminalPanelsState(() => ({
      101: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -11,
        terminals: [
          {
            terminalSessionId: -11,
            name: "shell-101",
            workingDir: "/tmp/redwhisk",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -12,
            name: "Codex · 原始会话",
            workingDir: "/tmp/redwhisk",
            launchCommand: "codex resume c1",
            kind: "original_session",
          },
        ],
      },
      202: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: -21,
        terminals: [
          {
            terminalSessionId: -21,
            name: "shell-202",
            workingDir: "/tmp/acme-api",
            launchCommand: "/bin/zsh",
          },
          {
            terminalSessionId: -22,
            name: "Claude · 原始会话",
            workingDir: "/tmp/acme-api",
            launchCommand: "claude --resume c2",
            kind: "original_session",
          },
        ],
      },
    }));

    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 1. session 202 变为 closed / completed -> 清 shell-202，保留 original_session；
    //    session 101 从全量列表消失（删除）-> 清理全部终端（含 original_session）
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        {
          ...runningLinked,
          status: "closed",
          issueStatus: "completed",
        },
      ],
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 202,
        reason: "session_closed",
      });
    });

    await waitFor(() => {
      expect(getSessionTerminalPanelsState()[101]).toBeUndefined();
      expect(getSessionTerminalPanelsState()[202]).toMatchObject({
        activeTerminalSessionId: -22,
        terminals: [
          {
            terminalSessionId: -22,
            kind: "original_session",
          },
        ],
      });
    });
  });

  it("Draft 卸载后收到 onSubmitError 时在工作台顶部提示并弹出 toast 错误", async () => {
    const user = userEvent.setup();
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    try {
      renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: "新建 Session" }));
      await user.click(screen.getByRole("option", { name: "redwhisk" }));
      await user.click(screen.getByRole("button", { name: "模拟卸载后报错" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "后台启动失败：command not found",
      );
      expect(toastErrorSpy).toHaveBeenCalledWith(
        "后台启动失败：command not found",
      );
    } finally {
      toastErrorSpy.mockRestore();
    }
  });

  it("收到 project-list-changed 去抖刷新列表顺序，卸载清理定时器与订阅，且并发防乱序覆盖", async () => {
    const view = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });
    const initialCalls = listProjectsMock.mock.calls.length;

    // 模拟并发事件去抖：连续发射两次后先 resolve 新顺序 [2, 1]
    const reordered = [
      {
        ...makeSingleWindowProjectItem(2, "acme-api"),
        pinnedAt: 5_000,
      },
      makeSingleWindowProjectItem(1, "redwhisk"),
    ];
    listProjectsMock.mockResolvedValueOnce({ projects: reordered });

    await act(async () => {
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 2,
        reason: "pinned_changed",
      });
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 2,
        reason: "pinned_changed",
      });
    });

    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalledTimes(initialCalls + 1);
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    const scopeList = document.body.querySelector(
      ".sw-popover-list",
    ) as HTMLElement;
    const buttons = within(scopeList).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["acme-api", "redwhisk"]);

    // 卸载前触发一次事件但未等去抖到期即卸载，不应再发起 listProjects
    const callsBeforeUnmount = listProjectsMock.mock.calls.length;
    await act(async () => {
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 1,
        reason: "issue_activity",
      });
    });
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listProjectsMock).toHaveBeenCalledTimes(callsBeforeUnmount);
  });

  it("设置页移除当前单项目后回到 All、清选中会话/Draft/锚定且保留未删项目状态；onProjectUpdated 按优先级保序", async () => {
    const user = userEvent.setup();
    const projectOne = {
      ...makeSingleWindowProjectItem(1, "redwhisk"),
      pinnedAt: 5_000,
      lastIssueActivityAt: 1_000,
      createdAt: 100,
    };
    const projectTwo = {
      ...makeSingleWindowProjectItem(2, "acme-api"),
      pinnedAt: null,
      lastIssueActivityAt: 3_000,
      createdAt: 200,
    };
    const projectThree = {
      ...makeSingleWindowProjectItem(3, "zeta-app"),
      pinnedAt: null,
      lastIssueActivityAt: 1_500,
      createdAt: 300,
    };
    listProjectsMock.mockResolvedValueOnce({
      projects: [projectOne, projectTwo, projectThree],
    });

    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 1) 通过 onProjectUpdated 更新未置顶且活动更旧的 project 3，仍保持第 3 位（不强行顶到首位）
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).not.toBeNull();
    });
    const onProjectUpdated = childPropsCapture.unifiedSettingsProps
      ?.onProjectUpdated as ((project: unknown) => void) | undefined;
    expect(onProjectUpdated).toBeTypeOf("function");

    await act(async () => {
      onProjectUpdated?.({
        id: 3,
        name: "zeta-app-edited",
        path: "/tmp/zeta-app",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "Opened just now",
        status: "available",
        hasOpenWindow: false,
        hiddenInAll: false,
        pinnedAt: null,
        lastIssueActivityAt: 1_500,
        createdAt: 300,
        codeWorkspaces: [],
      });
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    const listBeforeRemove = document.body.querySelector(
      ".sw-popover-list",
    ) as HTMLElement;
    expect(
      within(listBeforeRemove)
        .getAllByRole("button")
        .map((btn) => btn.textContent),
    ).toEqual(["redwhisk", "acme-api", "zeta-app-edited"]);

    // 2) 选中项目 2、选中项目 2 的会话并打开项目 2 的 Draft，随后从设置页触发 onProjectRemoved(2)
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:202:",
    );

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:acme-api",
    );

    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(
        childPropsCapture.unifiedSettingsProps?.onProjectRemoved,
      ).toBeTypeOf("function");
    });
    const onProjectRemoved = childPropsCapture.unifiedSettingsProps
      ?.onProjectRemoved as (projectId: number) => void;

    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "单窗口运行会话",
        }),
      ],
    });

    await act(async () => {
      onProjectRemoved(2);
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^所有项目$/ }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mock-sessions-pane")).not.toBeInTheDocument();

    // 工作区回到未锚定引导态（因 anchoredProject=2 已被清为 null）
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByText("选择一个项目以继续")).toBeInTheDocument();

    // 3) 隔离反例：选中项目 1、选中会话 101 时移除未选中的项目 3，不应清空项目 1 的范围/会话/锚定
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("tab", { name: /运行中/ }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "设置" }));

    const onProjectRemovedAgain = childPropsCapture.unifiedSettingsProps
      ?.onProjectRemoved as (projectId: number) => void;
    await act(async () => {
      onProjectRemovedAgain(3);
    });

    expect(
      screen.getByRole("button", { name: "redwhisk (切换项目范围)" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:",
    );
  });

  it("工作台加载项目后调用 getProjectIcon 并将命中的仓库图标与回退 Monogram 渲染到侧栏 SessionCard", async () => {
    const user = userEvent.setup();
    const iconUri = "data:image/png;base64,WORKBENCH_ICON";
    getProjectIconMock.mockImplementation(async ({ projectId }) => ({
      projectId,
      dataUri: projectId === 1 ? iconUri : null,
    }));

    renderWorkbench();

    const runningCard = await screen.findByRole("button", {
      name: /单窗口运行会话/,
    });
    await waitFor(() => {
      const iconWrapper = within(runningCard).getByTestId(
        "session-project-icon",
      );
      expect(iconWrapper.querySelector("img")).toHaveAttribute("src", iconUri);
    });

    expect(getProjectIconMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(getProjectIconMock).toHaveBeenCalledWith({ projectId: 2 });

    await user.click(screen.getByRole("tab", { name: /Review/ }));
    const reviewCard = await screen.findByRole("button", {
      name: /评审 API 变更/,
    });
    expect(
      within(reviewCard).getByTestId("session-project-monogram"),
    ).toHaveTextContent("AA");
  });

  it("onLinkedIssueDeleted 仅在 issuePageStateCache 命中同一 issueId 时清理缓存，避免切回 Issues 后从缓存复活", async () => {
    renderWorkbench();

    await waitFor(() => {
      expect(childPropsCapture.sessionsPaneProps).not.toBeNull();
    });
    const onLinkedIssueDeleted = childPropsCapture.sessionsPaneProps
      ?.onLinkedIssueDeleted as
      | ((projectId: number, issueId: number) => void)
      | undefined;
    expect(onLinkedIssueDeleted).toBeTypeOf("function");

    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: { title: "Cached", description: "", attachments: [], labelIds: [] },
      previousSelectedIssueId: null,
      selectedIssueId: 18,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    // 其他 issueId 不得误清缓存
    onLinkedIssueDeleted?.(2, 999);
    expect(issuePageStateCache.has(2)).toBe(true);

    // 命中同一 selectedIssueId 时清理缓存
    onLinkedIssueDeleted?.(2, 18);
    expect(issuePageStateCache.has(2)).toBe(false);
  });

  it("All 态首次进入工作区选择项目并切到终端后，切到跨项目 Session 不切换工作区项目且不加载对方终端", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 进入工作区选择项目 1 并切到「终端」Tab
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByText("选择一个项目以继续")).toBeInTheDocument();
    await user.click(
      within(
        screen.getByRole("region", { name: "选择一个项目以继续" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
    await user.click(screen.getByRole("button", { name: "终端" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity")).toBeVisible();
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:1",
      );
    });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });

    // All 态下点击项目 2 的 Session 202
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:202:评审 API 变更",
    );

    // 侧栏工作区按钮 title 与终端调用不得切换到项目 2
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalledWith({
      projectId: 2,
    });

    // 切回工作区仍保持 Terminals:1 与顶栏 redwhisk
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity")).toBeVisible();
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:1",
      );
    });
    expect(
      screen.getByRole("combobox", { name: "切换工作区项目" }),
    ).toHaveTextContent("redwhisk");
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalledWith({
      projectId: 2,
    });

    // 设置页 activeProject 仍为项目 1
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeProject: expect.objectContaining({ id: 1, name: "redwhisk" }),
      });
    });
  });

  it("未锁定时点击 Session 101->202 跟随切换工作区项目；首次进入工作区锁定后不再随 Session 切换", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 未锁定状态下连续点击不同项目 Session，工作区项目跟随最新 Session
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );

    // 首次进入工作区，锁定当前兜底项目 2 (acme-api)
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });

    // 再切回项目 1 的 Session 101，工作区项目保持锁定在项目 2
    await user.click(screen.getByRole("tab", { name: /运行中/ }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
  });

  it("空态首次点击工作区停留在引导页时不加锁，回到会话点击 Session 后再进工作区仍能兜底锚定", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 空态进入工作区展示引导页（此时 projectId === null，不得加锁）
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByText("选择一个项目以继续")).toBeInTheDocument();

    // 回到会话点击项目 2 的 Session 202，仍能兜底锚定项目 2
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );

    // 再次进入工作区直接挂载 Code:2 并完成锁定
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });

    // 锁定后再点项目 1 Session 101 不再切换工作区项目
    await user.click(screen.getByRole("tab", { name: /运行中/ }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );
  });

  it("未锁定时 openSessionById、新建 Draft、Draft 首条发送与会话跳转 Issue 均跟随更新工作区项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 1) openSessionById (OPEN_AGENT_SESSION_EVENT) -> 项目 2
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 202,
      });
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
        "title",
        "工作区 · acme-api",
      );
    });

    // 2) handleStartDraft -> 项目 1
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 3) handleDraftSessionCreated -> 项目 2
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 999,
          projectId: 2,
          projectName: "acme-api",
          title: "新建的项目二会话",
        }),
      ],
    });
    await user.click(screen.getByRole("button", { name: "模拟首条发送" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:999:新建的项目二会话",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );

    // 4) handleOpenIssueFromSession -> 切回项目 1 后再经会话跳转项目 2 Issue
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: 101,
      });
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
        "title",
        "工作区 · redwhisk",
      );
    });
    const onOpenIssue = childPropsCapture.sessionsPaneProps?.onOpenIssue as
      | ((req: {
          issueId: number;
          projectId: number;
          sessionId?: number;
        }) => void)
      | undefined;
    expect(onOpenIssue).toBeTypeOf("function");
    await act(async () => {
      onOpenIssue?.({ issueId: 18, projectId: 2, sessionId: 202 });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-issues-activity")).toHaveTextContent(
        "Issues:2:18",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );
  });

  it("未锁定时 handleDraftSessionCreated 目标项目不同于当前锚定项目会跟随切换工作区项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 进入项目 1 (redwhisk) Draft，使未锁定锚定项目为 1
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
    );
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    const onSessionCreated = childPropsCapture.draftViewProps
      ?.onSessionCreated as
      | ((sessionId: number, projectId: number) => void | Promise<void>)
      | undefined;
    expect(onSessionCreated).toBeTypeOf("function");

    // 隔离调用 handleDraftSessionCreated(999, 2)（目标项目 2 !== 当前锚定项目 1）
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 999,
          projectId: 2,
          projectName: "acme-api",
          title: "新建的项目二会话",
        }),
      ],
    });
    await act(async () => {
      await onSessionCreated?.(999, 2);
    });

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:999:新建的项目二会话",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );

    // 首次进入工作区验证落到项目 2 (Code:2)
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });
  });

  it("工作区锁定到项目 1 后，点击跨项目会话、openSessionById、新建 Draft、Draft 首条发送及会话跳转 Issue 均不切换工作区项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 通过引导页锁定工作区到项目 1 (redwhisk)
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择一个项目以继续" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 1) handleSelectSession：点击项目 2 会话 202
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 2) openSessionById：通过 OPEN_AGENT_SESSION_EVENT 打开项目 2 会话 202
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 202,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:202:评审 API 变更",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 3) handleStartDraft：在 All 态下新建项目 2 Draft
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:acme-api",
    );
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 4) handleDraftSessionCreated：在项目 2 Draft 发送首条消息创建会话 999
    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 999,
          projectId: 2,
          projectName: "acme-api",
          title: "新建的项目二会话",
        }),
      ],
    });
    await user.click(screen.getByRole("button", { name: "模拟首条发送" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:999:新建的项目二会话",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 5) handleOpenIssueFromSession：从会话跳转项目 2 Issue
    const onOpenIssue = childPropsCapture.sessionsPaneProps?.onOpenIssue as
      | ((req: {
          issueId: number;
          projectId: number;
          sessionId?: number;
        }) => void)
      | undefined;
    await act(async () => {
      onOpenIssue?.({ issueId: 18, projectId: 2, sessionId: 202 });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-issues-activity")).toHaveTextContent(
        "Issues:2:18",
      );
    });
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    // 切回工作区仍挂载 Code:1
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1",
    );
  });

  it("左侧切换单项目会更新并锁定工作区项目，切回所有项目保持原锚定与锁定状态", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 未锁定时点击 Session 101 后，切「所有项目」再点 Session 202 仍可跟随（scope === "all" 不加锁也不清锚定）
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(
      within(
        document.body.querySelector(".sw-popover") as HTMLElement,
      ).getByRole("button", { name: "所有项目" }),
    );
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · acme-api",
    );

    // 切单项目 redwhisk -> 更新并锁定为项目 1
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 在单项目 1 范围下，工作区顶栏切换为项目 2，点击项目 1 的 Session 101 仍保持工作区与设置项目为 2；
    // 随后在左侧重选单项目 redwhisk 应重新同步并锁定到项目 1
    await selectShadcnOption(user, screen, "切换工作区项目", "acme-api");
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
    await user.click(screen.getByRole("tab", { name: /运行中/ }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
        activeProject: expect.objectContaining({ id: 2, name: "acme-api" }),
      });
    });
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
    await user.click(
      screen.getByRole("button", { name: "redwhisk (切换项目范围)" }),
    );
    await user.click(
      within(
        document.body.querySelector(".sw-popover") as HTMLElement,
      ).getByRole("button", { name: "redwhisk" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 从单项目切回「所有项目」：保留项目 1 锚定与锁定状态，点击项目 2 会话不切换
    await user.click(
      screen.getByRole("button", { name: "redwhisk (切换项目范围)" }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );
    await user.click(screen.getByRole("tab", { name: /Review/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );
  });

  it("引导页、工作区顶栏项目 Select 与 Cmd+K 快速跳转均会更新并锁定工作区项目", async () => {
    const user = userEvent.setup();
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "platform",
    );
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });

    try {
      renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
      });

      // 1) 引导页选择项目 1 并锁定
      await user.click(screen.getByRole("button", { name: "工作区" }));
      await user.click(
        within(
          screen.getByRole("region", { name: "选择一个项目以继续" }),
        ).getByRole("button", { name: /redwhisk/ }),
      );
      await waitFor(() => {
        expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
          "Code:1",
        );
      });
      await user.click(screen.getByRole("tab", { name: /Review/ }));
      await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
      expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
        "title",
        "工作区 · redwhisk",
      );

      // 2) 工作区顶栏 Select 切到项目 2 并锁定
      await user.click(screen.getByRole("button", { name: "工作区" }));
      await selectShadcnOption(user, screen, "切换工作区项目", "acme-api");
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
      await user.click(screen.getByRole("tab", { name: /运行中/ }));
      await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
      expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
        "title",
        "工作区 · acme-api",
      );

      // 3) Cmd+K 快速跳转切回项目 1 并锁定
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      await user.click(
        await screen.findByRole("button", { name: "redwhisk · 代码" }),
      );
      await waitFor(() => {
        expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
          "Code:1",
        );
      });
      await user.click(screen.getByRole("tab", { name: /Review/ }));
      await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
      expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
        "title",
        "工作区 · redwhisk",
      );
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(
          window.navigator,
          "platform",
          originalPlatformDescriptor,
        );
      }
    }
  });

  it("移除已锁定的工作区项目后清空并解锁，点击其他项目会话可再次兜底锚定", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 锁定工作区项目 2 (acme-api)
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择一个项目以继续" }),
      ).getByRole("button", { name: /acme-api/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });

    // 从设置页触发移除项目 2
    await user.click(screen.getByRole("button", { name: "设置" }));
    await waitFor(() => {
      expect(
        childPropsCapture.unifiedSettingsProps?.onProjectRemoved,
      ).toBeTypeOf("function");
    });
    const onProjectRemoved = childPropsCapture.unifiedSettingsProps
      ?.onProjectRemoved as (projectId: number) => void;
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "单窗口运行会话",
        }),
      ],
    });
    await act(async () => {
      onProjectRemoved(2);
    });

    // 工作区回到引导页且已解锁
    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByText("选择一个项目以继续")).toBeInTheDocument();

    // 点击项目 1 的 Session 101 可再次兜底锚定并在进入工作区后挂载 Code:1
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
  });

  it("工作区空态创建项目时自动锚定并锁定到新项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    openDialogMock.mockResolvedValueOnce("/tmp/gamma-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce({
      repoPath: "/tmp/gamma-repo",
      suggestedName: "gamma-repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    });
    createProjectMock.mockResolvedValueOnce({
      id: 3,
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "添加项目…" }));

    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    await user.click(within(dialog).getByRole("button", { name: "下一步" }));
    await user.click(within(dialog).getByRole("button", { name: "创建项目" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "新建项目" }),
      ).not.toBeInTheDocument();
    });

    // 锚定到新创建的项目 3 且已锁定，点击其他项目会话不切换
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:3",
      );
    });
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · gamma-repo",
    );
  });

  it("已有锚定项目时创建新项目不抢占原工作区项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });

    // 先通过进入工作区选择项目 1 (redwhisk)
    await user.click(screen.getByRole("button", { name: "工作区" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择一个项目以继续" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    openDialogMock.mockResolvedValueOnce("/tmp/gamma-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce({
      repoPath: "/tmp/gamma-repo",
      suggestedName: "gamma-repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    });
    createProjectMock.mockResolvedValueOnce({
      id: 3,
      name: "gamma-repo",
      repoPath: "/tmp/gamma-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      codeWorkspaces: [],
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "添加项目…" }));

    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    await user.click(within(dialog).getByRole("button", { name: "下一步" }));
    await user.click(within(dialog).getByRole("button", { name: "创建项目" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "新建项目" }),
      ).not.toBeInTheDocument();
    });

    // 仍停留在项目 1 (Code:1)，未被新建项目 3 抢占
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1",
    );
    expect(
      screen.getByRole("combobox", { name: "切换工作区项目" }),
    ).toHaveTextContent("redwhisk");
  });

  it("工作区 changes Tab 下触发 onOpenAgentSession 打开不在初始 allSessions 中的新会话时，刷新列表并切至 sessions 选中该会话", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("单窗口运行会话")).toBeInTheDocument();
    });
    const initialListCalls = listAgentSessionsMock.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "工作区" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择一个项目以继续" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    await user.click(screen.getByRole("button", { name: "分支" }));
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toHaveTextContent("Changes:1");

    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "单窗口运行会话",
        }),
        makeAgentSession({
          sessionId: 202,
          projectId: 2,
          projectName: "acme-api",
          issueId: 18,
          issueTitle: "评审 API 变更",
          issueStatus: "review",
          status: "running",
        }),
        makeStandaloneSession({
          sessionId: 909,
          projectId: 1,
          projectName: "redwhisk",
          title: "冲突解决新会话",
        }),
      ],
    });

    await user.click(screen.getByRole("button", { name: "打开冲突修复会话" }));

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(initialListCalls + 1);
      expect(listAgentSessionsMock).toHaveBeenLastCalledWith(null);
      expect(
        screen.queryByTestId("mock-changes-activity"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:909:冲突解决新会话",
      );
    });
  });
});
