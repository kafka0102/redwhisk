import {
  act,
  fireEvent,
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
import { markProgrammaticScroll } from "../../features/agents/session-pane/programmatic-scroll-guard";
import {
  useSessionAttentionInteractionHandlers,
  type SessionAttentionInteractionSource,
} from "../../features/agents/session-pane/session-attention-interaction";
import {
  peekConfirmReturnScrollToken,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
  teamCollabConfirmReturnScrollKey,
} from "../../features/agents/single-window/confirm-return-scroll-intent";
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
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  BRIDGE_DEFAULT_TEAMS,
  BRIDGE_DEFAULT_WORKFLOWS,
  makeBridgeNode as mkNode,
  makeBridgeRun as mkRun,
  makeBridgeWorkflowSession as wfSession,
} from "./single-window-workflow-bridge-test-fixtures";
import { useConfirmReturnScroll } from "./use-confirm-return-scroll";

const tauriMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  windowFocusListeners: [] as Array<(event: { payload: boolean }) => void>,
  unlisten: vi.fn(),
  isWindowFocused: true,
  capturedInteractionHandlers: [] as Array<
    | ((sessionId: number, source: SessionAttentionInteractionSource) => void)
    | undefined
  >,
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
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: function MockSessionsPane({
      selectedSession,
      onSessionPaneInteraction,
    }: {
      selectedSession: AgentSessionListItem | null;
      onSessionPaneInteraction?: (
        sessionId: number,
        source: SessionAttentionInteractionSource,
      ) => void;
    }) {
      tauriMocks.capturedInteractionHandlers.push(onSessionPaneInteraction);
      const handlers = useSessionAttentionInteractionHandlers({
        sessionId: selectedSession?.sessionId ?? 0,
        isCurrent: selectedSession !== null,
        onSessionPaneInteraction,
      });
      return (
        <div data-testid="mock-sessions-pane" tabIndex={0} {...handlers}>
          <div data-testid="mock-sessions-scroll">
            {selectedSession
              ? `SessionPane:${selectedSession.sessionId}`
              : "SessionPane:empty"}
          </div>
        </div>
      );
    },
  }),
);
vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues-view" />,
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: () => <div data-testid="mock-code-activity" />,
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: () => <div data-testid="mock-changes-activity" />,
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: () => <div data-testid="mock-terminals-activity" />,
}));
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

function emitWindowFocus(focused: boolean) {
  tauriMocks.isWindowFocused = focused;
  act(() => {
    for (const listener of [...tauriMocks.windowFocusListeners]) {
      listener({ payload: focused });
    }
  });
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

function expectThreeNumberInvariant(execButton: HTMLElement, expected: number) {
  const badgeCount = readBadgeCount(execButton);
  const confirmDotCount = readSidebarConfirmDotCount();
  const blueDotCount = readSidebarBlueDotCount();
  const reviewTab = readReviewTabState();
  expect(badgeCount).toBe(expected);
  expect(confirmDotCount).toBe(expected);
  expect(reviewTab.count).toBe(confirmDotCount + blueDotCount);
  expect(reviewTab.hasDanger).toBe(expected > 0);
}

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => metrics.scrollTop,
  });
}

