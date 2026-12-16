import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  readAgentTimeline,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import type { AgentStreamEventEnvelope } from "../../features/agents/agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "../../features/agents/message-stream/agent-stream-events";
import { OPEN_AGENT_SESSION_EVENT } from "../../features/agents/session-notifications/session-monitor-commands";
import { countExecutionSessions } from "../../features/agents/single-window/execution-attention";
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
import { useSingleWindowWorkbench } from "./use-single-window-workbench";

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
vi.mock("../../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => ({ status: null, dismiss: vi.fn() }),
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
          ? `SessionPane:${selectedSession.sessionId}`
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

function createI18nWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(I18nProvider, { initialLocale: "zh", children });
  };
}

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

function emitPermissionRequested(sessionId: number, projectId = 1) {
  const envelope: AgentStreamEventEnvelope = {
    projectId,
    sessionId,
    seq: 1,
    epoch: "epoch-1",
    event: {
      type: "permission_requested",
      request: {
        id: `req-${sessionId}`,
        kind: "tool",
        title: "Run check",
        description: "pnpm test",
        actions: [],
      },
    },
  };
  emitTauriEvent(AGENT_SESSION_STREAM_EVENT, envelope);
}

describe("useSingleWindowWorkbench & SingleWindowWorkbenchApp 执行链路隔离测试", () => {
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
        makeSingleWindowProjectItem(3, "empty-repo"),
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
          isTurnRunning: true,
        }),
        makeStandaloneSession({
          sessionId: 102,
          projectId: 1,
          projectName: "redwhisk",
          title: "待审批目标会话",
          status: "running",
          isTurnRunning: true,
        }),
        makeStandaloneSession({
          sessionId: 201,
          projectId: 2,
          projectName: "acme-api",
          title: "项目二运行中会话",
          status: "running",
          isTurnRunning: true,
        }),
        makeAgentSession({
          sessionId: 301,
          projectId: 3,
          projectName: "empty-repo",
          issueStatus: "completed",
          status: "closed",
          title: "项目三已完成会话",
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

  it("非聚焦 permission_requested 在左导航显示角标，点击侧栏卡片选中后角标立即消退", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
    });

    // 非聚焦状态发射 permission_requested → 左导航「执行」角标透传显示 1
    act(() => {
      emitPermissionRequested(102, 1);
    });

    const execButton = screen.getByRole("button", { name: "执行" });
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    // 切入执行视图并点击侧栏会话卡片 → handleSelectSession 标记已读，角标立即消失
    await user.click(execButton);
    await openShadcnSelect(user, screen, "会话状态筛选");
    expect(
      await screen.findByRole("option", { name: "待确认(1)" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    await user.click(screen.getByRole("button", { name: /待审批目标会话/ }));
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:102",
    );
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
  });

  it("通过 OPEN_AGENT_SESSION_EVENT 打开待确认会话时角标立即消退", async () => {
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === OPEN_AGENT_SESSION_EVENT,
        ),
      ).toBe(true);
    });

    act(() => {
      emitPermissionRequested(102, 1);
    });
    const execButton = screen.getByRole("button", { name: "执行" });
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    // 通过 OPEN_AGENT_SESSION_EVENT 打开 102 → openSessionById 触发 applyOpenedSessionFocus 并清除未读角标
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, { sessionId: 102 });
    });

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:102",
      );
    });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
  });

  it("handleDraftSessionCreated 在 completed 或 confirm 态下复位 execPanelFocus 与 execActiveFilter 为 active+all", async () => {
    const { result } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: createI18nWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
    });

    // 从 completed + confirm 前置状态触发创建草稿会话
    act(() => {
      result.current.setExecPanelFocus("completed");
      result.current.setExecActiveFilter("confirm");
    });
    expect(result.current.execPanelFocus).toBe("completed");
    expect(result.current.execActiveFilter).toBe("confirm");

    await act(async () => {
      await result.current.handleDraftSessionCreated(999, 1);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");

    // 仅从 confirm 筛选触发创建草稿会话同样复位到 all
    act(() => {
      result.current.setExecActiveFilter("confirm");
    });
    await act(async () => {
      await result.current.handleDraftSessionCreated(1000, 1);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");
  });

  it("UseSingleWindowWorkbenchOptions.externalWaitingConfirmSessionIds 将 running 会话计入待确认与未读角标", async () => {
    const { result } = renderHook(
      () =>
        useSingleWindowWorkbench({
          externalWaitingConfirmSessionIds: new Set([101]),
        }),
      { wrapper: createI18nWrapper() },
    );

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
    });

    const counts = countExecutionSessions(
      result.current.allSessions,
      "all",
      result.current.attentionContext,
    );
    expect(counts.confirm).toBe(1);
    expect(result.current.attentionBadgeCount).toBe(1);
  });

  it("handleSelectProjectScope 联动 reconcileScopeFilter 覆盖空项目保留与有运行无确认回退分支", async () => {
    const { result } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: createI18nWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
    });

    // 项目 3 仅有 completed 会话（counts.all === 0），从 confirm 切入时保留 confirm
    act(() => {
      result.current.setExecActiveFilter("confirm");
    });
    act(() => {
      result.current.handleSelectProjectScope(3);
    });
    expect(result.current.execActiveFilter).toBe("confirm");

    // 项目 2 仅有 running 会话（counts.confirm === 0 && counts.all > 0），切入时回退 all
    act(() => {
      result.current.handleSelectProjectScope(2);
    });
    expect(result.current.execActiveFilter).toBe("all");
  });

  it("SingleWindowWorkbenchApp 透传 executionMetaBySessionId 与 unreadAttentionSessionIds 到左侧执行卡片并在点击后清除扫光", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
    });

    act(() => {
      emitPermissionRequested(102, 1);
    });

    await user.click(screen.getByRole("button", { name: "执行" }));
    const targetCardDefault = screen.getByRole("button", {
      name: /待审批目标会话/,
    });
    expect(targetCardDefault).toHaveClass("exec-item--attention");
    expect(
      targetCardDefault.querySelector(".exec-kind-ico--agent"),
    ).not.toBeNull();

    // 传入 executionMetaBySessionId：透传到 Sidebar 切换为 team 形态
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp
          executionMetaBySessionId={{
            102: {
              kind: "team",
              stageLabel: "门禁审批",
              activeMemberAgentType: "claude",
            },
          }}
        />
      </I18nProvider>,
    );

    const targetCardTeam = screen.getByRole("button", {
      name: /待审批目标会话/,
    });
    expect(targetCardTeam).toHaveClass("exec-item--attention");
    expect(targetCardTeam.querySelector(".exec-kind-ico--team")).not.toBeNull();
    expect(targetCardTeam.querySelector(".exec-item__stage")).toHaveTextContent(
      "门禁审批",
    );

    // 点击卡片触发 handleSelectSession -> markSessionAttentionRead -> 扫光立即消除
    await user.click(targetCardTeam);
    expect(
      screen.getByRole("button", { name: /待审批目标会话/ }),
    ).not.toHaveClass("exec-item--attention");
  });
});
