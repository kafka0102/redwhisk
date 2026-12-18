import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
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
import { listProjectChangeRequests } from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import { resetIssuePageStateCacheForTests } from "../../features/issues/issues-activity-cache";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { listAgentTeams } from "../../shared/commands/agent-team-commands";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
} from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  makeSingleWindowProjectItem,
  makeStandaloneSession,
  makeEmptyChangeRequestListResponse,
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  BRIDGE_DEFAULT_TEAMS,
  BRIDGE_DEFAULT_WORKFLOWS,
  makeBridgeNode as mkNode,
  makeBridgeRun as mkRun,
  makeBridgeWorkflowSession as wfSession,
} from "./single-window-workflow-bridge-test-fixtures";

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
  UserAttentionType: { Critical: "critical", Informational: "informational" },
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
        if (index >= 0) tauriEventMocks.listeners.splice(index, 1);
      });
    },
  ),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../features/agents/agent-session-commands", async (o) => ({
  ...(await o<typeof import("../../features/agents/agent-session-commands")>()),
  listAgentSessions: vi.fn(),
  readAgentTimeline: vi.fn(),
  setAgentSessionAttention: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<typeof import("../../shared/commands/workflow-run-commands")>()),
  listWorkflowRuns: vi.fn(),
}));
vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(),
}));
vi.mock("../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (o) => ({
  ...(await o<typeof import("../../features/issues/issue-commands")>()),
  listIssues: vi.fn(),
}));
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

function emitPermissionResolved(sessionId: number, projectId = 1) {
  const envelope: AgentStreamEventEnvelope = {
    projectId,
    sessionId,
    seq: 2,
    epoch: "epoch-1",
    event: {
      type: "permission_resolved",
      requestId: `req-${sessionId}`,
      resolution: "approved",
    },
  };
  emitTauriEvent(AGENT_SESSION_STREAM_EVENT, envelope);
}

function readBadgeCount(execButton: HTMLElement): number {
  const badge = execButton.querySelector(".activity-bar__badge");
  return badge?.textContent ? Number.parseInt(badge.textContent, 10) : 0;
}

function readSidebarConfirmDotCount(): number {
  const activeList = screen.getByRole("list", { name: "会话列表" });
  return activeList.querySelectorAll(".exec-dot--confirm").length;
}

function readSidebarBlueDotCount(): number {
  const activeList = screen.getByRole("list", { name: "会话列表" });
  return activeList.querySelectorAll(".exec-dot--in-progress").length;
}

function readReviewTabState(): { count: number; hasDanger: boolean } {
  const tab = screen.getByRole("tab", { name: /^Review \(\d+\)$/ });
  const match = /^Review \((\d+)\)$/.exec(tab.getAttribute("aria-label") ?? "");
  return {
    count: match ? Number.parseInt(match[1], 10) : -1,
    hasDanger: tab.querySelector(".tab-count--danger") !== null,
  };
}

async function expectThreeNumberInvariant(
  _user: ReturnType<typeof userEvent.setup>,
  execButton: HTMLElement,
  expected: number,
) {
  const badgeCount = readBadgeCount(execButton);
  const sidebarConfirmDotCount = readSidebarConfirmDotCount();
  const sidebarBlueDotCount = readSidebarBlueDotCount();
  const reviewTab = readReviewTabState();
  expect(badgeCount).toBe(expected);
  expect(sidebarConfirmDotCount).toBe(expected);
  expect(reviewTab.count).toBe(expected + sidebarBlueDotCount);
  expect(reviewTab.hasDanger).toBe(expected > 0);
}

