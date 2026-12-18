import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  readAgentTimeline,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { listProjectChangeRequests } from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import { resetIssuePageStateCacheForTests } from "../../features/issues/issues-activity-cache";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { openShadcnSelect } from "../../test/select-helpers";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    requestUserAttention: vi.fn().mockResolvedValue(undefined),
  }),
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
}));
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(true),
  removeActive: vi.fn().mockResolvedValue(undefined),
  requestPermission: vi.fn().mockResolvedValue("granted"),
  sendNotification: vi.fn(),
}));
vi.mock("../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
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
  SingleWindowDraftView: ({
    project,
  }: {
    project: { id: number; name: string };
  }) => <div data-testid="mock-draft-view">Draft:{project.name}</div>,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: ({
      selectedSession,
    }: {
      selectedSession: AgentSessionListItem | null;
    }) => (
      <div data-testid="mock-sessions-pane">
        {selectedSession
          ? `SessionPane:${selectedSession.sessionId}:${selectedSession.title ?? selectedSession.issueTitle ?? ""}`
          : "SessionPane:empty"}
      </div>
    ),
  }),
);
vi.mock("../../features/issues/issues-activity", () => ({
  IssuesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-issues-activity">Issues:{projectId}</div>
  ),
}));
vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: () => <div data-testid="mock-pr-panel" />,
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-changes-activity">Changes:{projectId}</div>
  ),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
  ),
}));
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowWorkbenchApp />
    </I18nProvider>,
  );
}

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

describe("SingleWindow 单项目 Session 归属检测与切换同步", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    "platform",
  );

  beforeEach(() => {
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    resetIssuePageStateCacheForTests();
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "redwhisk"),
        makeSingleWindowProjectItem(2, "acme-api"),
        makeSingleWindowProjectItem(3, "eos-palantir-research"),
      ],
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "项目一运行中会话",
          status: "running",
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
    vi.mocked(readAgentTimeline).mockResolvedValue({
      items: [],
      effort: null,
      model: null,
    });
    vi.mocked(updateAgentSessionTitle).mockResolvedValue(undefined as never);
    vi.mocked(getProjectIssueSourceSettings).mockResolvedValue(
      DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
    );
    vi.mocked(listIssues).mockResolvedValue({
      issues: [],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    vi.mocked(listProjectChangeRequests).mockResolvedValue(
      makeEmptyChangeRequestListResponse(),
    );
    vi.mocked(ensureProjectTerminals).mockResolvedValue({
      terminals: [],
      shellFailures: [],
    });
  });

  afterEach(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(
        window.navigator,
        "platform",
        originalPlatformDescriptor,
      );
    }
  });

  it("场景 2A: All 态选中项目 1 会话 -> 切去 Issues -> 切到无会话项目 3 -> 返回 Session 应清空跨项目会话且显示暂无 Session", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(await screen.findByText("项目一运行中会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:项目一运行中会话",
    );

    // 切去 Issues，再切换顶栏到无会话项目 3 (eos-palantir-research)
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(
      screen.getByRole("button", { name: "eos-palantir-research" }),
    );

    // 返回会话窗口
    await user.click(screen.getByRole("button", { name: "执行" }));

    expect(screen.getByText("暂无 Session")).toBeInTheDocument();
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );
  });

  it("场景 2B: All 态选中项目 1 运行中会话 -> 切到仅有 Review 会话的项目 2 -> 清空旧会话并自动展示项目 2 的 Review 会话列表", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(await screen.findByText("项目一运行中会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:项目一运行中会话",
    );

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));

    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );
    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent(/全部/);
    expect(
      within(screen.getByRole("list", { name: "会话列表" })).getByRole(
        "button",
        { name: /评审 API 变更/ },
      ),
    ).toBeInTheDocument();
  });

  it("场景 2C: 切到当前会话所属的项目 1 时保留选中会话；跨项目切换时清除旧项目 Draft", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(await screen.findByText("项目一运行中会话"));

    // 切到所属的项目 1 -> 保留会话 101
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:项目一运行中会话",
    );

    // 在项目 1 打开 Draft -> 切到项目 2 -> 清除项目 1 Draft
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:redwhisk",
    );

    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );
  });

  it("场景 2D: QuickJump 从单项目 1 跳转到项目 2 时清理项目 1 会话；同一单项目内手动选空 Tab 再切回不覆盖", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    await user.click(await screen.findByText("项目一运行中会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:项目一运行中会话",
    );

    // Cmd+K 跳转到项目 2 (acme-api) 代码视图，再返回会话视图
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const quickJumpBtn = await screen.findByRole("button", {
      name: "acme-api · 代码",
    });
    await user.click(quickJumpBtn);
    await waitFor(() => {
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:2",
      );
    });

    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );
    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent(/全部/);

    // 在项目 2 手动切到空的「运行中」筛选项，切去 Issues 再返回会话，保持用户选中的「运行中」
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /运行中/ }));
    expect(screen.getByText("暂无 Session")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent(/运行中/);
    expect(screen.getByText("暂无 Session")).toBeInTheDocument();
  });

  it("场景 2E: 无选中会话切换单项目仍回退非空 Tab；异步列表刷新发现已选会话属他项目时立即屏蔽并在切回清理", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });

    // 未选中任何会话时直接从 All 切到 acme-api 再进入会话视图 -> 自动定位到 Review Tab
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent(/全部/);
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );

    // 切回 All 并选中项目 1 会话 101，再模拟异步刷新后选中的其实是延迟到达的跨项目会话
    await user.click(
      screen.getByRole("button", { name: /acme-api \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await openShadcnSelect(user, screen, "会话状态筛选");
    await user.click(await screen.findByRole("option", { name: /运行中/ }));
    await user.click(await screen.findByText("项目一运行中会话"));

    // 模拟：初始列表临时为空，切到项目 2 期间 selectedSessionId 仍指向 101，随后列表事件拉回 101 (属于项目 1)
    vi.mocked(listAgentSessions).mockResolvedValueOnce({
      sessions: [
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
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 101,
        reason: "turn_started",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:empty",
      );
    });

    // 在列表暂不含 101 时（例如刚触发创建未刷新），模拟列表重新带回 101 后切至项目 2
    vi.mocked(listAgentSessions).mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "项目一运行中会话",
          status: "running",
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
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 101,
        reason: "session_started",
      });
    });
    await screen.findByText("项目一运行中会话");

    await user.click(screen.getByRole("button", { name: /项目一运行中会话/ }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:101:项目一运行中会话",
    );

    // 切走项目 101 暂不在内存，切到项目 2 后通过事件带回 101，派生层也必须屏蔽
    vi.mocked(listAgentSessions).mockResolvedValueOnce({
      sessions: [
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
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 101,
        reason: "session_started",
      });
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "acme-api" }));

    vi.mocked(listAgentSessions).mockResolvedValueOnce({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "项目一运行中会话",
          status: "running",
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
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 101,
        reason: "session_started",
      });
    });

    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:empty",
    );
  });
});
