import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  readAgentTimeline,
  setAgentSessionAttention,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import * as confirmScrollIntent from "../../features/agents/single-window/confirm-return-scroll-intent";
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
import { listWorkflowRuns } from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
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
} from "./single-window-workflow-bridge-test-fixtures";
import {
  areNumberSetsEqual,
  syncClearedRequestedAttentionIds,
} from "./execution-attention-helpers";
import { useConfirmReturnScroll } from "./use-confirm-return-scroll";
import { useExecutionAttention } from "./use-execution-attention";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";
import {
  areIdSetsEqual,
  createWorkflowBridgeIdSetsStore,
  useSingleWindowWorkbenchCallbacks,
} from "./use-single-window-workbench-callbacks";

const mocks = vi.hoisted(() => ({
  windowFocusListeners: [] as Array<(event: { payload: boolean }) => void>,
  isWindowFocused: true,
  issuesProps: [] as Array<{
    onOpenAgentSession: (sessionId: number) => void;
    onOpenProjectSettingsLabels: () => void;
    onOpenProjectSettings: () => void;
  }>,
  workspaceProps: [] as Array<{
    onOpenAgentSession: (sessionId: number) => void;
  }>,
  draftProps: [] as Array<{
    onOpenSettings: () => void;
  }>,
  createProjectDialogProps: [] as Array<{
    onClose: () => void;
  }>,
  alertDialogProps: [] as Array<{
    onOpenChange: (open: boolean) => void;
  }>,
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn(async () => mocks.isWindowFocused),
    onFocusChanged: vi.fn((callback: (event: { payload: boolean }) => void) => {
      mocks.windowFocusListeners.push(callback);
      return Promise.resolve(() => {
        const index = mocks.windowFocusListeners.indexOf(callback);
        if (index >= 0) mocks.windowFocusListeners.splice(index, 1);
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
  listen: vi.fn(() => Promise.resolve(() => {})),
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
  SingleWindowDraftView: (props: { onOpenSettings: () => void }) => {
    mocks.draftProps.push({ onOpenSettings: props.onOpenSettings });
    return <div data-testid="mock-draft-view" />;
  },
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: () => <div data-testid="mock-sessions-pane" />,
  }),
);
vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: (props: {
    onOpenAgentSession: (sessionId: number) => void;
    onOpenProjectSettingsLabels: () => void;
    onOpenProjectSettings: () => void;
  }) => {
    mocks.issuesProps.push({
      onOpenAgentSession: props.onOpenAgentSession,
      onOpenProjectSettingsLabels: props.onOpenProjectSettingsLabels,
      onOpenProjectSettings: props.onOpenProjectSettings,
    });
    return <div data-testid="mock-issues-view" />;
  },
}));
vi.mock("./single-window-workspace-project-view", () => ({
  SingleWindowWorkspaceProjectView: (props: {
    mode: "code" | "changes";
    onOpenAgentSession: (sessionId: number) => void;
  }) => {
    mocks.workspaceProps.push({
      onOpenAgentSession: props.onOpenAgentSession,
    });
    return <div data-testid={`mock-workspace-${props.mode}`} />;
  },
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: () => <div data-testid="mock-terminals-activity" />,
}));
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));
vi.mock("../../features/project/create-project-dialog", () => ({
  CreateProjectDialog: (props: { onClose: () => void }) => {
    mocks.createProjectDialogProps.push({ onClose: props.onClose });
    return <div data-testid="mock-create-project-dialog" />;
  },
}));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: (props: { onOpenChange: (open: boolean) => void }) => {
    mocks.alertDialogProps.push({ onOpenChange: props.onOpenChange });
    return <div data-testid="mock-alert-dialog" />;
  },
}));

