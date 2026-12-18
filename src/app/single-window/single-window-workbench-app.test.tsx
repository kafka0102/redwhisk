import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isPermissionGranted,
  removeActive,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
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
import { openShadcnSelect } from "../../test/select-helpers";

import {
  listAgentSessions,
  readAgentTimeline,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { AGENT_SESSION_STREAM_EVENT } from "../../features/agents/message-stream/agent-stream-events";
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
import { INITIAL_LANE_TOTALS } from "../../features/issues/issue-lane-helpers";
import {
  createProject,
  getProjectIcon,
  initializeLocalData,
  listProjects,
  validateProjectRepoPath,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { playNotificationSound } from "../../shared/audio/notification-sound";
import { I18nProvider } from "../../shared/i18n/i18n";
import { NOTIFICATION_REMINDER_STORAGE_KEY } from "../../shared/i18n/i18n-constants";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  expectAlertDialog,
  expectNoAlertDialog,
} from "../../test/alert-dialog-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

function makeGammaProjectRecord() {
  return {
    id: 3,
    name: "gamma-repo",
    repoPath: "/tmp/gamma-repo",
    worktreeLocation: "repo_sibling" as const,
    worktreeSetupCommand: "",
    completionAction: "merge_to_base" as const,
    prTarget: "issue_base" as const,
    prDraft: false,
    confirmCompletionAction: false,
    createdAt: 1_700_000_000_000,
    lastOpenedAt: 1_700_000_000_000,
    hiddenInAll: false,
    pinnedAt: null,
    lastIssueActivityAt: null,
    defaultWorkflowId: null,
    codeWorkspaces: [],
  };
}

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

const windowMocks = vi.hoisted(() => ({
  isFocused: vi.fn().mockResolvedValue(false),
  requestUserAttention: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => windowFullscreenMocks.useWindowFullscreen(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: windowMocks.isFocused,
    requestUserAttention: windowMocks.requestUserAttention,
  }),
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(),
  removeActive: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));

vi.mock("../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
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
  readAgentTimeline: vi.fn(),
  setAgentSessionAttention: vi.fn().mockResolvedValue({
    sessionId: 0,
    attention: "none",
  }),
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
        UnifiedSettings:{String(props.activeSection ?? "general")}
      </div>
    );
  },
}));

