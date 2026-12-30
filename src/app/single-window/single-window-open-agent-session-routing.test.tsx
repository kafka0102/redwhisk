import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../../features/agents/agent-control-events";
import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { OPEN_AGENT_SESSION_EVENT } from "../../features/agents/session-notifications/session-monitor-commands";
import {
  resetConfirmReturnScrollIntentsForTests,
  peekConfirmReturnScrollToken,
  sessionConfirmReturnScrollKey,
} from "../../features/agents/single-window/confirm-return-scroll-intent";
import {
  getProjectIcon,
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getUpdateStatus } from "../../shared/commands/app-update-commands";
import {
  syncAttentionSnapshot,
  type AttentionSnapshot,
  type SyncAttentionSnapshotInput,
} from "../../shared/commands/attention-commands";
import {
  listWorkflowRuns,
  type WorkflowRunDetail,
} from "../../shared/commands/workflow-run-commands";
import { useSingleWindowWorkflowBridge } from "../../features/agents/workflow-run/use-single-window-workflow-bridge";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
}));

const sessionFixtureState = vi.hoisted(() => ({
  sessions: [] as AgentSessionListItem[],
  runs: [] as WorkflowRunDetail[],
}));

const paneCapture = vi.hoisted(() => ({
  selectedSessionId: null as number | null,
  requestedMemberTab: null as {
    displaySessionId: number;
    memberSessionId: number;
    seq: number;
  } | null,
  memberTabsBySessionId: {} as Record<number, Array<{ sessionId: number }>>,
}));

const completionOverride = vi.hoisted(() => ({
  softUnreadSyntheticIds: null as ReadonlySet<number> | null,
  acknowledgedIds: [] as number[],
}));

function emitTauriEvent(eventName: string, payload: unknown): void {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

vi.mock(
  "../../features/agents/workflow-run/use-workflow-completion-attention",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../features/agents/workflow-run/use-workflow-completion-attention")
      >();
    return {
      ...actual,
      useWorkflowCompletionAttention: (
        opts: Parameters<typeof actual.useWorkflowCompletionAttention>[0],
      ) => {
        const res = actual.useWorkflowCompletionAttention(opts);
        return {
          ...res,
          softUnreadSyntheticIds:
            completionOverride.softUnreadSyntheticIds ??
            res.softUnreadSyntheticIds,
          acknowledgeCompleted: (sessionId: number) => {
            completionOverride.acknowledgedIds.push(sessionId);
            if (completionOverride.softUnreadSyntheticIds?.has(sessionId)) {
              const next = new Set(completionOverride.softUnreadSyntheticIds);
              next.delete(sessionId);
              completionOverride.softUnreadSyntheticIds = next;
            }
            res.acknowledgeCompleted(sessionId);
          },
        };
      },
    };
  },
);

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
  isPermissionGranted: vi.fn().mockResolvedValue(false),
  removeActive: vi.fn(),
  requestPermission: vi.fn().mockResolvedValue("default"),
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
        const idx = tauriEventMocks.listeners.indexOf(entry);
        if (idx >= 0) {
          tauriEventMocks.listeners.splice(idx, 1);
        }
      });
    },
  ),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

vi.mock("../../shared/commands/app-update-commands", () => ({
  UPDATE_PROMPT_CHANGED_EVENT: "update-prompt-changed",
  dismissUpdatePrompt: vi.fn(),
  getUpdateStatus: vi.fn(),
}));

vi.mock("../../shared/commands/attention-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../shared/commands/attention-commands")>();
  return {
    ...actual,
    syncAttentionSnapshot: vi.fn(
      async (
        input: SyncAttentionSnapshotInput,
      ): Promise<AttentionSnapshot> => ({
        ...input,
        revision: 1,
      }),
    ),
  };
});

vi.mock("../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../shared/commands/workflow-run-commands")>();
  return {
    ...actual,
    listWorkflowRuns: vi.fn(async () => ({ runs: sessionFixtureState.runs })),
  };
});

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  readAgentTimeline: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("../../features/issues/issue-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../features/issues/issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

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

vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn().mockResolvedValue({
    terminals: [],
    shellFailures: [],
  }),
}));

vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues-view" />,
}));

vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: (props: {
      selectedSession: AgentSessionListItem | null;
      requestedMemberTab?: {
        displaySessionId: number;
        memberSessionId: number;
        seq: number;
      } | null;
      memberTabsBySessionId?: Record<number, Array<{ sessionId: number }>>;
    }) => {
      paneCapture.selectedSessionId = props.selectedSession?.sessionId ?? null;
      paneCapture.requestedMemberTab = props.requestedMemberTab ?? null;
      paneCapture.memberTabsBySessionId = props.memberTabsBySessionId ?? {};
      return (
        <div data-testid="mock-sessions-pane">
          SessionPane:{props.selectedSession?.sessionId ?? "none"}
          {props.requestedMemberTab
            ? `|member:${props.requestedMemberTab.displaySessionId}:${props.requestedMemberTab.memberSessionId}`
            : ""}
        </div>
      );
    },
  }),
);

vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

vi.mock("../../features/studio/studio-activity", () => ({
  StudioActivity: () => <div data-testid="mock-studio-activity" />,
}));

function makeWorkflowRun(
  id: number,
  overrides: Partial<WorkflowRunDetail["run"]>,
  nodes: Array<{
    nodeId: string;
    status: "running" | "waiting_approval" | "succeeded" | "failed";
    sessionId?: number | null;
  }>,
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 400 + id,
      workflowNameSnapshot: `交付流 ${id}`,
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { workflow: {}, team: {}, members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      status: "running",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? "n0",
      anchorSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1000,
      updatedAt: 2000,
      finishedAt: null,
      ...overrides,
    },
    nodes: nodes.map((node, index) => ({
      id: index + 1,
      runId: id,
      nodeId: node.nodeId,
      nodeOrder: index,
      name: `节点 ${index}`,
      nodeType: node.sessionId ? "agent" : "approval",
      status: node.status,
      attempt: 1,
      reworkCount: 0,
      maxReworks: 1,
      memberNameSnapshot: `成员 ${index}`,
      agentTypeSnapshot: "claude",
      sessionId: node.sessionId ?? null,
      waitingReason:
        node.status === "waiting_approval" ? "approval_gate" : null,
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 2000,
    })),
  } as unknown as WorkflowRunDetail;
}