function emitWindowFocus(focused: boolean): void {
  mocks.isWindowFocused = focused;
  for (const listener of [...mocks.windowFocusListeners]) {
    listener({ payload: focused });
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SingleWindowWorkbenchApp 焦点零级联与引用稳定化", () => {
  const originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  beforeEach(() => {
    vi.clearAllMocks();
    confirmScrollIntent.resetConfirmReturnScrollIntentsForTests();
    resetIssuePageStateCacheForTests();
    mocks.windowFocusListeners.length = 0;
    mocks.isWindowFocused = true;
    mocks.issuesProps.length = 0;
    mocks.workspaceProps.length = 0;
    mocks.draftProps.length = 0;
    mocks.createProjectDialogProps.length = 0;
    mocks.alertDialogProps.length = 0;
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
    vi.restoreAllMocks();
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
  });

  it("窗口焦点 true -> false -> true 时 SingleWindowWorkbenchApp 重渲染次数为 0", async () => {
    let workbenchRenderCount = 0;
    const onRender = () => {
      workbenchRenderCount += 1;
    };

    render(
      <I18nProvider fixedLocale="zh">
        <Profiler id="workbench" onRender={onRender}>
          <SingleWindowWorkbenchApp />
        </Profiler>
      </I18nProvider>,
    );
    await screen.findByTestId("mock-issues-view");
    await settle();

    const rendersBeforeFocusToggle = workbenchRenderCount;

    act(() => {
      emitWindowFocus(false);
    });
    await settle();

    act(() => {
      emitWindowFocus(true);
    });
    await settle();

    expect(workbenchRenderCount).toBe(rendersBeforeFocusToggle);
  });

  it("即使 useExecutionAttention 早于 useConfirmReturnScroll 订阅，焦点 false -> true 仍先发出返回滚动意图再清零软待确认", async () => {
    const callOrder: string[] = [];
    const session = makeStandaloneSession({
      sessionId: 101,
      title: "待确认会话",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });
    const scrollSpy = vi
      .spyOn(confirmScrollIntent, "requestConfirmReturnScroll")
      .mockImplementation(() => 1);
    scrollSpy.mockImplementation((key) => {
      callOrder.push(`scroll:${key}`);
      return 1;
    });
    const onClearRequestedAttention = vi.fn(() => {
      callOrder.push("clear-requested");
    });

    const emptyMeta = {};
    const emptyRuns = {};
    const resolveDisplaySessionId = (id: number) => ({
      displaySessionId: id,
      runId: null,
      memberSessionIdToOpen: null,
    });
    const noop = vi.fn();
    const noopAsync = vi.fn(async () => {});

    const { unmount } = renderHook(
      ({ sessions }: { sessions: AgentSessionListItem[] }) => {
        const attention = useExecutionAttention({
          sessions,
          activeView: "sessions",
          selectedSessionId: 101,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention,
        });
        useConfirmReturnScroll({
          activeView: "sessions",
          isDraftActive: false,
          allSessions: sessions,
          projectedSessions: sessions,
          effectiveSelectedSession: sessions[0] ?? null,
          attentionContext: attention.attentionContext,
          executionMetaBySessionId: emptyMeta,
          runsByDisplaySessionId: emptyRuns,
          resolveDisplaySessionId,
          onSelectSession: noop,
          onOpenSessionById: noopAsync,
          onSelectPrimaryView: noop,
        });
        return attention;
      },
      { initialProps: { sessions: [session] } },
    );
    await settle();

    // 先切到后台，再切回前台
    act(() => {
      emitWindowFocus(false);
    });
    await settle();
    callOrder.length = 0;

    act(() => {
      emitWindowFocus(true);
    });
    await settle();

    expect(callOrder).toEqual(["scroll:session:101", "clear-requested"]);
    unmount();
  });

  it("useSingleWindowWorkbench 的 refreshSessions 复用未变数组与条目引用，dismissNoticeError 跨无关渲染保持 ===", async () => {
    const first = makeStandaloneSession({
      sessionId: 1,
      title: "会话一",
    });
    const second = makeStandaloneSession({
      sessionId: 2,
      title: "会话二",
    });
    vi.mocked(listAgentSessions)
      .mockResolvedValueOnce({ sessions: [] })
      .mockResolvedValueOnce({ sessions: [first, second] })
      .mockResolvedValueOnce({ sessions: [{ ...first }, { ...second }] })
      .mockResolvedValueOnce({
        sessions: [{ ...first }, { ...second, title: "会话二-更新" }],
      });

    const { result, unmount } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: ({ children }) => (
        <I18nProvider fixedLocale="zh">{children}</I18nProvider>
      ),
    });
    await settle();

    await act(async () => {
      await result.current.refreshSessions();
    });
    const initialSessions = result.current.allSessions;
    const initialDismiss = result.current.dismissNoticeError;

    // 返回内容完全一致的新数组与新对象时，保留原数组引用与条目引用
    await act(async () => {
      await result.current.refreshSessions();
    });
    expect(result.current.allSessions).toBe(initialSessions);
    expect(result.current.allSessions[0]).toBe(initialSessions[0]);
    expect(result.current.allSessions[1]).toBe(initialSessions[1]);

    // 触发无关状态更新时，dismissNoticeError 引用保持 ===
    act(() => {
      result.current.handleSelectPrimaryView("code");
    });
    expect(result.current.dismissNoticeError).toBe(initialDismiss);

    // 仅 second 变化时，first 保留原条目引用，second 使用新对象
    await act(async () => {
      await result.current.refreshSessions();
    });
    expect(result.current.allSessions).not.toBe(initialSessions);
    expect(result.current.allSessions[0]).toBe(initialSessions[0]);
    expect(result.current.allSessions[1]?.title).toBe("会话二-更新");

    unmount();
  });

  it("SingleWindowWorkbenchApp 传给 Issues 与 Code 子视图的关键回调跨无关重渲染保持 ===", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp executionMetaBySessionId={{}} />
      </I18nProvider>,
    );
    await screen.findByTestId("mock-issues-view");
    await settle();

    const issuesBefore = mocks.issuesProps[mocks.issuesProps.length - 1];
    expect(issuesBefore).toBeDefined();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp
          executionMetaBySessionId={{
            999: { kind: "team", activeNodeStatus: "running" },
          }}
        />
      </I18nProvider>,
    );
    await settle();

    const issuesAfter = mocks.issuesProps[mocks.issuesProps.length - 1];
    expect(issuesAfter?.onOpenAgentSession).toBe(
      issuesBefore?.onOpenAgentSession,
    );
    expect(issuesAfter?.onOpenProjectSettingsLabels).toBe(
      issuesBefore?.onOpenProjectSettingsLabels,
    );
    expect(issuesAfter?.onOpenProjectSettings).toBe(
      issuesBefore?.onOpenProjectSettings,
    );

    // 切到代码视图验证 onOpenAgentSession 同样保持 ===
    await user.click(screen.getByRole("button", { name: "代码" }));
    await screen.findByTestId("mock-workspace-code");
    const workspaceBefore =
      mocks.workspaceProps[mocks.workspaceProps.length - 1];
    expect(workspaceBefore).toBeDefined();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp executionMetaBySessionId={{}} />
      </I18nProvider>,
    );
    await settle();

    const workspaceAfter =
      mocks.workspaceProps[mocks.workspaceProps.length - 1];
    expect(workspaceAfter?.onOpenAgentSession).toBe(
      workspaceBefore?.onOpenAgentSession,
    );
  });

  it("areIdSetsEqual 与 createWorkflowBridgeIdSetsStore 逐项隔离三个集合并复用未变快照", () => {
    expect(areIdSetsEqual(new Set([1, 2]), new Set([1, 2]))).toBe(true);
    expect(areIdSetsEqual(new Set([1, 2]), new Set([1, 3]))).toBe(false);
    expect(areIdSetsEqual(new Set([1]), new Set([1, 2]))).toBe(false);

    const store = createWorkflowBridgeIdSetsStore();
    const initial = store.getSnapshot();
    expect(store.getServerSnapshot()).toBe(initial);

    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    // 三个集合均等价时零通知且快照引用保持 ===
    store.update(new Set(), new Set(), new Set());
    expect(store.getSnapshot()).toBe(initial);
    expect(listener).not.toHaveBeenCalled();

    // 仅 externalWaitingIds 变更
    const waiting1 = new Set([1]);
    store.update(waiting1, new Set(), new Set());
    const afterWaiting = store.getSnapshot();
    expect(afterWaiting).not.toBe(initial);
    expect(afterWaiting.externalWaitingIds).toBe(waiting1);
    expect(afterWaiting.externalSoftTriggerIds).toBe(
      initial.externalSoftTriggerIds,
    );
    expect(afterWaiting.hiddenWorkflowSessionIds).toBe(
      initial.hiddenWorkflowSessionIds,
    );
    expect(listener).toHaveBeenCalledTimes(1);

    // 仅 externalSoftTriggerIds 变更
    const soft1 = new Set([2]);
    store.update(new Set([1]), soft1, new Set());
    const afterSoft = store.getSnapshot();
    expect(afterSoft.externalWaitingIds).toBe(waiting1);
    expect(afterSoft.externalSoftTriggerIds).toBe(soft1);
    expect(afterSoft.hiddenWorkflowSessionIds).toBe(
      initial.hiddenWorkflowSessionIds,
    );
    expect(listener).toHaveBeenCalledTimes(2);

    // 仅 hiddenWorkflowSessionIds 变更
    const hidden1 = new Set([3]);
    store.update(new Set([1]), new Set([2]), hidden1);
    const afterHidden = store.getSnapshot();
    expect(afterHidden.externalWaitingIds).toBe(waiting1);
    expect(afterHidden.externalSoftTriggerIds).toBe(soft1);
    expect(afterHidden.hiddenWorkflowSessionIds).toBe(hidden1);
    expect(listener).toHaveBeenCalledTimes(3);

    // 内容未变再次 update 不触发通知
    store.update(new Set([1]), new Set([2]), new Set([3]));
    expect(store.getSnapshot()).toBe(afterHidden);
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
    store.update(new Set([9]), new Set([2]), new Set([3]));
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("handleSessionPaneInteraction 仅在 pointer 且窗口失焦时发出返回滚动意图", () => {
    const isAppWindowFocusedRef = { current: false };
    const emitConfirmScrollById = vi.fn(() => new Set<number>());
    const markSessionAttentionRead = vi.fn();
    const acknowledgeCompleted = vi.fn();
    const sourceFileRequestIdRef = { current: 0 };

    const { result } = renderHook(() =>
      useSingleWindowWorkbenchCallbacks({
        isAppWindowFocusedRef,
        emitConfirmScrollById,
        markSessionAttentionRead,
        acknowledgeCompleted,
        handleOpenSessionById: vi.fn(async () => {}),
        openStudioSection: vi.fn(),
        openSettingsSection: vi.fn(),
        setCreateProjectDraft: vi.fn(),
        dismissNoticeError: vi.fn(),
        jumpToProjectView: vi.fn(),
        setQuickJumpOpen: vi.fn(),
        handleSelectPrimaryView: vi.fn(),
        sourceFileRequestIdRef,
        setSourceFileOpenRequest: vi.fn(),
      }),
    );

    result.current.handleSessionPaneInteraction(11, "pointer");
    expect(emitConfirmScrollById).toHaveBeenCalledTimes(1);
    expect(emitConfirmScrollById).toHaveBeenCalledWith(11);
    expect(markSessionAttentionRead).toHaveBeenCalledWith(11);
    expect(acknowledgeCompleted).toHaveBeenCalledWith(11);

    emitConfirmScrollById.mockClear();
    result.current.handleSessionPaneInteraction(11, "keyboard");
    expect(emitConfirmScrollById).not.toHaveBeenCalled();

    isAppWindowFocusedRef.current = true;
    result.current.handleSessionPaneInteraction(11, "pointer");
    expect(emitConfirmScrollById).not.toHaveBeenCalled();
  });

  it("areNumberSetsEqual 与 syncClearedRequestedAttentionIds 准确区分集合差异并清理已解除 requested 的跟踪 ID", () => {
    expect(areNumberSetsEqual(new Set([1, 2]), new Set([1, 2]))).toBe(true);
    expect(areNumberSetsEqual(new Set([1, 2]), new Set([1, 3]))).toBe(false);
    expect(areNumberSetsEqual(new Set([1]), new Set([1, 2]))).toBe(false);

    const clearedIds = new Set([1, 2]);
    syncClearedRequestedAttentionIds(
      [
        makeStandaloneSession({ sessionId: 1, attention: "requested" }),
        makeStandaloneSession({ sessionId: 2, attention: "none" }),
      ],
      clearedIds,
    );
    expect([...clearedIds]).toEqual([1]);
  });

  it("useConfirmReturnScroll 在真实原生焦点跃迁时逐项拦截 activeView / isDraftActive / effectiveSelectedSession", async () => {
    const sConfirm = makeStandaloneSession({
      sessionId: 101,
      title: "待确认会话",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });
    const resolveDisplaySessionId = (id: number) => ({
      displaySessionId: id,
      runId: null,
      memberSessionIdToOpen: null,
    });
    const emptyMeta = {};
    const emptyRuns = {};
    const noop = vi.fn();
    const noopAsync = vi.fn(async () => {});

    type Props = {
      activeView: "issues" | "sessions";
      isDraftActive: boolean;
      effectiveSelectedSession: AgentSessionListItem | null;
    };

    const { rerender, unmount } = renderHook(
      (props: Props) =>
        useConfirmReturnScroll({
          activeView: props.activeView,
          isDraftActive: props.isDraftActive,
          allSessions: [sConfirm],
          projectedSessions: [sConfirm],
          effectiveSelectedSession: props.effectiveSelectedSession,
          executionMetaBySessionId: emptyMeta,
          runsByDisplaySessionId: emptyRuns,
          resolveDisplaySessionId,
          onSelectSession: noop,
          onOpenSessionById: noopAsync,
          onSelectPrimaryView: noop,
        }),
      {
        initialProps: {
          activeView: "issues",
          isDraftActive: false,
          effectiveSelectedSession: sConfirm,
        } as Props,
      },
    );
    await settle();

    // 1) 非 sessions 视图
    act(() => {
      emitWindowFocus(false);
    });
    act(() => {
      emitWindowFocus(true);
    });
    expect(
      confirmScrollIntent.peekConfirmReturnScrollToken(
        confirmScrollIntent.sessionConfirmReturnScrollKey(101),
      ),
    ).toBeNull();

    // 2) 草稿态
    rerender({
      activeView: "sessions",
      isDraftActive: true,
      effectiveSelectedSession: sConfirm,
    });
    act(() => {
      emitWindowFocus(false);
    });
    act(() => {
      emitWindowFocus(true);
    });
    expect(
      confirmScrollIntent.peekConfirmReturnScrollToken(
        confirmScrollIntent.sessionConfirmReturnScrollKey(101),
      ),
    ).toBeNull();

    // 3) 无选中会话
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: null,
    });
    act(() => {
      emitWindowFocus(false);
    });
    act(() => {
      emitWindowFocus(true);
    });
    expect(
      confirmScrollIntent.peekConfirmReturnScrollToken(
        confirmScrollIntent.sessionConfirmReturnScrollKey(101),
      ),
    ).toBeNull();

    // 4) 全部条件满足时发出意图
    rerender({
      activeView: "sessions",
      isDraftActive: false,
      effectiveSelectedSession: sConfirm,
    });
    act(() => {
      emitWindowFocus(false);
    });
    act(() => {
      emitWindowFocus(true);
    });
    expect(
      confirmScrollIntent.peekConfirmReturnScrollToken(
        confirmScrollIntent.sessionConfirmReturnScrollKey(101),
      ),
    ).not.toBeNull();

    unmount();
  });

  it("useExecutionAttention 隔离 shimmer 变更、soft 变更与 focusedSessionId 切换清零 requested", async () => {
    const baseSession = makeStandaloneSession({
      sessionId: 101,
      title: "会话101",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const onClearRequestedAttention = vi.fn();

    type Props = {
      sessions: AgentSessionListItem[];
      activeView: "issues" | "sessions";
      selectedSessionId: number | null;
      externalWaitingConfirmSessionIds?: ReadonlySet<number>;
      externalSoftConfirmTriggerSessionIds?: ReadonlySet<number>;
    };

    const { result, rerender, unmount } = renderHook(
      (props: Props) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: props.activeView,
          selectedSessionId: props.selectedSessionId,
          isDraftActive: false,
          projectScope: "all",
          externalWaitingConfirmSessionIds:
            props.externalWaitingConfirmSessionIds,
          externalSoftConfirmTriggerSessionIds:
            props.externalSoftConfirmTriggerSessionIds,
          onClearRequestedAttention,
        }),
      {
        initialProps: {
          sessions: [baseSession],
          activeView: "issues",
          selectedSessionId: null,
        } as Props,
      },
    );
    await settle();

    // 仅 shimmer 变化（soft 保持为空集合）
    rerender({
      sessions: [baseSession],
      activeView: "issues",
      selectedSessionId: null,
      externalWaitingConfirmSessionIds: new Set([101]),
    });
    expect(result.current.unreadAttentionSessionIds.has(101)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(101),
    ).toBe(false);

    // 仅 soft 变化（shimmer 保持为 {101}）
    rerender({
      sessions: [baseSession],
      activeView: "issues",
      selectedSessionId: null,
      externalWaitingConfirmSessionIds: new Set([101]),
      externalSoftConfirmTriggerSessionIds: new Set([101]),
    });
    expect(result.current.unreadAttentionSessionIds.has(101)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(101),
    ).toBe(true);

    // 窗口持续聚焦下从 null 切到 requested 会话时触发清零
    const requestedSession = {
      ...baseSession,
      attention: "requested" as const,
    };
    rerender({
      sessions: [requestedSession],
      activeView: "sessions",
      selectedSessionId: null,
    });
    onClearRequestedAttention.mockClear();

    rerender({
      sessions: [requestedSession],
      activeView: "sessions",
      selectedSessionId: 101,
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);
    expect(onClearRequestedAttention).toHaveBeenCalledWith(requestedSession);

    unmount();
  });
});