vi.mock("../../features/studio/studio-activity", () => ({
  StudioActivity: (props: Record<string, unknown>) => (
    <div data-testid="mock-studio-activity">
      Studio:{String(props.activeSection ?? "agents")}
    </div>
  ),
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
  CodeActivity: ({
    projectId,
    branchPrefix,
    branchPrefixDotColor,
    onBackToProjectList,
    sourceFileOpenRequest,
  }: {
    projectId: number;
    branchPrefix?: string;
    branchPrefixDotColor?: string;
    onBackToProjectList?: () => void;
    sourceFileOpenRequest?: {
      filePath: string;
      requestId: number;
      workspacePath: string;
    } | null;
  }) => (
    <div data-testid="mock-code-activity">
      <span>Code:{projectId}</span>
      {branchPrefix ? (
        <span
          data-testid="mock-code-branch-prefix"
          data-dot-color={branchPrefixDotColor ?? ""}
        >
          {branchPrefix}
        </span>
      ) : null}
      {sourceFileOpenRequest ? (
        <span data-testid="mock-code-source-request">
          {sourceFileOpenRequest.workspacePath}:{sourceFileOpenRequest.filePath}
          :{sourceFileOpenRequest.requestId}
        </span>
      ) : null}
      {onBackToProjectList ? (
        <button type="button" onClick={onBackToProjectList}>
          返回
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({
    projectId,
    branchPrefix,
    branchPrefixDotColor,
    onBackToProjectList,
    onOpenAgentSession,
    onOpenChangedSourceFile,
  }: {
    projectId: number;
    branchPrefix?: string;
    branchPrefixDotColor?: string;
    onBackToProjectList?: () => void;
    onOpenAgentSession?: (sessionId: number, projectId: number) => void;
    onOpenChangedSourceFile?: (request: {
      filePath: string;
      workspacePath: string;
    }) => void;
  }) => (
    <div data-testid="mock-changes-activity">
      <span>Changes:{projectId}</span>
      {branchPrefix ? (
        <span
          data-testid="mock-changes-branch-prefix"
          data-dot-color={branchPrefixDotColor ?? ""}
        >
          {branchPrefix}
        </span>
      ) : null}
      {onBackToProjectList ? (
        <button type="button" onClick={onBackToProjectList}>
          返回
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => onOpenAgentSession?.(909, projectId)}
      >
        打开冲突修复会话
      </button>
      <button
        type="button"
        onClick={() =>
          onOpenChangedSourceFile?.({
            filePath: "src/app.ts",
            workspacePath: "/tmp/acme-api",
          })
        }
      >
        打开变更源文件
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
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const updateAgentSessionTitleMock = vi.mocked(updateAgentSessionTitle);
const isPermissionGrantedMock = vi.mocked(isPermissionGranted);
const removeActiveMock = vi.mocked(removeActive);
const requestPermissionMock = vi.mocked(requestPermission);
const sendNotificationMock = vi.mocked(sendNotification);
const playNotificationSoundMock = vi.mocked(playNotificationSound);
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
      <SingleWindowWorkbenchApp />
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

async function waitForWorkbenchReady() {
  await screen.findByRole("region", { name: "全局 Issues 看板" });
}

async function openSessionsView(
  user: ReturnType<typeof userEvent.setup>,
  expectedSessionTitle = "单窗口运行会话",
) {
  await waitForWorkbenchReady();
  await user.click(screen.getByRole("button", { name: "执行" }));
  await screen.findByText(expectedSessionTitle);
}

describe("SingleWindowWorkbenchApp", () => {
  beforeEach(() => {
    window.localStorage.removeItem(NOTIFICATION_REMINDER_STORAGE_KEY);
    clearSessionTerminalPanelsStoreForTest();
    resetIssuePageStateCacheForTests();
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    windowMocks.isFocused.mockReset().mockResolvedValue(false);
    windowMocks.requestUserAttention.mockReset().mockResolvedValue(undefined);
    isPermissionGrantedMock.mockReset().mockResolvedValue(true);
    removeActiveMock.mockReset().mockResolvedValue(undefined);
    requestPermissionMock.mockReset().mockResolvedValue("granted");
    sendNotificationMock.mockReset();
    playNotificationSoundMock.mockReset();
    readAgentTimelineMock.mockReset().mockResolvedValue({
      items: [],
      effort: null,
      model: null,
    });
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
          isTurnRunning: true,
        }),
        makeAgentSession({
          sessionId: 202,
          projectId: 2,
          projectName: "acme-api",
          issueId: 18,
          issueTitle: "评审 API 变更",
          issueStatus: "review",
          attention: "requested",
          status: "running",
        }),
      ],
    });
    updateAgentSessionTitleMock.mockReset();
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
    listIssuesMock
      .mockReset()
      .mockResolvedValue({ issues: [], statusTotals: INITIAL_LANE_TOTALS });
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
    });
    await openSessionsView(user);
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
    ).toHaveLength(2);

    // 未发消息点击左侧已有 Session，清除 Draft 不污染列表
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:单窗口运行会话",
    );

    // 切单项目过滤到 redwhisk，并验证 Review 计数归 0
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    expect(
      await screen.findByRole("option", { name: "待确认(0)" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");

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
          isTurnRunning: true,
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

    await openSessionsView(user);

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
      expect(
        screen.getByRole("combobox", { name: "会话状态筛选" }),
      ).toHaveTextContent(/全部/);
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
      expect(screen.getByRole("button", { name: /^已完成/ })).toHaveAttribute(
        "aria-expanded",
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

    const alertDialog = await expectAlertDialog(
      "未找到会话 #404，可能已被删除。",
      { type: "error", acknowledgeLabel: "确定" },
    );
    expect(document.querySelector(".sw-notice-bar")).toBeNull();
    await user.click(within(alertDialog).getByRole("button", { name: "确定" }));
    expectNoAlertDialog();
  });

  it("停留在 settings 或 Draft 态时收到 open-agent-session 自动切回 sessions、清除 Draft 并选中目标会话", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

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

  it("从 Draft、Issues 与 PRs 触发深链直达工作室或设置对应分区，主导航工作室直达 Studio，底部设置打开 general", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);

    // Draft -> Studio agents
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "打开 Agents 设置" }));
    expect(await screen.findByTestId("mock-studio-activity")).toHaveTextContent(
      "Studio:agents",
    );
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    // 底部设置按钮回到 general
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toHaveTextContent("UnifiedSettings:general");
    // 主导航点击工作室切换至 StudioActivity
    await user.click(screen.getByRole("button", { name: "工作室" }));
    expect(
      await screen.findByTestId("mock-studio-activity"),
    ).toBeInTheDocument();
    // 切换单项目范围 redwhisk 后触发 Issues -> Studio labels
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: "打开标签设置" }));
    expect(await screen.findByTestId("mock-studio-activity")).toHaveTextContent(
      "Studio:labels",
    );

    // Issues -> project-issues
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(
      screen.getByRole("button", { name: "打开项目 Issues 设置" }),
    );
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toHaveTextContent("UnifiedSettings:project-issues");

    // All 态 PR 图标入口 -> project-issues
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
    expect(await screen.findByTestId("mock-pr-panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开 PR 项目设置" }));
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toHaveTextContent("UnifiedSettings:project-issues");
  });

  it("冷启动经 All 选中单项目同步 workspaceProjectId，并支持添加项目复用 CreateProjectDialog", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 冷启动 workspaceProjectId 为 null，经 All 下拉选单项目 acme-api
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));

    // 直接切代码视图应直接挂载 Code:2，而不出现未选项目引导
    await user.click(screen.getByRole("button", { name: "代码" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });
    expect(screen.queryByText("选择项目以查看代码")).not.toBeInTheDocument();

    // 经项目选择器点击「添加项目…」复用 CreateProjectDialog 完成创建并加入列表
    openDialogMock.mockResolvedValueOnce("/tmp/gamma-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce({
      repoPath: "/tmp/gamma-repo",
      suggestedName: "gamma-repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    });
    createProjectMock.mockResolvedValueOnce(makeGammaProjectRecord());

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

  it("点击设置渲染 UnifiedSettingsActivity 并透传 projects 与 activeProject，不再透传 runningWindowMode", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);

    // 仅选中会话不修改局部记忆，随后选中单项目才把 activeProject 传为项目 1
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "设置" }));

    await waitFor(() => {
      expect(screen.getByTestId("mock-unified-settings")).toHaveTextContent(
        "UnifiedSettings:general",
      );
    });
    expect(childPropsCapture.unifiedSettingsProps).toMatchObject({
      activeProject: expect.objectContaining({ id: 1, name: "redwhisk" }),
      projects: expect.arrayContaining([
        expect.objectContaining({ id: 1 }),
        expect.objectContaining({ id: 2 }),
      ]),
    });
    expect(childPropsCapture.unifiedSettingsProps).not.toHaveProperty(
      "runningWindowMode",
    );
  });

  it("冷启动无记忆项目时点击代码/Issues/PRs 仅展示引导或聚合且绝不调用 ensureProjectTerminals，选定后按需挂载", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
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

    // All 态冷启动在 Issues 内点击 PR 图标入口直接渲染跨项目 PR 列表，不展示项目引导也不加载终端
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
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

    // 切到代码视图不触发终端加载；点终端后才加载
    await user.click(screen.getByRole("button", { name: "代码" }));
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
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
    });
    await openSessionsView(user);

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
      fireEvent.click(screen.getByRole("button", { name: "执行" }));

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

    await waitForWorkbenchReady();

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

      await openSessionsView(user);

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

    await waitForWorkbenchReady();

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

    // 切回 All 态并打开 PR 列表，点击项目 2 关联 Issue 99，切到 Issues:2:99（无双层返回栏）
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /^所有项目/ }));
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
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
    expect(screen.queryByRole("tab", { name: /^Issues/ })).toBeNull();

    // 在 All 态下钻 IssuesActivity 中点关联 PR 88，切回 PR 详情
    await user.click(screen.getByRole("button", { name: "打开关联 PR 88" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-pr-panel")).toHaveTextContent(
        "PRDetail:2:github:88",
      );
    });
    expect(screen.queryByRole("tab", { name: /Pull requests/ })).toBeNull();

    // 返回列表时消费并清除 prsOpenDetail
    await user.click(screen.getByRole("button", { name: "返回 PR 列表" }));
    expect(screen.queryByText(/PRDetail:/)).not.toBeInTheDocument();
  });

  it("点击顶部收起按钮折叠左侧栏并展示展开按钮，点击展开按钮恢复侧栏，且 Cmd+B 仅在 sessions 视图生效", async () => {
    const user = userEvent.setup();
    const { container } = renderWorkbench();

    await waitForWorkbenchReady();

    // 隔离反例：非 sessions 视图（如 issues）按 Cmd+B 不折叠侧栏
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    const workbench = container.querySelector(".sw-workbench");
    expect(workbench).not.toHaveClass("sw-workbench--sidebar-collapsed");

    await openSessionsView(user);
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

  it("single-window-workbench.css 为顶栏交互控件设置 no-drag 并在折叠态对齐 Session 顶栏展开区", () => {
    const css = readFileSync(
      resolve(__dirname, "single-window-workbench.css"),
      "utf8",
    );

    expect(css).toContain(".workbench__header.sw-header");
    expect(css).toContain("padding: 4px 12px 4px 92px;");
    expect(css).toContain(
      ".sw-workbench--window-fullscreen .workbench__header.sw-header",
    );
    expect(css).toContain("padding-left: 12px;");
    expect(css).toContain(".sw-collapsed-expand-anchor");
    expect(css).not.toContain(".sw-sidebar-chrome");
    expect(css).not.toContain(".sw-workspace-bar");
    expect(css).toContain(
      ".sw-workbench--sidebar-collapsed .single-window-draft__topbar",
    );
    expect(css).toContain(
      ".sw-workbench--sidebar-collapsed .session-workspace-tabs__topbar",
    );
    expect(css).not.toContain(".sw-issues-drill-bar");
    expect(css).not.toContain(".sw-prs-shell");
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
    expect(css).not.toContain(".sw-notice-bar");
    expect(css).toContain(".sw-window-drag-strip");
    expect(css).toContain("left: 8px;");
    expect(css).toContain("padding-left: 42px;");
  });

  it("窗口处于原生全屏时给 .sw-workbench 附加 sw-workbench--window-fullscreen，非全屏时不附加", async () => {
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    const nonFullscreen = renderWorkbench();
    await waitForWorkbenchReady();
    expect(
      nonFullscreen.container.querySelector(".sw-workbench"),
    ).not.toHaveClass("sw-workbench--window-fullscreen");
    nonFullscreen.unmount();

    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    const fullscreen = renderWorkbench();
    await waitForWorkbenchReady();
    expect(fullscreen.container.querySelector(".sw-workbench")).toHaveClass(
      "sw-workbench--window-fullscreen",
    );
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
  });

  it("非全屏与全屏时均只在统一顶栏渲染 20px app-logo，且侧栏不再渲染 .sw-sidebar-chrome 或 .sw-sidebar-brand", async () => {
    const user = userEvent.setup();
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    const nonFullscreen = renderWorkbench();
    await openSessionsView(user);

    expect(
      nonFullscreen.container.querySelector(".sw-sidebar-chrome"),
    ).toBeNull();
    expect(
      nonFullscreen.container.querySelector(".sw-sidebar-brand"),
    ).toBeNull();
    const logo = nonFullscreen.container.querySelector(
      ".sw-header .sw-header-brand__logo",
    );
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute("width", "20");
    expect(logo).toHaveAttribute("height", "20");
    expect(logo).toHaveAttribute(
      "src",
      expect.stringContaining("app-logo.png"),
    );
    nonFullscreen.unmount();

    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    try {
      const fullscreen = renderWorkbench();
      await waitForWorkbenchReady();
      expect(
        fullscreen.container.querySelector(".sw-header .sw-header-brand__logo"),
      ).toHaveAttribute("src", expect.stringContaining("app-logo.png"));
      expect(
        fullscreen.container.querySelector(".sw-sidebar-chrome"),
      ).toBeNull();
    } finally {
      windowFullscreenMocks.useWindowFullscreen.mockReturnValue(false);
    }
  });

  it("全屏且切至 sessions 后点击收起侧栏，.sw-sidebar-container 带 hidden 且 .sw-collapsed-expand-anchor 仅包含展开按钮", async () => {
    const user = userEvent.setup();
    windowFullscreenMocks.useWindowFullscreen.mockReturnValue(true);
    try {
      const { container } = renderWorkbench();

      await openSessionsView(user);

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

    await waitForWorkbenchReady();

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

      await openSessionsView(user);

      await user.click(screen.getByRole("button", { name: "新建 Session" }));
      await user.click(screen.getByRole("option", { name: "redwhisk" }));
      await user.click(screen.getByRole("button", { name: "模拟卸载后报错" }));

      const alertDialog = await expectAlertDialog(
        "后台启动失败：command not found",
        { type: "error", acknowledgeLabel: "确定" },
      );
      expect(document.querySelector(".sw-notice-bar")).toBeNull();
      expect(toastErrorSpy).not.toHaveBeenCalled();

      await user.click(
        within(alertDialog).getByRole("button", { name: "确定" }),
      );
      expectNoAlertDialog();
    } finally {
      toastErrorSpy.mockRestore();
    }
  });

  it("收到 project-list-changed 去抖刷新列表顺序，卸载清理定时器与订阅，且并发防乱序覆盖", async () => {
    const view = renderWorkbench();

    await waitForWorkbenchReady();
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

  it("设置页移除当前单项目后回到 All、清选中会话/Draft/局部记忆且保留未删项目状态；onProjectUpdated 按优先级保序", async () => {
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

    await openSessionsView(user);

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

    // 2) 选中项目 2、切到会话并选中项目 2 的会话及 Draft，随后从设置页触发 onProjectRemoved(2)
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /待确认/ }));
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
          isTurnRunning: true,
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

    // 代码视图回到未选项目引导态（因 workspaceProjectId=2 已被清为 null）
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();

    // 3) 隔离反例：选中项目 1、选中会话 101 时移除未选中的项目 3，不应清空项目 1 的范围/会话/局部记忆
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /运行中/ }));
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

  it("工作台侧栏渲染三行执行卡片（类型图标、状态点与 Agent 品牌 SVG）并去除项目圆点与 Monogram", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);
    const runningCard = await screen.findByRole("button", {
      name: /单窗口运行会话/,
    });
    expect(runningCard.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(runningCard.querySelector(".exec-dot--running")).not.toBeNull();
    expect(runningCard.querySelector(".agent-brand-ico img")).not.toBeNull();
    expect(
      within(runningCard).queryByTestId("session-project-icon"),
    ).toBeNull();
    expect(
      within(runningCard).queryByTestId("session-project-monogram"),
    ).toBeNull();

    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /待确认/ }));
    const reviewCard = await screen.findByRole("button", {
      name: /评审 API 变更/,
    });
    expect(reviewCard.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(reviewCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(
      within(reviewCard).getByTestId("session-project-name"),
    ).toHaveTextContent("acme-api");
  });

  it("onLinkedIssueDeleted 仅在 issuePageStateCache 命中同一 issueId 时清理缓存，避免切回 Issues 后从缓存复活", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);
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

  it("All 态首次进入代码选择项目后切到终端保持 0 活跃空态；激活单项目终端后切到跨项目 Session 不切换局部记忆且不加载对方终端", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 进入代码选择项目 1（仅设 workspaceProjectId，All 态切到「终端」不得误激活项目 1）
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
    await user.click(screen.getByRole("button", { name: "终端" }));
    expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    expect(screen.queryByText("暂无已打开的终端")).toBeNull();
    expect(screen.getByRole("button", { name: "新建终端" })).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 经顶栏或快速跳转激活项目 1 终端，再切回 All 保持局部记忆不被会话污染
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity")).toBeVisible();
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:1",
      );
    });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });

    // All 态下进入会话并点击项目 2 的 Session 202
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /待确认/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:202:评审 API 变更",
    );

    // 终端与局部记忆不得切换到项目 2
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalledWith({
      projectId: 2,
    });

    // 切回单项目 redwhisk 终端仍保持 Terminals:1
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "终端" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity")).toBeVisible();
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:1",
      );
    });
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

  it("点击不同项目 Session 不改变代码/变更局部记忆，空态进入代码仍保持引导选择", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);

    // 连续点击项目 1 与项目 2 的 Session 不会暗中设置 workspaceProjectId
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /待确认/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));

    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    // 在引导页选中项目 2 后锁定局部记忆为 2
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /acme-api/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });

    // 再切回项目 1 的 Session 101，代码局部记忆保持项目 2
    await user.click(screen.getByRole("button", { name: "执行" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /运行中/ }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
  });

  it("未选局部项目时进入代码停留在引导页；返回会话选中 Session 后再次进入代码仍展示引导页", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
  });

  it("openSessionById、新建 Draft、Draft 首条发送与会话跳转 Issue 均不覆盖代码局部记忆", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await openSessionsView(user);

    // 1) openSessionById (OPEN_AGENT_SESSION_EVENT) -> 仅记录 MRU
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

    // 2) handleStartDraft -> 项目 1
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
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

    // 4) handleOpenIssueFromSession -> 从会话跳转项目 2 Issue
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

    // 上述所有会话/Issue 流转均不漂移代码局部记忆，代码视图仍展示引导页
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
  });

  it("handleDraftSessionCreated 切换到跨项目会话时仅记录 MRU 而不改写代码局部记忆", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 先在代码视图选中项目 1
    await user.click(screen.getByRole("button", { name: "代码" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 进入项目 1 Draft 并触发不同项目 2 的 onSessionCreated
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
    );

    const onSessionCreated = childPropsCapture.draftViewProps
      ?.onSessionCreated as
      | ((sessionId: number, projectId: number) => void | Promise<void>)
      | undefined;
    expect(onSessionCreated).toBeTypeOf("function");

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

    // 切回代码仍保留项目 1 (Code:1)
    await user.click(screen.getByRole("button", { name: "代码" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
  });

  it("已选定代码项目 1 后，点击跨项目会话、openSessionById、新建 Draft、Draft 首条发送及会话跳转 Issue 均不切换代码项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 通过引导页选定代码项目 1 (redwhisk)
    await user.click(screen.getByRole("button", { name: "代码" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 1) handleSelectSession：点击项目 2 会话 202
    await user.click(screen.getByRole("button", { name: "执行" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /待确认/ }));
    await user.click(screen.getByRole("button", { name: /评审 API 变更/ }));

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

    // 3) handleStartDraft：在 All 态下新建项目 2 Draft
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:acme-api",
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

    // 切回代码仍挂载 Code:1
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1",
    );
  });

  it("顶栏切换单项目会更新局部记忆，切回所有项目保留最新单项目记忆；All 态回列表互不影响顶栏范围", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 切顶栏单项目 redwhisk -> 同步设置 workspaceProjectId=1
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "代码" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });

    // 切顶栏单项目 acme-api -> 同步更新为 Code:2，切回 All 时保留 Code:2 且展示项目前缀与返回钮
    await user.click(
      screen.getByRole("button", { name: "redwhisk (切换项目范围)" }),
    );
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
    expect(screen.queryByTestId("mock-code-branch-prefix")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "acme-api (切换项目范围)" }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2",
    );
    expect(screen.getByTestId("mock-code-branch-prefix")).toHaveTextContent(
      "acme-api",
    );

    // 点 ← 返回引导页，重新选择 redwhisk 后顶栏仍保持所有项目
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1",
    );
    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();
  });

  it("引导页、顶栏单项目筛选与 Cmd+K 快速跳转均会更新局部记忆项目", async () => {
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

      await waitForWorkbenchReady();

      // 1) 引导页选择项目 1
      await user.click(screen.getByRole("button", { name: "代码" }));
      await user.click(
        within(
          screen.getByRole("region", { name: "选择项目以查看代码" }),
        ).getByRole("button", { name: /redwhisk/ }),
      );
      await waitFor(() => {
        expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
          "Code:1",
        );
      });

      // 2) 顶栏选择项目 2 并切回 All 后保留项目 2
      await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
      await user.click(screen.getByRole("button", { name: "acme-api" }));
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
      await user.click(
        screen.getByRole("button", { name: "acme-api (切换项目范围)" }),
      );
      await user.click(screen.getByRole("button", { name: "所有项目" }));
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );

      // 3) Cmd+K 快速跳转切回项目 1 变更视图并保持 All 范围
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      await user.click(
        await screen.findByRole("button", { name: "redwhisk · 变更" }),
      );
      await waitFor(() => {
        expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
          "Changes:1",
        );
      });
      await user.click(screen.getByRole("button", { name: "代码" }));
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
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

  it("移除当前局部记忆项目后清空回归引导态，且点击会话不自动兜底锚定", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 选定代码项目 2 (acme-api)
    await user.click(screen.getByRole("button", { name: "代码" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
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
          isTurnRunning: true,
        }),
      ],
    });
    await act(async () => {
      onProjectRemoved(2);
    });

    // 代码视图回到引导页
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();

    // 点击项目 1 的 Session 101 仅触达 MRU，不自动填充代码视图
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByText("选择项目以查看代码")).toBeInTheDocument();
  });

  it("局部记忆空态创建项目时自动切入新项目，点击其他会话不改写", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    openDialogMock.mockResolvedValueOnce("/tmp/gamma-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce({
      repoPath: "/tmp/gamma-repo",
      suggestedName: "gamma-repo",
      host: "none",
      completionAction: "merge_to_base",
      confirmCompletionAction: false,
    });
    createProjectMock.mockResolvedValueOnce(makeGammaProjectRecord());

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

    // 切入新创建的项目 3，且点击其他项目会话不改写
    await user.click(screen.getByRole("button", { name: "代码" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:3",
      );
    });
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
      "Code:3",
    );
  });

  it("已有局部记忆项目时创建新项目不抢占原项目", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    // 先通过进入代码视图选择项目 1 (redwhisk)
    await user.click(screen.getByRole("button", { name: "代码" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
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
    createProjectMock.mockResolvedValueOnce(makeGammaProjectRecord());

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
  });

  it("变更视图下触发 onOpenAgentSession 打开不在初始 allSessions 中的新会话时，刷新列表并切至 sessions 选中该会话", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();
    const initialListCalls = listAgentSessionsMock.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "变更" }));
    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看变更" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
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
          isTurnRunning: true,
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

  it("渲染 40px 通栏顶栏（Logo + 加宽项目选择）与 48px 左侧 6 图标栏（设置紧跟终端下方），默认进入 Issues 且 Session 侧栏仅在 sessions 视图显示", async () => {
    const user = userEvent.setup();
    const { container } = renderWorkbench();

    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "全局 Issues 看板" }),
      ).toBeInTheDocument();
    });

    const header = container.querySelector(".workbench__header");
    expect(header).not.toBeNull();
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    const logoImg = header?.querySelector("img") ?? null;
    expect(logoImg).not.toBeNull();
    expect(logoImg).toHaveAttribute("src", expect.stringContaining("app-logo"));

    const activityBar = container.querySelector(".activity-bar");
    expect(activityBar).not.toBeNull();
    const activitiesGroup = activityBar?.querySelector(
      ".activity-bar__activities",
    );
    expect(activitiesGroup).not.toBeNull();
    const railButtons = within(activitiesGroup as HTMLElement).getAllByRole(
      "button",
    );
    expect(railButtons).toHaveLength(7);
    expect(railButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual([
      "Issues",
      "执行",
      "代码",
      "变更",
      "终端",
      "工作室",
      "设置",
    ]);
    expect(
      activityBar?.querySelectorAll(":scope > button.activity-bar__button"),
    ).toHaveLength(0);

    expect(container.querySelector(".sw-sidebar")).toBeNull();

    await user.click(screen.getByRole("button", { name: "执行" }));
    const sidebar = container.querySelector(".sw-sidebar");
    expect(sidebar).not.toBeNull();
    expect(sidebar?.querySelector(".sw-sidebar-chrome")).toBeNull();
    expect(sidebar?.querySelector(".sw-sidebar-footer")).toBeNull();
  });

  it("All 态局部项目记忆：居中选项目保持 All 并传 branchPrefix/返回；顶栏切 B 再回 All 同步记忆为 B；单项目锁定省略返回；变更打开源文件跳 code", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    await user.click(
      within(
        screen.getByRole("region", { name: "选择项目以查看代码" }),
      ).getByRole("button", { name: /redwhisk/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
    expect(screen.getByTestId("mock-code-branch-prefix")).toHaveTextContent(
      "redwhisk",
    );
    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();

    // 点 ← 返回项目列表清空记忆
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    // 切到变更视图并切顶栏至 acme-api（单项目锁定态省略 branchPrefix 与 ←）
    await user.click(screen.getByRole("button", { name: "变更" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看变更" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
        "Changes:2",
      );
    });
    expect(screen.queryByTestId("mock-changes-branch-prefix")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "返回" }),
    ).not.toBeInTheDocument();

    // 切回 All 保持同步记忆 B (acme-api)，恢复 branchPrefix 与返回按钮
    await user.click(
      screen.getByRole("button", { name: /acme-api \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
        "Changes:2",
      );
    });
    expect(screen.getByTestId("mock-changes-branch-prefix")).toHaveTextContent(
      "acme-api",
    );
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();

    // 从变更点击打开源文件直接切到独立 code 视图并传递 sourceFileOpenRequest
    await user.click(screen.getByRole("button", { name: "打开变更源文件" }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });
    expect(screen.getByTestId("mock-code-source-request")).toHaveTextContent(
      "/tmp/acme-api:src/app.ts:1",
    );
  });

  it("顶栏锁定单项目时通过跨项目 Draft 创建会话会重置 projectScope 为 All", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitForWorkbenchReady();

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    expect(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(screen.getByRole("button", { name: "新建 Session" }));

    const onSessionCreated = childPropsCapture.draftViewProps
      ?.onSessionCreated as
      | ((sessionId: number, projectId: number) => void | Promise<void>)
      | undefined;
    expect(onSessionCreated).toBeTypeOf("function");

    listAgentSessionsMock.mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 999,
          projectId: 2,
          projectName: "acme-api",
          title: "跨项目新建会话",
          status: "running",
        }),
      ],
    });
    await act(async () => {
      await onSessionCreated?.(999, 2);
    });

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:999:跨项目新建会话",
      );
    });
    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();
  });

  it("单窗口工作台加载跨项目会话后收到 AGENT_SESSION_STREAM_EVENT turn_completed 触发系统通知与提示音", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "true");
    renderWorkbench();

    await openSessionsView(user);

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_STREAM_EVENT, {
        projectId: 2,
        sessionId: 202,
        seq: 1,
        epoch: "epoch-workbench-1",
        event: {
          type: "turn_completed",
          turnId: "turn-202",
          usage: null,
        },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(sendNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          body: "acme-api · #8 已完成最新一轮输出。",
          title: "acme-api 会话已更新",
        }),
      );
    });
    expect(windowMocks.requestUserAttention).toHaveBeenCalledWith(
      "informational",
    );
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);
  });

  it("单窗口工作台在通知提醒关闭时收到 turn_completed 发送通知但不播放提示音", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    renderWorkbench();

    await openSessionsView(user);

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_STREAM_EVENT, {
        projectId: 2,
        sessionId: 202,
        seq: 2,
        epoch: "epoch-workbench-2",
        event: {
          type: "turn_completed",
          turnId: "turn-202-2",
          usage: null,
        },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(sendNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          body: "acme-api · #8 已完成最新一轮输出。",
          title: "acme-api 会话已更新",
        }),
      );
    });
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });
});
