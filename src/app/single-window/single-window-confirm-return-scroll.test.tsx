import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import {
  clearConfirmReturnScrollIntent,
  consumeConfirmReturnScrollToken,
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../../features/agents/single-window/confirm-return-scroll-intent";
import type { ExecutionAttentionContext } from "../../features/agents/single-window/execution-attention";
import type { ExecutionDisplayMeta } from "../../features/agents/single-window/execution-card-model";
import {
  parseWorkflowRunId,
  type ResolvedWorkflowDisplaySession,
} from "../../features/agents/workflow-run/workflow-run-projection";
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
  type WorkflowRunDetail,
} from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { NOTIFICATION_REMINDER_STORAGE_KEY } from "../../shared/i18n/i18n-constants";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import type { SingleWindowPrimaryView } from "./single-window-types";
import {
  BRIDGE_DEFAULT_TEAMS,
  BRIDGE_DEFAULT_WORKFLOWS,
  makeBridgeNode as mkNode,
  makeBridgeRun as mkRun,
  makeBridgeWorkflowSession as wfSession,
} from "./single-window-workflow-bridge-test-fixtures";
import { useConfirmReturnScroll } from "./use-confirm-return-scroll";
import { useExecutionAttention } from "./use-execution-attention";

const tauriMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  windowFocusListeners: [] as Array<(event: { payload: boolean }) => void>,
  unlisten: vi.fn(),
  isWindowFocused: true,
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn(async () => tauriMocks.isWindowFocused),
    onFocusChanged: vi.fn((callback: (event: { payload: boolean }) => void) => {
      tauriMocks.windowFocusListeners.push(callback);
      return Promise.resolve(() => {
        const index = tauriMocks.windowFocusListeners.indexOf(callback);
        if (index >= 0) tauriMocks.windowFocusListeners.splice(index, 1);
      });
    }),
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
      tauriMocks.listeners.push(entry);
      return Promise.resolve(() => {
        tauriMocks.unlisten();
        const index = tauriMocks.listeners.indexOf(entry);
        if (index >= 0) tauriMocks.listeners.splice(index, 1);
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
vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: ({
    onOpenAgentSession,
  }: {
    onOpenAgentSession: (sessionId: number) => void;
  }) => (
    <div data-testid="mock-issues-view">
      <button type="button" onClick={() => onOpenAgentSession(101)}>
        open-issue-101
      </button>
      <button type="button" onClick={() => onOpenAgentSession(102)}>
        open-issue-102
      </button>
      <button type="button" onClick={() => onOpenAgentSession(-30)}>
        open-issue-syn-30
      </button>
      <button type="button" onClick={() => onOpenAgentSession(502)}>
        open-issue-member-502
      </button>
    </div>
  ),
}));
vi.mock("./single-window-workspace-project-view", () => ({
  SingleWindowWorkspaceProjectView: ({
    mode,
    onOpenAgentSession,
  }: {
    mode: "code" | "changes";
    onOpenAgentSession: (sessionId: number) => void;
  }) => (
    <div data-testid={`mock-workspace-${mode}`}>
      <button type="button" onClick={() => onOpenAgentSession(101)}>
        open-code-101
      </button>
    </div>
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

function emitTauriEvent(eventName: string, payload: unknown): void {
  for (const listener of [...tauriMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

function emitWindowFocus(focused: boolean): void {
  tauriMocks.isWindowFocused = focused;
  for (const listener of [...tauriMocks.windowFocusListeners]) {
    listener({ payload: focused });
  }
}

function setDocumentFocus(focused: boolean): void {
  Object.defineProperty(document, "hasFocus", {
    value: () => focused,
    configurable: true,
  });
  window.dispatchEvent(new Event(focused ? "focus" : "blur"));
}

function emitPermissionRequested(sessionId: number, projectId = 1): void {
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

function emitPermissionResolved(sessionId: number, projectId = 1): void {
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

function consumeSessionToken(sessionId: number): number | null {
  const key = sessionConfirmReturnScrollKey(sessionId);
  const token = peekConfirmReturnScrollToken(key);
  if (token !== null) {
    consumeConfirmReturnScrollToken(key, token);
  }
  return token;
}

function consumeTeamToken(runId: number): number | null {
  const key = teamCollabConfirmReturnScrollKey(runId);
  const token = peekConfirmReturnScrollToken(key);
  if (token !== null) {
    consumeConfirmReturnScrollToken(key, token);
  }
  return token;
}

function makeEmptyAttentionContext(
  overrides: Partial<ExecutionAttentionContext> = {},
): ExecutionAttentionContext {
  return {
    pendingPermissionSessionIds: new Set<number>(),
    ...overrides,
  };
}

function renderWorkbench(): void {
  render(
    <I18nProvider fixedLocale="zh">
      <SingleWindowWorkbenchApp />
    </I18nProvider>,
  );
}

async function openSessionsView(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLElement> {
  const sessionsButton = await screen.findByRole("button", { name: "执行" });
  await user.click(sessionsButton);
  await screen.findByRole("list", { name: "会话列表" });
  return sessionsButton;
}

describe("SingleWindow 橘红待确认切入自动滚底全链路测试", () => {
  const originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  beforeEach(() => {
    vi.clearAllMocks();
    resetConfirmReturnScrollIntentsForTests();
    resetIssuePageStateCacheForTests();
    tauriMocks.listeners.length = 0;
    tauriMocks.windowFocusListeners.length = 0;
    tauriMocks.isWindowFocused = true;
    Object.defineProperty(document, "hasFocus", {
      value: () => true,
      configurable: true,
    });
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
    window.localStorage.removeItem(NOTIFICATION_REMINDER_STORAGE_KEY);
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
  });

  it("parseWorkflowRunId 正确解析 run:<id>:... 并对 null 或非法前缀返回 null", () => {
    expect(parseWorkflowRunId("run:30:node:n1:attempt:1")).toBe(30);
    expect(parseWorkflowRunId("run:7:")).toBe(7);
    expect(parseWorkflowRunId(null)).toBeNull();
    expect(parseWorkflowRunId("node:n1")).toBeNull();
    expect(parseWorkflowRunId("run:abc:node:n1")).toBeNull();
  });

  it("useExecutionAttention.applyOpenedSessionFocus 在 markSessionAttentionRead 前判定橘红并同步下发 team-collab", () => {
    const workflowSession = wfSession(501, {
      attention: "requested",
      isTurnRunning: false,
      workflowRunNodeId: "run:30:node:n1:attempt:1",
    });
    const standaloneConfirm = makeStandaloneSession({
      sessionId: 502,
      title: "独立橘红",
      isTurnRunning: false,
      attention: "requested",
      workflowRunNodeId: null,
    });
    const workflowBlue = wfSession(503, {
      attention: "none",
      isTurnRunning: false,
      issueStatus: "review",
      workflowRunNodeId: "run:31:node:n1:attempt:1",
    });

    const { result, rerender } = renderHook(
      ({ sessions }: { sessions: AgentSessionListItem[] }) =>
        useExecutionAttention({
          sessions,
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
        }),
      {
        initialProps: {
          sessions: [
            { ...workflowSession, attention: "none" },
            { ...standaloneConfirm, attention: "none" },
            workflowBlue,
          ],
        },
      },
    );

    rerender({ sessions: [workflowSession, standaloneConfirm, workflowBlue] });
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(501),
    ).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(502),
    ).toBe(true);

    // 1) 软待确认 + 命中 parseWorkflowRunId：必须在 markSessionAttentionRead 清零前发出双键
    act(() => {
      result.current.applyOpenedSessionFocus(workflowSession);
    });
    expect(consumeSessionToken(501)).not.toBeNull();
    expect(consumeTeamToken(30)).not.toBeNull();
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(501),
    ).toBe(false);

    // 2) 软待确认 + 无 workflowRunNodeId：仅发 session 键
    act(() => {
      result.current.applyOpenedSessionFocus(standaloneConfirm);
    });
    expect(consumeSessionToken(502)).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(30)),
    ).toBeNull();

    // 3) 蓝点 + 命中 parseWorkflowRunId：不发任何键
    act(() => {
      result.current.applyOpenedSessionFocus(workflowBlue);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(503)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(31)),
    ).toBeNull();
  });

  it("软待确认橘红（后台运行结束变空闲 / attention=requested / 进入 review 空闲）切入发意图变蓝，二进蓝点不发", async () => {
    const user = userEvent.setup();
    const s1 = makeStandaloneSession({
      sessionId: 101,
      title: "结束变空闲",
      isTurnRunning: true,
      attention: "none",
    });
    const s2 = makeStandaloneSession({
      sessionId: 102,
      title: "请求确认",
      isTurnRunning: false,
      attention: "none",
    });
    const s3 = makeAgentSession({
      sessionId: 103,
      title: "进入审核",
      issueId: 10,
      issueNumber: 10,
      issueTitle: "进入审核",
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
      attention: "none",
    });
    const blue = makeStandaloneSession({
      sessionId: 104,
      title: "蓝点已完成",
      status: "closed",
      isTurnRunning: false,
      attention: "none",
    });
    vi.mocked(listAgentSessions)
      .mockResolvedValueOnce({ sessions: [s1, s2, s3, blue] })
      .mockResolvedValueOnce({
        sessions: [
          { ...s1, isTurnRunning: false },
          { ...s2, attention: "requested" },
          { ...s3, issueStatus: "review", isTurnRunning: false },
          blue,
        ],
      });

    renderWorkbench();
    await openSessionsView(user);
    await screen.findByText("结束变空闲");

    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {});
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(3);
    });

    // 切入 s1（结束变空闲橘红）→ 发意图并变蓝
    await user.click(screen.getByText("结束变空闲"));
    expect(consumeSessionToken(101)).not.toBeNull();

    // 切入 s2（attention=requested 橘红）→ 发意图并变蓝
    await user.click(screen.getByText("请求确认"));
    expect(consumeSessionToken(102)).not.toBeNull();

    // 切入 s3（进入 review 空闲橘红）→ 发意图并变蓝
    await user.click(screen.getByText("进入审核"));
    expect(consumeSessionToken(103)).not.toBeNull();

    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(0);
    });

    // 二次切回已变蓝的 s1 / s2 / s3：不发意图
    await user.click(screen.getByText("结束变空闲"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
    await user.click(screen.getByText("请求确认"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();
    await user.click(screen.getByText("进入审核"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(103)),
    ).toBeNull();
  });

  it("工作流完成未读合成卡切入发双键变蓝，二进不发；waiting_approval 与 failed 硬阻塞二进仍再发", async () => {
    const user = userEvent.setup();
    const other = makeStandaloneSession({
      sessionId: 109,
      title: "普通对照",
      isTurnRunning: false,
      attention: "none",
    });
    const runCompletedStart = mkRun(
      40,
      {
        issueId: 40,
        workflowNameSnapshot: "完成未读工作流",
        status: "running",
        anchorSessionId: null,
        activeNodeId: "n1",
      },
      [mkNode("n1", 0, "实现", "agent", "running", null)],
    );
    const runCompletedEnd = mkRun(
      40,
      {
        issueId: 40,
        workflowNameSnapshot: "完成未读工作流",
        status: "completed",
        anchorSessionId: null,
        activeNodeId: "n1",
      },
      [mkNode("n1", 0, "实现", "agent", "succeeded", null)],
    );
    const runWait = mkRun(
      41,
      {
        issueId: 41,
        workflowNameSnapshot: "审批阻塞工作流",
        status: "waiting_approval",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [mkNode("n0", 0, "审批", "approval", "waiting_approval", null)],
    );
    const runFailed = mkRun(
      42,
      {
        issueId: 42,
        workflowNameSnapshot: "失败阻塞工作流",
        status: "failed",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [mkNode("n0", 0, "构建", "agent", "failed", null)],
    );

    vi.mocked(listAgentSessions).mockResolvedValue({ sessions: [other] });
    vi.mocked(listWorkflowRuns)
      .mockResolvedValueOnce({ runs: [runCompletedStart, runWait, runFailed] })
      .mockResolvedValueOnce({ runs: [runCompletedEnd, runWait, runFailed] });

    renderWorkbench();
    await openSessionsView(user);
    await screen.findByText("完成未读工作流");

    act(() => {
      emitTauriEvent(WORKFLOW_RUN_UPDATED_EVENT, { projectId: 1, runId: 40 });
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(3);
    });

    // 软待确认工作流完成未读：首次发 session + team-collab，变蓝后二进不发
    await user.click(screen.getByText("完成未读工作流"));
    expect(consumeSessionToken(-40)).not.toBeNull();
    expect(consumeTeamToken(40)).not.toBeNull();
    await user.click(screen.getByText("普通对照"));
    await user.click(screen.getByText("完成未读工作流"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(-40)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(40)),
    ).toBeNull();

    // 硬阻塞 waiting_approval：切入发，切走二进仍发
    await user.click(screen.getByText("审批阻塞工作流"));
    const waitFirst = consumeSessionToken(-41);
    const waitTeamFirst = consumeTeamToken(41);
    expect(waitFirst).not.toBeNull();
    expect(waitTeamFirst).not.toBeNull();
    await user.click(screen.getByText("普通对照"));
    await user.click(screen.getByText("审批阻塞工作流"));
    expect(consumeSessionToken(-41)).toBeGreaterThan(waitFirst!);
    expect(consumeTeamToken(41)).toBeGreaterThan(waitTeamFirst!);

    // 硬阻塞 failed：切入发，切走二进仍发
    await user.click(screen.getByText("失败阻塞工作流"));
    expect(consumeSessionToken(-42)).not.toBeNull();
    expect(consumeTeamToken(42)).not.toBeNull();
    await user.click(screen.getByText("普通对照"));
    await user.click(screen.getByText("失败阻塞工作流"));
    expect(consumeSessionToken(-42)).not.toBeNull();
    expect(consumeTeamToken(42)).not.toBeNull();
  });

  it("硬阻塞 pendingPermission 切入发意图、二进仍发、重点击已选中卡片也发；蓝点已读待审核不发", async () => {
    const user = userEvent.setup();
    const sPerm = makeStandaloneSession({
      sessionId: 101,
      title: "权限阻塞",
      isTurnRunning: false,
      attention: "none",
    });
    const sBlue = makeAgentSession({
      sessionId: 102,
      title: "已读待审核蓝点",
      issueId: 12,
      issueNumber: 12,
      issueTitle: "已读待审核蓝点",
      issueStatus: "review",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [sPerm, sBlue],
    });

    renderWorkbench();
    await openSessionsView(user);
    await screen.findByText("权限阻塞");

    // 蓝点切入不发
    await user.click(screen.getByText("已读待审核蓝点"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();

    // 触发权限阻塞
    act(() => {
      emitPermissionRequested(101);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(1);
    });

    // 切入 sPerm
    await user.click(screen.getByText("权限阻塞"));
    const first = consumeSessionToken(101);
    expect(first).not.toBeNull();

    // 重点击当前已选中橘红卡片
    await user.click(screen.getByText("权限阻塞"));
    const second = consumeSessionToken(101);
    expect(second).not.toBeNull();
    expect(second!).toBeGreaterThan(first!);

    // 切走再切回仍橘红
    await user.click(screen.getByText("已读待审核蓝点"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();
    await user.click(screen.getByText("权限阻塞"));
    const third = consumeSessionToken(101);
    expect(third).not.toBeNull();
    expect(third!).toBeGreaterThan(second!);

    // 权限解除变蓝后再点击不发
    act(() => {
      emitPermissionResolved(101);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(0);
    });
    await user.click(screen.getByText("权限阻塞"));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
  });

  it("其他导航页切回 Sessions、双焦点源失焦后双回 true、OPEN_AGENT_SESSION_EVENT 与 Issues/Code 跳转均按橘红发意图", async () => {
    const user = userEvent.setup();
    const s101 = makeStandaloneSession({
      sessionId: 101,
      title: "主会话",
      isTurnRunning: false,
      attention: "none",
    });
    const s102 = makeStandaloneSession({
      sessionId: 102,
      title: "蓝点会话",
      isTurnRunning: false,
      attention: "none",
    });
    const synRun = mkRun(
      30,
      {
        issueId: 30,
        workflowNameSnapshot: "合成审批卡",
        status: "waiting_approval",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [mkNode("n0", 0, "审批", "approval", "waiting_approval", null)],
    );
    const memberRun = mkRun(
      31,
      {
        issueId: 31,
        workflowNameSnapshot: "小队成员卡",
        status: "running",
        anchorSessionId: 501,
        activeNodeId: "n1",
      },
      [
        mkNode("n1", 0, "主控", "interactive", "running", 501),
        mkNode("n2", 1, "执行", "agent", "running", 502),
      ],
    );
    const s501 = wfSession(501, { issueId: 31, title: "小队主控" });
    const s502 = wfSession(502, { issueId: 31, title: "小队成员" });

    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [s101, s102, s501, s502],
    });
    vi.mocked(listWorkflowRuns).mockResolvedValue({
      runs: [synRun, memberRun],
    });

    renderWorkbench();
    const sessionsButton = await openSessionsView(user);
    const issuesButton = screen.getByRole("button", { name: "Issues" });
    const codeButton = screen.getByRole("button", { name: "代码" });
    await screen.findByText("主会话");

    // 1) 选中蓝点 s102，切 Issues 再切回 Sessions → 不发意图
    await user.click(screen.getByText("蓝点会话"));
    await user.click(issuesButton);
    await user.click(sessionsButton);
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();

    // 2) 选中 s101 并变为权限阻塞橘红；切 Issues 不发，切回 Sessions 发意图
    await user.click(screen.getByText("主会话"));
    consumeSessionToken(101);
    act(() => {
      emitPermissionRequested(101);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("list", { name: "会话列表" })
          .querySelectorAll(".exec-dot--confirm").length,
      ).toBe(2); // s101 + synRun(-30)
    });
    await user.click(issuesButton);
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
    await user.click(sessionsButton);
    expect(consumeSessionToken(101)).not.toBeNull();

    // 3) 窗口双焦点源失焦后双回 true 合并单次跃迁（仅一个 false 或仅回一个 true 不触发）
    act(() => {
      setDocumentFocus(false);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
    act(() => {
      emitWindowFocus(false);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
    act(() => {
      setDocumentFocus(true);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).toBeNull();
    act(() => {
      emitWindowFocus(true);
    });
    const focusToken = consumeSessionToken(101);
    expect(focusToken).not.toBeNull();

    // 4) OPEN_AGENT_SESSION_EVENT 打开橘红实会话发意图；蓝点不发
    await user.click(issuesButton);
    act(() => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, { sessionId: 101 });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane").textContent).toBe(
        "SessionPane:101",
      );
    });
    expect(consumeSessionToken(101)).not.toBeNull();
    act(() => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, { sessionId: 102 });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane").textContent).toBe(
        "SessionPane:102",
      );
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();

    // 5) Issues 跳转实会话（橘红发、蓝点不发）、合成卡 -30 与小队成员 502（含 pendingPermission）
    await user.click(issuesButton);
    await user.click(screen.getByRole("button", { name: "open-issue-102" }));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(102)),
    ).toBeNull();

    await user.click(issuesButton);
    await user.click(screen.getByRole("button", { name: "open-issue-101" }));
    expect(consumeSessionToken(101)).not.toBeNull();

    await user.click(issuesButton);
    await user.click(screen.getByRole("button", { name: "open-issue-syn-30" }));
    expect(consumeSessionToken(-30)).not.toBeNull();
    expect(consumeTeamToken(30)).not.toBeNull();

    act(() => {
      emitPermissionRequested(502);
    });
    await user.click(issuesButton);
    await user.click(
      screen.getByRole("button", { name: "open-issue-member-502" }),
    );
    expect(consumeSessionToken(501)).not.toBeNull();
    expect(consumeTeamToken(31)).not.toBeNull();
    expect(consumeSessionToken(502)).not.toBeNull();

    // 6) Code 页跳转实会话 101（橘红）
    await user.click(codeButton);
    await user.click(screen.getByRole("button", { name: "open-code-101" }));
    expect(consumeSessionToken(101)).not.toBeNull();
  });

  it("useConfirmReturnScroll 隔离锁定：小队成员过滤、切离清理、同 Run 迁移保留、视图门控与双焦点单次跃迁", async () => {
    const sDisplay = wfSession(501, { issueId: 30, title: "展示卡" });
    const sMemberPerm = wfSession(502, { issueId: 30, title: "权限成员" });
    const sMemberSoft = wfSession(503, { issueId: 30, title: "软待确认成员" });
    const sMemberBlue = wfSession(504, {
      issueId: 30,
      title: "蓝点成员",
      status: "closed",
      isTurnRunning: false,
      attention: "none",
    });
    const sOther = makeStandaloneSession({
      sessionId: 600,
      title: "其他会话",
      isTurnRunning: false,
      attention: "none",
    });
    const sMetaConfirm = makeStandaloneSession({
      sessionId: 601,
      title: "仅 meta 待确认",
      isTurnRunning: false,
      attention: "none",
    });
    const run30: WorkflowRunDetail = mkRun(
      30,
      { status: "running", anchorSessionId: 501, activeNodeId: "n1" },
      [
        mkNode("n0", 0, "无会话审批", "approval", "succeeded", null),
        mkNode("n1", 1, "主控", "interactive", "running", 501),
        mkNode("n1-dup", 2, "主控复用", "interactive", "running", 501),
        mkNode("n2", 3, "权限成员", "agent", "running", 502),
        mkNode("n3", 4, "软待确认成员", "agent", "running", 503),
        mkNode("n4", 5, "蓝点成员", "agent", "succeeded", 504),
        mkNode("n-missing", 6, "缺失成员", "agent", "running", 599),
        mkNode("n-target", 7, "目标会话", "agent", "running", 600),
      ],
    );
    const run30Synthetic: WorkflowRunDetail = mkRun(
      30,
      { status: "waiting_approval", anchorSessionId: null, activeNodeId: "n0" },
      [
        mkNode("n0", 0, "审批", "approval", "waiting_approval", null),
        mkNode("n2", 1, "权限成员", "agent", "running", 502),
      ],
    );
    const syn30 = wfSession(-30, {
      issueId: 30,
      title: "合成卡30",
      isTurnRunning: false,
    });
    const onSelectSession = vi.fn();
    const onOpenSessionById = vi.fn(async () => {});
    const onSelectPrimaryView = vi.fn();
    const resolveDisplaySessionId = (
      targetSessionId: number,
    ): ResolvedWorkflowDisplaySession => {
      if (targetSessionId === 502) {
        return {
          displaySessionId: 501,
          runId: 30,
          memberSessionIdToOpen: 502,
        };
      }
      if (targetSessionId === 504) {
        return {
          displaySessionId: 501,
          runId: 30,
          memberSessionIdToOpen: 504,
        };
      }
      return {
        displaySessionId: targetSessionId,
        runId: null,
        memberSessionIdToOpen: null,
      };
    };

    const pendingPermSet = new Set([502]);
    const hasSpy = vi.spyOn(pendingPermSet, "has");
    const baseCtx = makeEmptyAttentionContext({
      pendingPermissionSessionIds: pendingPermSet,
      externalWaitingConfirmSessionIds: new Set([501, -30]),
      unreadSoftConfirmSessionIds: new Set([503]),
    });
    const metaMap: Record<number, ExecutionDisplayMeta> = {
      601: { kind: "team", activeNodeStatus: "waiting_approval" },
    };

    type Props = {
      activeView: SingleWindowPrimaryView;
      isDraftActive: boolean;
      effectiveSelectedSession: AgentSessionListItem | null;
      runsByDisplaySessionId: Record<number, WorkflowRunDetail>;
      attentionContext: ExecutionAttentionContext;
    };

    const initialProps: Props = {
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30, "-30": run30Synthetic },
      attentionContext: baseCtx,
    };

    const { result, rerender } = renderHook(
      (props: Props) =>
        useConfirmReturnScroll({
          ...props,
          allSessions: [
            sDisplay,
            sMemberPerm,
            sMemberSoft,
            sMemberBlue,
            sOther,
            sMetaConfirm,
          ],
          projectedSessions: [sDisplay, syn30, sOther, sMetaConfirm],
          executionMetaBySessionId: metaMap,
          resolveDisplaySessionId,
          onSelectSession,
          onOpenSessionById,
          onSelectPrimaryView,
        }),
      { initialProps },
    );

    // 1) 选中橘红小队卡片：下发 team-collab:30 + session:501 + 502(pendingPermission) + 503(isExecutionCardConfirmStatus)，不误发 504(蓝点)
    act(() => {
      result.current.handleSelectSession(sDisplay);
    });
    expect(onSelectSession).toHaveBeenCalledWith(sDisplay);
    const t501 = consumeSessionToken(501);
    const tTeam30 = consumeTeamToken(30);
    const t502 = consumeSessionToken(502);
    const t503 = consumeSessionToken(503);
    expect(t501).not.toBeNull();
    expect(tTeam30).toBe(t501! + 1);
    expect(t502).toBe(tTeam30! + 1);
    expect(t503).toBe(t502! + 1);
    expect(hasSpy).not.toHaveBeenCalledWith(null);
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(504)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(599)),
    ).toBeNull();

    // 1b) displaySession 本身已橘红并下发 502 时，handleOpenSessionById(502) 不重复下发 502
    await act(async () => {
      await result.current.handleOpenSessionById(502);
    });
    const o501 = consumeSessionToken(501);
    const oTeam30 = consumeTeamToken(30);
    const o502 = consumeSessionToken(502);
    const o503 = consumeSessionToken(503);
    expect(oTeam30).toBe(o501! + 1);
    expect(o502).toBe(oTeam30! + 1);
    expect(o503).toBe(o502! + 1);

    // 2) executionMeta activeNodeStatus=waiting_approval 独立命中橘红
    act(() => {
      result.current.handleSelectSession(sMetaConfirm);
    });
    expect(consumeSessionToken(601)).not.toBeNull();

    // 3) 蓝点 displaySession 打开成员 502（独立处于 pendingPermission）时仍发 502；打开蓝点成员 504 不发
    rerender({
      activeView: "issues",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: makeEmptyAttentionContext({
        pendingPermissionSessionIds: pendingPermSet,
      }),
    });
    await act(async () => {
      await result.current.handleOpenSessionById(502);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();
    expect(consumeSessionToken(502)).not.toBeNull();
    await act(async () => {
      await result.current.handleOpenSessionById(504);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(504)),
    ).toBeNull();
    // 缺失在 projectedSessions 的会话 ID 也能安全调用 onOpenSessionById 且不传 null 给 pendingPermissionSessionIds
    await act(async () => {
      await result.current.handleOpenSessionById(999);
    });
    expect(onOpenSessionById).toHaveBeenCalledWith(999);
    expect(hasSpy).not.toHaveBeenCalledWith(null);
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(999)),
    ).toBeNull();

    // 4) handleSelectPrimaryView 各 && 门控隔离：非 sessions / 已在 sessions / draft / null / 蓝点 均不发
    rerender({
      activeView: "issues",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      result.current.handleSelectPrimaryView("code");
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      result.current.handleSelectPrimaryView("sessions");
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    rerender({
      activeView: "issues",
      isDraftActive: true,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      result.current.handleSelectPrimaryView("sessions");
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    rerender({
      activeView: "issues",
      isDraftActive: false,
      effectiveSelectedSession: null,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      result.current.handleSelectPrimaryView("sessions");
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    // 5) 双焦点源在非 sessions / draft / null / 蓝点下均不触发；仅全部满足且双回 true 时发意图
    rerender({
      activeView: "issues",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      setDocumentFocus(false);
    });
    act(() => {
      setDocumentFocus(true);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    rerender({
      activeView: "sessions",
      isDraftActive: true,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      setDocumentFocus(false);
    });
    act(() => {
      setDocumentFocus(true);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: null,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      setDocumentFocus(false);
    });
    act(() => {
      setDocumentFocus(true);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    // 同 Session 聚焦态切文件/变更子 Tab（不发生焦点跃迁）不发任何新意图；且从 null 切到 501 不清理 session:null
    requestConfirmReturnScroll("session:null");
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    expect(peekConfirmReturnScrollToken("session:null")).not.toBeNull();
    clearConfirmReturnScrollIntent("session:null");
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    // 5b) 统一焦点源 useAppWindowFocus()：原生焦点可用时不受 doc=false 阻断，仅原生 false -> true 触发单次跃迁
    act(() => {
      setDocumentFocus(false);
    });
    rerender({
      activeView: "issues",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    act(() => {
      emitWindowFocus(false);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();
    act(() => {
      emitWindowFocus(true);
    });
    expect(consumeSessionToken(501)).not.toBeNull();
    act(() => {
      setDocumentFocus(true);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();

    // 5c) 同 Session (501 -> 501) 但 runDetail 引用更新时触发 effect，仍不误清未消费意图
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(501));
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: { ...run30 } },
      attentionContext: { ...baseCtx },
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).not.toBeNull();
    consumeSessionToken(501);

    // 6) 合成卡 -30 同 Run(30) 迁移到实会话 501：清 session:-30，但保留 team-collab:30 与 502
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: syn30,
      runsByDisplaySessionId: { 501: run30, "-30": run30Synthetic },
      attentionContext: baseCtx,
    });
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(-30));
    requestConfirmReturnScroll(teamCollabConfirmReturnScrollKey(30));
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(502));
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sDisplay,
      runsByDisplaySessionId: { 501: run30, "-30": run30Synthetic },
      attentionContext: baseCtx,
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(-30)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(30)),
    ).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(502)),
    ).not.toBeNull();

    // 7) 切离实会话 501 到会话 600（即使 run30 含 null/600 节点）：清 session:501、team-collab:30、成员 502/503，保留 session:null 与 600
    requestConfirmReturnScroll("session:null");
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(501));
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(503));
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(600));
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sOther,
      runsByDisplaySessionId: { 501: run30 },
      attentionContext: baseCtx,
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(501)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(30)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(502)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(503)),
    ).toBeNull();
    expect(peekConfirmReturnScrollToken("session:null")).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(600)),
    ).not.toBeNull();
    clearConfirmReturnScrollIntent("session:null");

    // 8) 切离合成卡 -30 并置空 null：清 session:-30、team-collab:30 与成员 502
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: syn30,
      runsByDisplaySessionId: { "-30": run30Synthetic },
      attentionContext: baseCtx,
    });
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(-30));
    requestConfirmReturnScroll(teamCollabConfirmReturnScrollKey(30));
    requestConfirmReturnScroll(sessionConfirmReturnScrollKey(502));
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: null,
      runsByDisplaySessionId: { "-30": run30Synthetic },
      attentionContext: baseCtx,
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(-30)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(30)),
    ).toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(502)),
    ).toBeNull();
    clearConfirmReturnScrollIntent(sessionConfirmReturnScrollKey(600));
  });

  it("useConfirmReturnScroll 省略 attentionContext 时默认回退 EMPTY_EXECUTION_ATTENTION_CONTEXT", () => {
    const requestedSession = makeStandaloneSession({
      sessionId: 701,
      title: "默认上下文待确认",
      isTurnRunning: false,
      attention: "requested",
    });
    const blueSession = makeStandaloneSession({
      sessionId: 702,
      title: "默认上下文蓝点",
      isTurnRunning: false,
      attention: "none",
    });
    const defaultRun = mkRun(
      70,
      { status: "waiting_approval", anchorSessionId: 701, activeNodeId: "n0" },
      [
        mkNode("n0", 0, "主控", "interactive", "waiting_approval", 701),
        mkNode("n1", 1, "成员", "agent", "succeeded", 702),
      ],
    );
    const { result } = renderHook(() =>
      useConfirmReturnScroll({
        activeView: "sessions",
        isDraftActive: false,
        allSessions: [requestedSession, blueSession],
        projectedSessions: [requestedSession, blueSession],
        effectiveSelectedSession: null,
        executionMetaBySessionId: {},
        runsByDisplaySessionId: { 701: defaultRun },
        resolveDisplaySessionId: (targetSessionId) => ({
          displaySessionId: targetSessionId,
          runId: null,
          memberSessionIdToOpen: null,
        }),
        onSelectSession: vi.fn(),
        onOpenSessionById: vi.fn(async () => {}),
        onSelectPrimaryView: vi.fn(),
      }),
    );

    act(() => {
      result.current.handleSelectSession(requestedSession);
    });
    expect(consumeSessionToken(701)).not.toBeNull();
    expect(consumeTeamToken(70)).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(702)),
    ).toBeNull();

    act(() => {
      result.current.handleSelectSession(blueSession);
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(702)),
    ).toBeNull();
  });
});