describe("SingleWindowWorkbenchApp OPEN_AGENT_SESSION_EVENT 路由与 AttentionHub 同步", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfirmReturnScrollIntentsForTests();
    tauriEventMocks.listeners.length = 0;
    paneCapture.selectedSessionId = null;
    paneCapture.requestedMemberTab = null;
    paneCapture.memberTabsBySessionId = {};
    completionOverride.softUnreadSyntheticIds = null;
    completionOverride.acknowledgedIds = [];
    sessionFixtureState.runs = [];
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Alpha Session",
        status: "running",
        isTurnRunning: false,
        pendingPermissionCount: 0,
      }),
      makeStandaloneSession({
        sessionId: 201,
        projectId: 2,
        projectName: "beta-repo",
        title: "Beta Session",
        status: "running",
        isTurnRunning: true,
        pendingPermissionCount: 0,
      }),
    ];

    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "alpha-repo"),
        makeSingleWindowProjectItem(2, "beta-repo"),
      ],
    });
    vi.mocked(listAgentSessions).mockImplementation(async () => ({
      sessions: sessionFixtureState.sessions,
    }));
    vi.mocked(listWorkflowRuns).mockImplementation(async () => ({
      runs: sessionFixtureState.runs,
    }));
    vi.mocked(getProjectIcon).mockImplementation(async ({ projectId }) => ({
      projectId,
      dataUri: null,
    }));
    vi.mocked(getUpdateStatus).mockResolvedValue({
      shouldShowPrompt: false,
      currentVersion: "0.0.23",
      hasUpdate: false,
      latestVersion: null,
      releaseUrl: null,
      ignoredVersion: null,
      snoozeUntil: null,
      checkedAt: null,
      errorCode: null,
    });
  });

  it("OPEN_AGENT_SESSION_EVENT 打开 Workflow 成员子会话时展开并激活成员 Tab，且打开普通待确认会话触发 confirmReturnScroll", async () => {
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Ordinary Confirm",
        status: "running",
        isTurnRunning: false,
        pendingPermissionCount: 1,
      }),
      makeStandaloneSession({
        sessionId: 500,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Anchor Session",
        status: "running",
        isTurnRunning: true,
        sessionKind: "workflow_node",
        workflowRunNodeId: "run:50:n0:1",
      }),
      makeStandaloneSession({
        sessionId: 502,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Member Session",
        status: "running",
        isTurnRunning: true,
        sessionKind: "workflow_node",
        workflowRunNodeId: "run:50:n1:1",
      }),
    ];
    sessionFixtureState.runs = [
      makeWorkflowRun(
        50,
        {
          projectId: 1,
          anchorSessionId: 500,
          status: "running",
          activeNodeId: "n1",
        },
        [
          { nodeId: "n0", status: "succeeded", sessionId: 500 },
          { nodeId: "n1", status: "running", sessionId: 502 },
        ],
      ),
    ];

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByTestId("mock-issues-view");
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (l) => l.eventName === OPEN_AGENT_SESSION_EVENT,
        ),
      ).toBe(true);
    });

    // 1) 普通待确认会话（pendingPermissionCount=1 水合）
    await waitFor(() => {
      expect(syncAttentionSnapshot).toHaveBeenCalled();
      const calls = vi.mocked(syncAttentionSnapshot).mock.calls;
      const last = calls[calls.length - 1][0];
      expect(last.badgeCount).toBe(1);
      expect(last.items[0].sessionId).toBe(101);
      expect(last.items[0].kind).toBe("permission_requested");
    });

    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: 101,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:101",
      );
    });
    expect(
      peekConfirmReturnScrollToken(sessionConfirmReturnScrollKey(101)),
    ).not.toBeNull();

    // 2) Workflow 成员子会话 502 -> 展开主卡 500 并激活成员 Tab 502
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: 502,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:500|member:500:502",
      );
    });
    expect(
      paneCapture.memberTabsBySessionId[500]?.map((t) => t.sessionId),
    ).toContain(502);
  });

  it("OPEN_AGENT_SESSION_EVENT 打开合成 -run.id 卡时清草稿、跨单项目自动切回 all 并消数", async () => {
    const user = userEvent.setup();
    completionOverride.softUnreadSyntheticIds = new Set([-30]);
    sessionFixtureState.runs = [
      makeWorkflowRun(
        30,
        {
          projectId: 1,
          anchorSessionId: null,
          status: "completed",
          activeNodeId: "n0",
        },
        [{ nodeId: "n0", status: "succeeded", sessionId: null }],
      ),
    ];

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByTestId("mock-issues-view");
    await user.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByTestId("mock-sessions-pane");

    // 切换到项目 2 单项目范围
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    await user.click(await screen.findByRole("button", { name: "beta-repo" }));
    // 确认切到单项目 beta-repo
    expect(
      screen.getByRole("button", { name: "beta-repo (切换项目范围)" }),
    ).toBeInTheDocument();
    // 打开项目 2 草稿视图
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(await screen.findByTestId("mock-draft-view")).toBeInTheDocument();

    // 通过 OPEN_AGENT_SESSION_EVENT 打开项目 1 的合成卡 -30
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: -30,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:-30",
      );
    });
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "所有项目" }),
    ).toBeInTheDocument();
    expect(completionOverride.acknowledgedIds).toContain(-30);
    await waitFor(() => {
      const calls = vi.mocked(syncAttentionSnapshot).mock.calls;
      const last = calls[calls.length - 1][0];
      expect(last.badgeCount).toBe(0);
    });
  });

  it("OPEN_AGENT_SESSION_EVENT 合成 -run.id 冷缓存先 refreshRuns，命中后打开，仍缺失时报错", async () => {
    sessionFixtureState.runs = [];
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByTestId("mock-issues-view");
    await waitFor(() => {
      expect(
        tauriEventMocks.listeners.some(
          (l) => l.eventName === OPEN_AGENT_SESSION_EVENT,
        ),
      ).toBe(true);
    });

    // 1) 冷缓存刷新后命中 -77
    sessionFixtureState.runs = [
      makeWorkflowRun(
        77,
        { projectId: 1, anchorSessionId: null, status: "waiting_approval" },
        [{ nodeId: "n0", status: "waiting_approval", sessionId: null }],
      ),
    ];
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: -77,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "SessionPane:-77",
      );
    });

    // 2) 冷缓存刷新后仍缺失 -999 -> 报错弹窗
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 1,
        sessionId: -999,
      });
    });
    expect(
      await screen.findByText("未找到会话 #-999，可能已被删除。"),
    ).toBeInTheDocument();
  });

  it("pendingPermissionCount 刚 resolve 后不因旧列表回魂，且 syncAttentionSnapshot 失败静默并去重", async () => {
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Alpha Perm",
        status: "running",
        isTurnRunning: true,
        pendingPermissionCount: 1,
      }),
    ];
    vi.mocked(syncAttentionSnapshot).mockRejectedValue(new Error("ipc failed"));

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await screen.findByTestId("mock-issues-view");
    const execButton = screen.getByRole("button", { name: "执行" });
    await waitFor(() => {
      expect(
        execButton.querySelector(".activity-bar__badge")?.textContent,
      ).toBe("1");
    });

    const callsBeforeResolve = vi.mocked(syncAttentionSnapshot).mock.calls
      .length;
    expect(callsBeforeResolve).toBeGreaterThan(0);

    // 模拟 permission_resolved 事件（列表尚未刷新，pendingPermissionCount 仍为 1）
    act(() => {
      const envelope: AgentSessionControlEventEnvelope = {
        projectId: 1,
        sessionId: 101,
        seq: 1,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-101",
        },
      };
      emitTauriEvent(AGENT_SESSION_CONTROL_EVENT, envelope);
    });

    await waitFor(() => {
      expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    });
    await waitFor(() => {
      const calls = vi.mocked(syncAttentionSnapshot).mock.calls;
      expect(calls.length).toBeGreaterThan(callsBeforeResolve);
      expect(calls[calls.length - 1][0].badgeCount).toBe(0);
    });
    // UI 未因 syncAttentionSnapshot reject 而崩坏
    expect(screen.getByTestId("mock-issues-view")).toBeInTheDocument();
  });

  it("useSingleWindowWorkflowBridge 打开合成卡时隔离 projectScope=all 与同项目不重置，且省略可选回调不抛错", async () => {
    const onResetProjectScopeToAll = vi.fn();
    const onClearDraftSession = vi.fn();
    sessionFixtureState.runs = [
      makeWorkflowRun(
        88,
        { projectId: 1, anchorSessionId: null, status: "waiting_approval" },
        [{ nodeId: "n0", status: "waiting_approval", sessionId: null }],
      ),
    ];
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result, rerender } = renderHook(
      (props: { projectScope: "all" | number; withCallbacks: boolean }) =>
        useSingleWindowWorkflowBridge({
          projects: [
            { id: 1, hiddenInAll: false },
            { id: 2, hiddenInAll: false },
          ],
          allSessions: [],
          selectedSessionId: null,
          activeView: "sessions",
          isDraftActive: false,
          projectScope: props.projectScope,
          unreadAttentionSessionIds: new Set(),
          attentionBadgeCount: 0,
          setSelectedSessionId: vi.fn(),
          onSelectRealSession: vi.fn(),
          onOpenRealSessionById: vi.fn(async () => {}),
          onActivateSessionsView: vi.fn(),
          onTouchProjectMru: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          loadLocalIssues: vi.fn(async () => []),
          onNoticeError: vi.fn(),
          ...(props.withCallbacks
            ? { onClearDraftSession, onResetProjectScopeToAll }
            : {}),
        }),
      {
        wrapper,
        initialProps: {
          projectScope: "all" as "all" | number,
          withCallbacks: true,
        },
      },
    );

    await waitFor(() => {
      expect(result.current.runsByDisplaySessionId[-88]).toBeDefined();
    });

    // 1) projectScope === "all" -> 清草稿但不调 onResetProjectScopeToAll
    await act(async () => {
      await result.current.handleOpenSessionById(-88);
    });
    expect(onClearDraftSession).toHaveBeenCalledTimes(1);
    expect(onResetProjectScopeToAll).not.toHaveBeenCalled();

    // 2) projectScope === 1 (同项目) -> 不调 onResetProjectScopeToAll
    rerender({ projectScope: 1, withCallbacks: true });
    await act(async () => {
      await result.current.handleOpenSessionById(-88);
    });
    expect(onResetProjectScopeToAll).not.toHaveBeenCalled();

    // 3) 跨项目且省略可选回调 -> 不抛错
    rerender({ projectScope: 2, withCallbacks: false });
    await expect(
      act(async () => {
        await result.current.handleOpenSessionById(-88);
      }),
    ).resolves.not.toThrow();
  });

  it("useSingleWindowWorkflowBridge 冷缓存刷新合成卡时若已绑定 anchorSessionId 则转调 onOpenRealSessionById", async () => {
    const onOpenRealSessionById = vi.fn(async () => {});
    sessionFixtureState.runs = [];
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      () =>
        useSingleWindowWorkflowBridge({
          projects: [{ id: 1, hiddenInAll: false }],
          allSessions: [],
          selectedSessionId: null,
          activeView: "sessions",
          isDraftActive: false,
          projectScope: "all",
          unreadAttentionSessionIds: new Set(),
          attentionBadgeCount: 0,
          setSelectedSessionId: vi.fn(),
          onSelectRealSession: vi.fn(),
          onOpenRealSessionById,
          onActivateSessionsView: vi.fn(),
          onTouchProjectMru: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          loadLocalIssues: vi.fn(async () => []),
          onNoticeError: vi.fn(),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(listWorkflowRuns).toHaveBeenCalled();
    });
    sessionFixtureState.runs = [
      makeWorkflowRun(
        99,
        { projectId: 1, anchorSessionId: 505, status: "running" },
        [{ nodeId: "n0", status: "running", sessionId: 505 }],
      ),
    ];
    await act(async () => {
      await result.current.handleOpenSessionById(-99);
    });
    expect(onOpenRealSessionById).toHaveBeenCalledWith(505);
    expect(completionOverride.acknowledgedIds).toContain(505);
  });
});
