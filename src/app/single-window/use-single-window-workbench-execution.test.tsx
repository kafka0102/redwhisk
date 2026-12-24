import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  readAgentTimeline,
  setAgentSessionAttention,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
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
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  clearRequestedSessionAttention,
  useExecutionAttention,
} from "./use-execution-attention";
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
  setAgentSessionAttention: vi.fn(),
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
    vi.mocked(setAgentSessionAttention).mockResolvedValue({
      sessionId: 0,
      attention: "none",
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
    expect(screen.getByRole("tab", { name: "Review (1)" })).toBeInTheDocument();
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    const targetCard = screen.getByRole("button", { name: /待审批目标会话/ });
    expect(targetCard).toHaveClass("exec-item--attention");
    await user.click(targetCard);
    expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
      "SessionPane:102",
    );
    // 硬阻塞权限点击卡片仅停扫光，保留橘红点与角标 1，permission_resolved 后归零
    expect(targetCard).not.toHaveClass("exec-item--attention");
    expect(targetCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    act(() => {
      emitTauriEvent(AGENT_SESSION_STREAM_EVENT, {
        projectId: 1,
        sessionId: 102,
        seq: 2,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-102",
          resolution: "approved",
        },
      });
    });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    expect(targetCard.querySelector(".exec-dot--running")).not.toBeNull();
  });

  it("通过 OPEN_AGENT_SESSION_EVENT 打开待确认会话时停扫光并在权限解除后角标消退", async () => {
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

    // 通过 OPEN_AGENT_SESSION_EVENT 打开 102 → openSessionById 停扫光并锁定 confirm 筛选，权限解除后角标归零
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, { sessionId: 102 });
    });

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:102",
      );
    });
    const openedCard = screen.getByRole("button", { name: /待审批目标会话/ });
    expect(openedCard).not.toHaveClass("exec-item--attention");
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    // 再通过 OPEN_AGENT_SESSION_EVENT 打开非硬阻塞会话 101 时，execActiveFilter 自动回到「全部」
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, { sessionId: 101 });
    });
    expect(screen.getByRole("tab", { name: /^全部 \(/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    act(() => {
      emitTauriEvent(AGENT_SESSION_STREAM_EVENT, {
        projectId: 1,
        sessionId: 102,
        seq: 2,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-102",
          resolution: "approved",
        },
      });
    });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    void user;
  });

  it("handleDraftSessionCreated 在 completed 或 confirm 态下复位 execPanelFocus 与 execActiveFilter 为 active+all", async () => {
    const { result } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: createI18nWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
    });

    // 从 completed + review 前置状态触发创建草稿会话
    act(() => {
      result.current.setExecPanelFocus("completed");
      result.current.setExecActiveFilter("review");
    });
    expect(result.current.execPanelFocus).toBe("completed");
    expect(result.current.execActiveFilter).toBe("review");

    await act(async () => {
      await result.current.handleDraftSessionCreated(999, 1);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");

    // 仅从 review 筛选触发创建草稿会话同样复位到 all
    act(() => {
      result.current.setExecActiveFilter("review");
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

  it("UseSingleWindowWorkbenchOptions.hiddenSessionIds 过滤被隐藏会话的权限请求与空闲跃迁，不计入角标与未读", async () => {
    const { result } = renderHook(
      () =>
        useSingleWindowWorkbench({
          hiddenSessionIds: new Set([101, 102]),
        }),
      { wrapper: createI18nWrapper() },
    );

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toBe(true);
    });

    // 被隐藏会话 101 收到 permission_requested -> 不计入角标与未读
    act(() => {
      emitPermissionRequested(101, 1);
    });
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(result.current.unreadAttentionSessionIds.has(101)).toBe(false);

    // 被隐藏会话 102 发生 isTurnRunning true -> false 跃迁 -> 同样不计入角标与未读
    const s101Running = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "项目一运行中会话",
      status: "running",
      isTurnRunning: true,
    });
    const s102Idle = makeStandaloneSession({
      sessionId: 102,
      projectId: 1,
      projectName: "redwhisk",
      title: "待审批目标会话",
      status: "running",
      isTurnRunning: false,
    });
    const s201Running = makeStandaloneSession({
      sessionId: 201,
      projectId: 2,
      projectName: "acme-api",
      title: "项目二运行中会话",
      status: "running",
      isTurnRunning: true,
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s101Running, s102Idle, s201Running],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 102,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => {
      expect(
        result.current.allSessions.find((s) => s.sessionId === 102)
          ?.isTurnRunning,
      ).toBe(false);
    });
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(result.current.unreadAttentionSessionIds.has(102)).toBe(false);

    // 未隐藏会话 201 发生 isTurnRunning true -> false 跃迁 -> 正常计入角标与未读
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        s101Running,
        s102Idle,
        { ...s201Running, isTurnRunning: false },
      ],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 201,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => {
      expect(
        result.current.allSessions.find((s) => s.sessionId === 201)
          ?.isTurnRunning,
      ).toBe(false);
    });
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(201)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(101)).toBe(false);
    expect(result.current.unreadAttentionSessionIds.has(102)).toBe(false);
  });

  it("handleSelectProjectScope 联动 reconcileScopeFilter 覆盖空项目保留与有运行无确认回退分支", async () => {
    const { result } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: createI18nWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allSessions.length).toBeGreaterThan(0);
    });

    // 项目 3 仅有 completed 会话（counts.all === 0），从 review 切入时保留 review
    act(() => {
      result.current.setExecActiveFilter("review");
    });
    act(() => {
      result.current.handleSelectProjectScope(3);
    });
    expect(result.current.execActiveFilter).toBe("review");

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

  it("review 会话恢复运行中后卡片切换绿点，导航红字 1 消退且切走不回弹、重新切回已选会话同样清除未读（session 1807）", async () => {
    const user = userEvent.setup();
    const s1807Base = makeAgentSession({
      sessionId: 1807,
      number: 139,
      projectId: 2,
      projectName: "acme-api",
      issueId: 1775,
      issueNumber: 139,
      issueTitle: "[变更管理] 设计变更管理 MySQL 表结构与服务底座",
      issueStatus: "running",
      title: null,
      status: "running",
      isTurnRunning: true,
      attention: "none",
      displayMode: "json",
      agentType: "antigravity",
      sessionKind: "single_execution",
    });

    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s1807Base],
    });

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toBe(true);
    });

    const execButton = screen.getByRole("button", { name: "执行" });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();

    // 1. Issue 从 running 切为 review（turn 空闲）→ 左导航「执行」出现未读角标 1
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...s1807Base, issueStatus: "review", isTurnRunning: false }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 1807,
        reason: "issue_review_marked",
      });
    });

    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("1");
    });

    // 2. 切入执行视图看到橘红待确认点与银白扫光，点击卡片后角标与扫光消除并立即切为蓝点
    await user.click(execButton);
    const confirmCard = await screen.findByRole("button", {
      name: /设计变更管理 MySQL 表结构与服务底座/,
    });
    expect(confirmCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(confirmCard).toHaveClass("exec-item--attention");

    await user.click(confirmCard);
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    expect(confirmCard).not.toHaveClass("exec-item--attention");
    expect(confirmCard.querySelector(".exec-dot--in-progress")).not.toBeNull();

    // 3. 冲突追问注入使 review 会话恢复 turn 运行 → 状态点切换为绿色运行点，且筛选统计同步归入运行中
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...s1807Base, issueStatus: "review", isTurnRunning: true }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 1807,
        reason: "session_stream_updated",
      });
    });

    await waitFor(() => {
      const updatedCard = screen.getByRole("button", {
        name: /设计变更管理 MySQL 表结构与服务底座/,
      });
      expect(updatedCard.querySelector(".exec-dot--running")).not.toBeNull();
    });
    const runningCard = screen.getByRole("button", {
      name: /设计变更管理 MySQL 表结构与服务底座/,
    });
    expect(runningCard.querySelector(".exec-dot--confirm")).toBeNull();

    expect(screen.getByRole("tab", { name: "Review (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toBeInTheDocument();

    // 4. 切换回 Issues 视图（离开聚焦）→ 导航红字 1 不回弹
    await user.click(screen.getByRole("button", { name: "Issues" }));
    await screen.findByRole("region", { name: "全局 Issues 看板" });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();

    // 5. 冲突解决 turn 结束回到 review 空闲 → 角标重新出现 1；直接点「执行」回到已选中的 1807 后角标立即消除
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...s1807Base, issueStatus: "review", isTurnRunning: false }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 2,
        sessionId: 1807,
        reason: "turn_grace_finalized",
      });
    });

    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("1");
    });

    await user.click(execButton);
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: /设计变更管理 MySQL 表结构与服务底座/,
      }),
    ).not.toHaveClass("exec-item--attention");
  });

  it("多任务后台会话先后转空闲后角标=2、逐卡点击角标-1、蓝点与待确认筛选联动", async () => {
    const user = userEvent.setup();
    const s101Running = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "后台会话 A",
      status: "running",
      isTurnRunning: true,
    });
    const s102Running = makeStandaloneSession({
      sessionId: 102,
      projectId: 1,
      projectName: "redwhisk",
      title: "后台会话 B",
      status: "running",
      isTurnRunning: true,
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s101Running, s102Running],
    });

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toBe(true);
    });

    const execButton = screen.getByRole("button", { name: "执行" });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();

    // 两个后台会话先后由 isTurnRunning=true 转为 false
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...s101Running, isTurnRunning: false }, s102Running],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 101,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("1");
    });

    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        { ...s101Running, isTurnRunning: false },
        { ...s102Running, isTurnRunning: false },
      ],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 102,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("2");
    });

    await user.click(execButton);
    const cardA = screen.getByRole("button", { name: /后台会话 A/ });
    const cardB = screen.getByRole("button", { name: /后台会话 B/ });
    expect(cardA.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(cardB.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(cardA).toHaveClass("exec-item--attention");
    expect(cardB).toHaveClass("exec-item--attention");

    const reviewTabBefore = screen.getByRole("tab", { name: "Review (2)" });
    expect(reviewTabBefore.querySelector(".tab-count--danger")).not.toBeNull();

    // 点击卡片 A -> 角标 1、A 立即变蓝点且停闪、B 仍橘红+扫光，两卡均留在 Review (2) 且仍标红
    await user.click(cardA);
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );
    expect(cardA.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(cardA).not.toHaveClass("exec-item--attention");
    expect(cardB.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(cardB).toHaveClass("exec-item--attention");
    expect(
      screen
        .getByRole("tab", { name: "Review (2)" })
        .querySelector(".tab-count--danger"),
    ).not.toBeNull();

    // 点击卡片 B -> 角标归零、两卡均为蓝点，均留在 Review (2) 且移除危险标红
    await user.click(cardB);
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    expect(cardB.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(cardB).not.toHaveClass("exec-item--attention");
    expect(
      screen
        .getByRole("tab", { name: "Review (2)" })
        .querySelector(".tab-count--danger"),
    ).toBeNull();
  });

  it("attention='requested' 点击触发 setAgentSessionAttention 清库且刷新不回弹，硬阻塞权限点击停闪保角标并可恢复", async () => {
    const user = userEvent.setup();
    const s101Running = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "硬阻塞会话",
      status: "running",
      isTurnRunning: true,
    });
    const s102Requested = makeStandaloneSession({
      sessionId: 102,
      projectId: 1,
      projectName: "redwhisk",
      title: "待回答 TUI 会话",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s101Running, s102Requested],
    });
    vi.mocked(setAgentSessionAttention).mockRejectedValueOnce(
      new Error("network transient"),
    );

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toBe(true);
    });

    const execButton = screen.getByRole("button", { name: "执行" });
    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("1");
    });

    await user.click(execButton);
    const requestedCard = screen.getByRole("button", {
      name: /待回答 TUI 会话/,
    });
    expect(requestedCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(requestedCard).toHaveClass("exec-item--attention");

    // 点击 requested 会话 -> 立即停闪变蓝、角标归零并调用 setAgentSessionAttention(..., "none")
    await user.click(requestedCard);
    expect(
      requestedCard.querySelector(".exec-dot--in-progress"),
    ).not.toBeNull();
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    await waitFor(() => {
      expect(setAgentSessionAttention).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 102,
        attention: "none",
      });
    });

    // 后端持久化后列表刷新返回 attention="none"，不再回弹为待确认
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s101Running, { ...s102Requested, attention: "none" }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 102,
        reason: "session_stream_updated",
      });
    });
    await waitFor(() => {
      expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: /待回答 TUI 会话/ })
          .querySelector(".exec-dot--in-progress"),
      ).not.toBeNull();
    });

    // 硬阻塞权限到达 101 -> 角标=1、橘红+扫光；点击停闪但保留橘红点与角标 1；permission_resolved 后恢复绿点与角标 0
    act(() => {
      emitPermissionRequested(101, 1);
    });
    const hardCard = screen.getByRole("button", { name: /硬阻塞会话/ });
    expect(hardCard).toHaveClass("exec-item--attention");
    expect(hardCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    await user.click(hardCard);
    expect(hardCard).not.toHaveClass("exec-item--attention");
    expect(hardCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(execButton.querySelector(".activity-bar__badge")?.textContent).toBe(
      "1",
    );

    act(() => {
      emitTauriEvent(AGENT_SESSION_STREAM_EVENT, {
        projectId: 1,
        sessionId: 101,
        seq: 2,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-101",
          resolution: "approved",
        },
      });
    });
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    expect(hardCard.querySelector(".exec-dot--running")).not.toBeNull();
  });

  it("clearRequestedSessionAttention 乐观清零目标会话且在已为 none 时保持原数组引用不重渲染", async () => {
    const s1 = makeStandaloneSession({
      sessionId: 11,
      projectId: 1,
      attention: "requested",
    });
    const s2 = makeStandaloneSession({
      sessionId: 12,
      projectId: 1,
      attention: "none",
    });
    let currentList = [s1, s2];
    const setAllSessions = vi.fn(
      (
        updater:
          | AgentSessionListItem[]
          | ((p: AgentSessionListItem[]) => AgentSessionListItem[]),
      ) => {
        currentList =
          typeof updater === "function" ? updater(currentList) : updater;
      },
    );

    clearRequestedSessionAttention(s1, setAllSessions);
    expect(currentList[0].attention).toBe("none");
    expect(currentList[1]).toBe(s2);
    expect(setAgentSessionAttention).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 11,
      attention: "none",
    });

    // 目标已是 attention="none" 时 updater 返回原引用
    const beforeRef = currentList;
    clearRequestedSessionAttention(
      { ...s1, attention: "none" },
      setAllSessions,
    );
    expect(currentList).toBe(beforeRef);
  });

  it("clearRequestedSessionAttention 列表同时含其他 requested 会话且目标已为 none 时保持原数组引用与对方状态", () => {
    const s1 = makeStandaloneSession({
      sessionId: 11,
      projectId: 1,
      attention: "none",
    });
    const s2 = makeStandaloneSession({
      sessionId: 12,
      projectId: 1,
      attention: "requested",
    });
    let currentList = [s1, s2];
    const beforeRef = currentList;
    const setAllSessions = vi.fn(
      (
        updater:
          | AgentSessionListItem[]
          | ((p: AgentSessionListItem[]) => AgentSessionListItem[]),
      ) => {
        currentList =
          typeof updater === "function" ? updater(currentList) : updater;
      },
    );

    clearRequestedSessionAttention(s1, setAllSessions);
    expect(currentList).toBe(beforeRef);
    expect(currentList[1].attention).toBe("requested");
  });

  it("React StrictMode 双调下 useExecutionAttention 的 useEffect 对账不会吞掉 isTurnRunning true->false 跃迁", () => {
    const sStrict = makeAgentSession({
      sessionId: 888,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });

    function StrictWrapper({ children }: { children: ReactNode }) {
      return createElement(
        StrictMode,
        null,
        createElement(I18nProvider, { initialLocale: "zh", children }),
      );
    }

    const { result, rerender } = renderHook(
      (props: { sessions: AgentSessionListItem[] }) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
        }),
      {
        initialProps: { sessions: [sStrict] },
        wrapper: StrictWrapper,
      },
    );

    expect(result.current.attentionBadgeCount).toBe(0);

    rerender({ sessions: [{ ...sStrict, isTurnRunning: false }] });
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(888)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(888),
    ).toBe(true);
  });

  it("首屏 sessions=[] 竞态下 permission_requested 预写入仅写入非聚焦后台会话（固定非隐藏对照）", async () => {
    const { result } = renderHook(
      () =>
        useExecutionAttention({
          sessions: [],
          activeView: "sessions",
          selectedSessionId: 901,
          isDraftActive: false,
          projectScope: "all",
          hiddenSessionIds: new Set<number>(),
        }),
      { wrapper: createI18nWrapper() },
    );

    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
    });

    act(() => {
      emitPermissionRequested(901, 1);
      emitPermissionRequested(902, 1);
    });

    expect(result.current.pendingPermissionSessionIds.has(901)).toBe(true);
    expect(result.current.pendingPermissionSessionIds.has(902)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(901)).toBe(false);
    expect(result.current.unreadAttentionSessionIds.has(902)).toBe(true);
  });

  it("首屏 sessions=[] 竞态下 permission_requested 预写入仅写入非隐藏会话（固定非聚焦对照）", async () => {
    const { result } = renderHook(
      () =>
        useExecutionAttention({
          sessions: [],
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
          hiddenSessionIds: new Set<number>([903]),
        }),
      { wrapper: createI18nWrapper() },
    );

    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
    });

    act(() => {
      emitPermissionRequested(903, 1);
      emitPermissionRequested(904, 1);
    });

    expect(result.current.pendingPermissionSessionIds.has(903)).toBe(true);
    expect(result.current.pendingPermissionSessionIds.has(904)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(903)).toBe(false);
    expect(result.current.unreadAttentionSessionIds.has(904)).toBe(true);
  });

  it("useExecutionAttention：已停留本页刚变 attention='requested' 不静默清零；重聚焦或显式已读仅清零一次并支持重置", () => {
    const onClearRequestedAttention = vi.fn();
    const sFocus = makeAgentSession({
      sessionId: 910,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });

    const { result, rerender } = renderHook(
      (props: {
        sessions: AgentSessionListItem[];
        selectedSessionId: number | null;
      }) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: "sessions",
          selectedSessionId: props.selectedSessionId,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention,
        }),
      {
        initialProps: { sessions: [sFocus], selectedSessionId: 910 },
        wrapper: createI18nWrapper(),
      },
    );

    // 1. 持续停留且窗口持续聚焦，attention none -> requested：先亮橘红+扫光，不触发 onClearRequestedAttention
    const sRequested: AgentSessionListItem = {
      ...sFocus,
      attention: "requested",
    };
    rerender({ sessions: [sRequested], selectedSessionId: 910 });
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(910)).toBe(true);
    expect(onClearRequestedAttention).not.toHaveBeenCalled();

    // 2. 窗口失焦后切回聚焦（A3=2）：清除软未读并触发一次 onClearRequestedAttention
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(onClearRequestedAttention).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(result.current.unreadAttentionSessionIds.has(910)).toBe(false);
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);
    expect(onClearRequestedAttention).toHaveBeenCalledWith(sRequested);

    // 3. 切走再切回同一 requested 快照不重复清零（clearedAttentionSessionIdsRef 去重）
    rerender({ sessions: [sRequested], selectedSessionId: 999 });
    rerender({ sessions: [sRequested], selectedSessionId: 910 });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);

    // 4. attention 回到 none 清理去重集后，再次变为 requested 可经显式 markSessionAttentionRead 清除
    rerender({ sessions: [sFocus], selectedSessionId: 910 });
    rerender({ sessions: [sRequested], selectedSessionId: 910 });
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.markSessionAttentionRead(910);
    });
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(2);

    // 5. 显式调用 markSessionAttentionRead 对负数/非 running/none 会话安全空操作
    const sSynthetic = makeAgentSession({
      sessionId: -5,
      projectId: 1,
      status: "running",
      attention: "requested",
    });
    const sCompleted = makeAgentSession({
      sessionId: 911,
      projectId: 1,
      status: "closed",
      attention: "requested",
    });
    rerender({
      sessions: [sFocus, sSynthetic, sCompleted],
      selectedSessionId: 910,
    });
    act(() => {
      result.current.markSessionAttentionRead(-5);
      result.current.markSessionAttentionRead(911);
      result.current.markSessionAttentionRead(910);
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(2);
  });

  it("useExecutionAttention：unreadState 为空时显式 markSessionAttentionRead 仍能触发 onClearRequestedAttention", () => {
    const onClearRequestedAttention = vi.fn();
    const sReq = makeAgentSession({
      sessionId: 915,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });

    const { result } = renderHook(
      () =>
        useExecutionAttention({
          sessions: [sReq],
          activeView: "sessions",
          selectedSessionId: 915,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention,
        }),
      { wrapper: createI18nWrapper() },
    );

    // 首帧 mounted 时 previousFocusedSessionId===915 且 previousIsWindowFocused===true，未产生 clearedByFocus
    expect(onClearRequestedAttention).not.toHaveBeenCalled();
    expect(result.current.unreadAttentionSessionIds.has(915)).toBe(true);

    // 模拟先经 focus 重置或切走/显式已读：先切到 999 后再设 sessions=[] -> 915 回来，此处直接测无 unread 场景
    const { result: directResult } = renderHook(
      () =>
        useExecutionAttention({
          sessions: [{ ...sReq, isTurnRunning: true }],
          activeView: "sessions",
          selectedSessionId: 915,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention,
        }),
      { wrapper: createI18nWrapper() },
    );
    act(() => {
      directResult.current.markSessionAttentionRead(915);
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);
    expect(onClearRequestedAttention).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 915, attention: "requested" }),
    );
  });

  it("useExecutionAttention：窗口失焦下切入 attention='requested' 会话不触发清零，恢复聚焦后才清零", () => {
    const onClearRequestedAttention = vi.fn();
    const sReq = makeAgentSession({
      sessionId: 916,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });

    const { rerender } = renderHook(
      (props: { selectedSessionId: number | null }) =>
        useExecutionAttention({
          sessions: [sReq],
          activeView: "sessions",
          selectedSessionId: props.selectedSessionId,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention,
        }),
      {
        initialProps: { selectedSessionId: null as number | null },
        wrapper: createI18nWrapper(),
      },
    );

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    rerender({ selectedSessionId: 916 });
    expect(onClearRequestedAttention).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);
    expect(onClearRequestedAttention).toHaveBeenCalledWith(sReq);
  });
});