describe("SingleWindowWorkbenchApp 待确认生命周期与三数恒等端到端集成测试", () => {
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
      projects: [makeSingleWindowProjectItem(1, "redwhisk")],
    });
    vi.mocked(listAgentSessions).mockResolvedValue({ sessions: [] });
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [] });
    vi.mocked(listWorkflowDefinitions).mockResolvedValue({
      workflows: BRIDGE_DEFAULT_WORKFLOWS,
    });
    vi.mocked(listAgentTeams).mockResolvedValue({
      teams: BRIDGE_DEFAULT_TEAMS,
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

  it("多后台 Antigravity JSON 会话先后结束 turn 亮橘红扫光、逐卡点击变蓝并重起新 turn，全程三数恒等", async () => {
    const user = userEvent.setup();
    const s137Running = makeStandaloneSession({
      sessionId: 137,
      projectId: 1,
      projectName: "redwhisk",
      agentType: "antigravity",
      displayMode: "json",
      title: "Antigravity 会话 137",
      status: "running",
      isTurnRunning: true,
    });
    const s548Running = makeStandaloneSession({
      sessionId: 548,
      projectId: 1,
      projectName: "redwhisk",
      agentType: "antigravity",
      displayMode: "json",
      title: "Antigravity 会话 548",
      status: "running",
      isTurnRunning: true,
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s137Running, s548Running],
    });

    render(
      <StrictMode>
        <I18nProvider fixedLocale="zh">
          <SingleWindowWorkbenchApp />
        </I18nProvider>
      </StrictMode>,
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
    expect(readBadgeCount(execButton)).toBe(0);

    // 137 先结束 turn -> 角标=1
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...s137Running, isTurnRunning: false }, s548Running],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 137,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));

    // 548 后结束 turn -> 角标=2
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        { ...s137Running, isTurnRunning: false },
        { ...s548Running, isTurnRunning: false },
      ],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 548,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(2));

    await user.click(execButton);
    const card137 = screen.getByRole("button", {
      name: /Antigravity 会话 137/,
    });
    const card548 = screen.getByRole("button", {
      name: /Antigravity 会话 548/,
    });
    expect(card137).toHaveClass("exec-item--attention");
    expect(card548).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 2);

    // 点击第 1 张卡 -> 137 立即变蓝停闪，548 保持橘红+扫光，三数=1
    await user.click(card137);
    expect(card137.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(card137).not.toHaveClass("exec-item--attention");
    expect(card548.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(card548).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 1);

    // 点击第 2 张卡 -> 全蓝停闪，三数=0
    await user.click(card548);
    expect(card548.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(card548).not.toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 0);

    // 137 再起新 turn -> 变绿点，三数=0
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s137Running, { ...s548Running, isTurnRunning: false }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 137,
        reason: "turn_started",
      });
    });
    await waitFor(() => {
      expect(card137.querySelector(".exec-dot--running")).not.toBeNull();
    });
    await expectThreeNumberInvariant(user, execButton, 0);

    // 137 新 turn 再次结束 -> 再次亮橘红点+扫光，三数=1
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        { ...s137Running, isTurnRunning: false },
        { ...s548Running, isTurnRunning: false },
      ],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 137,
        reason: "turn_grace_finalized",
      });
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
    expect(card137.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(card137).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 1);
  });

  it("后台 attention='requested' 点卡后立即变蓝停闪清零，调用 setAgentSessionAttention 且后续刷新不回弹", async () => {
    const user = userEvent.setup();
    const s201Running = makeStandaloneSession({
      sessionId: 201,
      projectId: 1,
      projectName: "redwhisk",
      displayMode: "tui",
      title: "TUI 运行中会话",
      status: "running",
      isTurnRunning: true,
    });
    const s202Requested = makeStandaloneSession({
      sessionId: 202,
      projectId: 1,
      projectName: "redwhisk",
      displayMode: "tui",
      title: "TUI ask_question 会话",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s201Running, s202Requested],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    const execButton = screen.getByRole("button", { name: "执行" });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));

    await user.click(execButton);
    const tuiCard = screen.getByRole("button", {
      name: /TUI ask_question 会话/,
    });
    expect(tuiCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(tuiCard).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 1);

    await user.click(tuiCard);
    expect(tuiCard.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(tuiCard).not.toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 0);
    await waitFor(() => {
      expect(setAgentSessionAttention).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 202,
        attention: "none",
      });
    });

    // 后端落盘后列表刷新返回 attention="none"，保持蓝点且角标不回弹
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s201Running, { ...s202Requested, attention: "none" }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 202,
        reason: "session_stream_updated",
      });
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: /TUI ask_question 会话/ })
          .querySelector(".exec-dot--in-progress"),
      ).not.toBeNull();
    });
    await expectThreeNumberInvariant(user, execButton, 0);
  });

  it("工作流归并：hiddenSessionIds 隔离隐藏子会话且 pendingPermissionSessionIds 上浮主卡，合成卡点击停闪保角标后退出归零", async () => {
    const user = userEvent.setup();
    const anchorSession = wfSession(501, {
      title: "小队主卡",
      issueTitle: "小队归并任务",
      isTurnRunning: true,
      workflowRunNodeId: "run:50:node:n0:attempt:1",
    });
    const childSession = wfSession(502, {
      title: "隐藏从属成员",
      issueTitle: "小队归并任务",
      isTurnRunning: true,
      workflowRunNodeId: "run:50:node:n1:attempt:1",
    });
    const run50 = mkRun(
      50,
      { status: "running", anchorSessionId: 501, activeNodeId: "n1" },
      [
        mkNode("n0", 0, "设计", "interactive", "succeeded", 501),
        mkNode("n1", 1, "编码", "agent", "running", 502),
      ],
    );

    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [anchorSession, childSession],
    });
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [run50] });

    render(
      <StrictMode>
        <I18nProvider fixedLocale="zh">
          <SingleWindowWorkbenchApp />
        </I18nProvider>
      </StrictMode>,
    );

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
        ),
      ).toBe(true);
    });

    const execButton = screen.getByRole("button", { name: "执行" });
    await user.click(execButton);
    const teamCard = await screen.findByRole("button", {
      name: /小队归并任务/,
    });
    await waitFor(() => {
      expect(teamCard.querySelector(".exec-kind-ico--team")).not.toBeNull();
    });
    expect(screen.queryByRole("button", { name: /隐藏从属成员/ })).toBeNull();
    await expectThreeNumberInvariant(user, execButton, 0);

    // 锁定 hiddenSessionIds 接线：隐藏子会话 502 结束 turn 且带 attention="requested"，绝不污染角标与筛选
    let resolveHiddenRefresh!: () => void;
    const hiddenRefreshSettled = new Promise<void>((resolve) => {
      resolveHiddenRefresh = resolve;
    });
    const updatedChildSessions = [
      anchorSession,
      {
        ...childSession,
        isTurnRunning: false,
        attention: "requested" as const,
      },
    ];
    vi.mocked(listAgentSessions).mockImplementation(async () => {
      resolveHiddenRefresh();
      return { sessions: updatedChildSessions };
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 502,
        reason: "turn_grace_finalized",
      });
    });
    await hiddenRefreshSettled;
    await act(async () => {});
    expect(teamCard.querySelector(".exec-dot--running")).not.toBeNull();
    expect(teamCard).not.toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 0);

    // 锁定 pendingPermissionSessionIds 与 hiddenSessionIds 防重：502 收到权限请求仅点亮主卡 501（三数=1，而非2或0）
    act(() => {
      emitPermissionRequested(502, 1);
    });
    expect(teamCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(teamCard).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 1);

    // 点击主卡 501 -> 仅停扫光，保留橘红点与三数=1
    await user.click(teamCard);
    expect(teamCard).not.toHaveClass("exec-item--attention");
    expect(teamCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    await expectThreeNumberInvariant(user, execButton, 1);

    // 502 权限解除 -> 主卡恢复运行绿点，三数归零
    act(() => {
      emitPermissionResolved(502, 1);
    });
    expect(teamCard.querySelector(".exec-dot--running")).not.toBeNull();
    expect(teamCard).not.toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 0);

    // 补充合成卡 -30：进入 waiting_approval 亮橘红扫光（三数=1），点击停闪仍保留橘红点与角标 1，退出后归零
    const waitRun30 = mkRun(
      30,
      {
        issueId: 41,
        workflowNameSnapshot: "合成审批流",
        status: "waiting_approval",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [
        {
          ...mkNode("n0", 0, "发布审批", "approval", "waiting_approval", null),
          runId: 30,
        },
      ],
    );
    const doneRun30 = mkRun(
      30,
      {
        issueId: 41,
        workflowNameSnapshot: "合成审批流",
        status: "completed",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [
        {
          ...mkNode("n0", 0, "发布审批", "approval", "succeeded", null),
          runId: 30,
        },
      ],
    );
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [run50, waitRun30] });
    act(() => {
      emitTauriEvent(WORKFLOW_RUN_UPDATED_EVENT, {
        projectId: 1,
        issueId: 41,
        runId: 30,
      });
    });
    const synCard = await screen.findByRole("button", { name: /合成审批流/ });
    expect(synCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(synCard).toHaveClass("exec-item--attention");
    await expectThreeNumberInvariant(user, execButton, 1);

    await user.click(synCard);
    expect(synCard).not.toHaveClass("exec-item--attention");
    expect(synCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    await expectThreeNumberInvariant(user, execButton, 1);

    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [run50, doneRun30] });
    act(() => {
      emitTauriEvent(WORKFLOW_RUN_UPDATED_EVENT, {
        projectId: 1,
        issueId: 41,
        runId: 30,
      });
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    await expectThreeNumberInvariant(user, execButton, 0);
  });
});