describe("useConfirmReturnScroll 统一焦点源与 emitConfirmScrollForSessionById", () => {
  const originalHasFocus = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  beforeEach(() => {
    tauriMocks.windowFocusListeners.length = 0;
    tauriMocks.isWindowFocused = false;
    resetConfirmReturnScrollIntentsForTests();
  });

  afterEach(() => {
    if (originalHasFocus) {
      Object.defineProperty(document, "hasFocus", originalHasFocus);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
    resetConfirmReturnScrollIntentsForTests();
  });

  it("原生窗口焦点 false -> true 时即使 document.hasFocus()=false 也下发 confirm_bottom，且 emitConfirmScrollForSessionById 覆盖主卡/小队/橘红成员", async () => {
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => false,
    });
    const anchor = wfSession(701, {
      issueId: 70,
      issueStatus: "review",
      isTurnRunning: false,
    });
    const orangeMember = wfSession(702, {
      issueId: 70,
      issueStatus: "review",
      isTurnRunning: false,
      attention: "requested",
    });
    const run70: WorkflowRunDetail = mkRun(
      70,
      { status: "waiting_approval", anchorSessionId: 701, activeNodeId: "n1" },
      [
        mkNode("n0", 0, "设计", "interactive", "succeeded", 701),
        mkNode("n1", 1, "编码", "agent", "running", 702),
      ],
    );

    const { result } = renderHook(() =>
      useConfirmReturnScroll({
        activeView: "sessions",
        isDraftActive: false,
        allSessions: [anchor, orangeMember],
        projectedSessions: [anchor],
        effectiveSelectedSession: anchor,
        executionMetaBySessionId: {
          701: { kind: "team", activeNodeStatus: "waiting_approval" },
          702: { kind: "agent" },
        },
        runsByDisplaySessionId: { 701: run70 },
        resolveDisplaySessionId: (id) => ({
          displaySessionId: id,
          runId: null,
          memberSessionIdToOpen: null,
        }),
        onSelectSession: vi.fn(),
        onOpenSessionById: vi.fn().mockResolvedValue(undefined),
        onSelectPrimaryView: vi.fn(),
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(701)),
    ).toBeNull();

    // 切回原生聚焦（document.hasFocus 仍为 false）-> 应下发 confirm_bottom
    emitWindowFocus(true);
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(701)),
    ).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(70)),
    ).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(702)),
    ).not.toBeNull();

    resetConfirmReturnScrollIntentsForTests();

    // emitConfirmScrollForSessionById：不存在返回空集合；存在返回主卡与橘红成员并写齐三类 key
    expect(result.current.emitConfirmScrollForSessionById(9999)).toEqual(
      new Set(),
    );
    const emitted = result.current.emitConfirmScrollForSessionById(701);
    expect(emitted).toEqual(new Set([701, 702]));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(701)),
    ).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(teamCollabConfirmReturnScrollKey(70)),
    ).not.toBeNull();
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(702)),
    ).not.toBeNull();
  });
});

describe("SingleWindowWorkbenchApp 页内交互消退、未聚焦点击与三数恒等端到端测试", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    "platform",
  );
  const originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  beforeEach(() => {
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => true,
    });
    vi.clearAllMocks();
    tauriMocks.listeners.length = 0;
    tauriMocks.windowFocusListeners.length = 0;
    tauriMocks.capturedInteractionHandlers.length = 0;
    tauriMocks.isWindowFocused = true;
    resetIssuePageStateCacheForTests();
    resetConfirmReturnScrollIntentsForTests();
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
    if (originalPlatformDescriptor) {
      Object.defineProperty(
        window.navigator,
        "platform",
        originalPlatformDescriptor,
      );
    }
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
    resetConfirmReturnScrollIntentsForTests();
  });

  async function setupSingleRunningSession(sessionId = 801) {
    const user = userEvent.setup();
    const running = makeStandaloneSession({
      sessionId,
      projectId: 1,
      projectName: "redwhisk",
      agentType: "codex",
      displayMode: "json",
      title: `会话 ${sessionId}`,
      status: "running",
      isTurnRunning: true,
    });
    vi.mocked(listAgentSessions).mockResolvedValue({ sessions: [running] });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    const execButton = await screen.findByRole("button", { name: "执行" });
    await waitFor(() => {
      expect(
        tauriMocks.listeners.some(
          (item) => item.eventName === AGENT_SESSION_LIST_CHANGED_EVENT,
        ),
      ).toBe(true);
    });
    await user.click(execButton);
    const card = await screen.findByRole("button", {
      name: new RegExp(`会话 ${sessionId}`),
    });
    await user.click(card);
    await screen.findByTestId("mock-sessions-pane");
    return { user, execButton, card, running };
  }

  async function finishTurn(running: AgentSessionListItem) {
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...running, isTurnRunning: false }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: running.sessionId,
        reason: "turn_grace_finalized",
      });
    });
  }

  it("前台停留完成先亮橘红，wheel/scroll/mousedown/非修饰键变蓝且不发 confirm_bottom；程序化滚动、布局收缩、纯修饰键不误变蓝；回调引用稳定", async () => {
    const { execButton, card, running } = await setupSingleRunningSession(801);
    const initialHandler = tauriMocks.capturedInteractionHandlers[0];
    expect(typeof initialHandler).toBe("function");

    const triggerSoftConfirm = async () => {
      vi.mocked(listAgentSessions).mockResolvedValue({
        sessions: [{ ...running, isTurnRunning: true }],
      });
      act(() => {
        emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
          projectId: 1,
          sessionId: 801,
          reason: "turn_started",
        });
      });
      await waitFor(() => {
        expect(card.querySelector(".exec-dot--running")).not.toBeNull();
      });
      await finishTurn(running);
      await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
      expect(card).toHaveClass("exec-item--attention");
      expectThreeNumberInvariant(execButton, 1);
    };

    // 1. 首次完成直接亮橘红
    await finishTurn(running);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(card).toHaveClass("exec-item--attention");
    expectThreeNumberInvariant(execButton, 1);

    // 校验引用稳定
    for (const handler of tauriMocks.capturedInteractionHandlers) {
      expect(handler).toBe(initialHandler);
    }

    const scrollEl = screen.getByTestId("mock-sessions-scroll");
    const paneEl = screen.getByTestId("mock-sessions-pane");

    // 2. 纯修饰键 Meta、程序化滚动、布局收缩不误变蓝
    fireEvent.keyDown(paneEl, { key: "Meta" });
    setScrollMetrics(scrollEl, {
      scrollHeight: 1200,
      clientHeight: 300,
      scrollTop: 100,
    });
    fireEvent.scroll(scrollEl); // 建立基线
    markProgrammaticScroll(scrollEl);
    setScrollMetrics(scrollEl, {
      scrollHeight: 1200,
      clientHeight: 300,
      scrollTop: 400,
    });
    fireEvent.scroll(scrollEl);
    setScrollMetrics(scrollEl, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 350,
    });
    fireEvent.scroll(scrollEl);
    expectThreeNumberInvariant(execButton, 1);
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();

    // 3. wheel 变蓝且不发 confirm_bottom
    fireEvent.wheel(paneEl);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(card.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(card).not.toHaveClass("exec-item--attention");
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(801)),
    ).toBeNull();
    expectThreeNumberInvariant(execButton, 0);

    // 4. 用户主动 scroll 变蓝且不发 confirm_bottom
    await triggerSoftConfirm();
    setScrollMetrics(scrollEl, {
      scrollHeight: 900,
      clientHeight: 300,
      scrollTop: 200,
    });
    fireEvent.scroll(scrollEl);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(801)),
    ).toBeNull();
    expectThreeNumberInvariant(execButton, 0);

    // 5. 已聚焦 mousedown 变蓝且不发 confirm_bottom
    await triggerSoftConfirm();
    fireEvent.mouseDown(paneEl);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(801)),
    ).toBeNull();
    expectThreeNumberInvariant(execButton, 0);

    // 6. 非修饰键 keydown 变蓝且不发 confirm_bottom
    await triggerSoftConfirm();
    fireEvent.keyDown(paneEl, { key: "ArrowDown" });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(801)),
    ).toBeNull();
    expectThreeNumberInvariant(execButton, 0);
  });

  it("失焦后亮橘红 -> 切回窗口先发 confirm_bottom 再变蓝；未聚焦 click 发 confirm_bottom，未聚焦 wheel 仅变蓝不发 confirm_bottom", async () => {
    const { execButton, card, running } = await setupSingleRunningSession(802);

    // 失焦后结束 turn -> 橘红
    emitWindowFocus(false);
    await finishTurn(running);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
    expectThreeNumberInvariant(execButton, 1);

    // 切回聚焦 -> 先发 confirm_bottom 再变蓝
    emitWindowFocus(true);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(802)),
    ).not.toBeNull();
    expect(card.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expectThreeNumberInvariant(execButton, 0);

    resetConfirmReturnScrollIntentsForTests();

    // 重新运行 -> 失焦 -> 完成 -> 未聚焦 pointer 点击（不吞滚底）
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...running, isTurnRunning: true }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 802,
        reason: "turn_started",
      });
    });
    await waitFor(() => {
      expect(card.querySelector(".exec-dot--running")).not.toBeNull();
    });
    emitWindowFocus(false);
    await finishTurn(running);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));

    fireEvent.mouseDown(screen.getByTestId("mock-sessions-pane"));
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(802)),
    ).not.toBeNull();
    expectThreeNumberInvariant(execButton, 0);

    resetConfirmReturnScrollIntentsForTests();

    // 重新运行 -> 失焦 -> 完成 -> 未聚焦 wheel 仅变蓝不发 confirm_bottom
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [{ ...running, isTurnRunning: true }],
    });
    act(() => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 802,
        reason: "turn_started",
      });
    });
    await waitFor(() => {
      expect(card.querySelector(".exec-dot--running")).not.toBeNull();
    });
    emitWindowFocus(false);
    await finishTurn(running);
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));

    fireEvent.wheel(screen.getByTestId("mock-sessions-pane"));
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(802)),
    ).toBeNull();
    expectThreeNumberInvariant(execButton, 0);
  });

  it("负数合成卡 -run.id 完成后页内滚动变蓝归零（不调 setAgentSessionAttention），硬阻塞交互仅停扫光保橘红与角标", async () => {
    const user = userEvent.setup();
    const hardSession = makeStandaloneSession({
      sessionId: 803,
      projectId: 1,
      projectName: "redwhisk",
      displayMode: "json",
      title: "硬阻塞会话",
      status: "running",
      isTurnRunning: true,
    });
    const run90Running = mkRun(
      90,
      {
        issueId: 90,
        workflowNameSnapshot: "合成完成流",
        status: "running",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [
        {
          ...mkNode("n0", 0, "执行", "agent", "running", null),
          runId: 90,
        },
      ],
    );
    const run90Completed = mkRun(
      90,
      {
        issueId: 90,
        workflowNameSnapshot: "合成完成流",
        status: "completed",
        anchorSessionId: null,
        activeNodeId: "n0",
      },
      [
        {
          ...mkNode("n0", 0, "执行", "agent", "succeeded", null),
          runId: 90,
        },
      ],
    );
    vi.mocked(listAgentSessions).mockResolvedValue({ sessions: [hardSession] });
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [run90Running] });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    const execButton = await screen.findByRole("button", { name: "执行" });
    await waitFor(() => {
      expect(
        tauriMocks.listeners.some(
          (item) => item.eventName === WORKFLOW_RUN_UPDATED_EVENT,
        ),
      ).toBe(true);
    });
    await user.click(execButton);
    const synCard = await screen.findByRole("button", { name: /合成完成流/ });
    await user.click(synCard);

    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [run90Completed] });
    act(() => {
      emitTauriEvent(WORKFLOW_RUN_UPDATED_EVENT, {
        projectId: 1,
        issueId: 90,
        runId: 90,
      });
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
    expect(synCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expectThreeNumberInvariant(execButton, 1);

    fireEvent.wheel(screen.getByTestId("mock-sessions-pane"));
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(0));
    expect(synCard.querySelector(".exec-dot--in-progress")).not.toBeNull();
    expect(setAgentSessionAttention).not.toHaveBeenCalled();
    expectThreeNumberInvariant(execButton, 0);

    // 切到硬阻塞会话后失焦再触发 permission_requested，使硬阻塞进入扫光态；页内交互仅停扫光保橘红与角标=1
    const hardCard = screen.getByRole("button", { name: /硬阻塞会话/ });
    await user.click(hardCard);
    emitWindowFocus(false);
    act(() => {
      emitPermissionRequested(803, 1);
    });
    await waitFor(() => expect(readBadgeCount(execButton)).toBe(1));
    expect(hardCard).toHaveClass("exec-item--attention");

    fireEvent.mouseDown(screen.getByTestId("mock-sessions-pane"));
    await waitFor(() => {
      expect(hardCard).not.toHaveClass("exec-item--attention");
    });
    expect(hardCard.querySelector(".exec-dot--confirm")).not.toBeNull();
    expectThreeNumberInvariant(execButton, 1);
  });
});
