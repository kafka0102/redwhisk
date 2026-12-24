import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { SingleWindowProjectScope } from "../single-window/single-window-session-grouping";
import {
  useSingleWindowWorkflowBridge,
  type UseSingleWindowWorkflowBridgeOptions,
} from "./use-single-window-workflow-bridge";

const listeners = vi.hoisted(
  () =>
    [] as Array<{ eventName: string; cb: (e: { payload: unknown }) => void }>,
);
const completionOverride = vi.hoisted(() => ({
  softUnreadSyntheticIds: null as ReadonlySet<number> | null,
}));

vi.mock("./use-workflow-completion-attention", async (orig) => {
  const actual =
    await orig<typeof import("./use-workflow-completion-attention")>();
  return {
    ...actual,
    useWorkflowCompletionAttention: (
      opts: Parameters<typeof actual.useWorkflowCompletionAttention>[0],
    ) => {
      const res = actual.useWorkflowCompletionAttention(opts);
      return completionOverride.softUnreadSyntheticIds
        ? {
            ...res,
            softUnreadSyntheticIds: completionOverride.softUnreadSyntheticIds,
          }
        : res;
    },
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((eventName: string, cb: (e: { payload: unknown }) => void) => {
    const entry = { eventName, cb };
    listeners.push(entry);
    return Promise.resolve(() => {
      const idx = listeners.indexOf(entry);
      if (idx >= 0) listeners.splice(idx, 1);
    });
  }),
}));
vi.mock("../../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<
    typeof import("../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRuns: vi.fn(),
}));
vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn().mockResolvedValue({ workflows: [] }),
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn().mockResolvedValue({ teams: [] }),
}));

const listRunsMock = vi.mocked(listWorkflowRuns);

function mkNode(
  nodeId: string,
  status: WorkflowRunNodeRecord["status"],
  sessionId: number | null = null,
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 30,
    nodeId,
    nodeOrder: 0,
    name: "审批",
    nodeType: sessionId ? "agent" : "approval",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    memberNameSnapshot: null,
    agentTypeSnapshot: "claude",
    sessionId,
    waitingReason: status === "waiting_approval" ? "approval_gate" : null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 2000,
  } as unknown as WorkflowRunNodeRecord;
}

function mkRun(
  id: number,
  overrides: Partial<WorkflowRunDetail["run"]>,
  nodes: WorkflowRunNodeRecord[],
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "交付流",
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { workflow: {}, team: {}, members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      status: "waiting_approval",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? "n0",
      anchorSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1000,
      updatedAt: 2000,
      ...overrides,
    },
    nodes: nodes.map((n) => ({ ...n, runId: id })),
  } as unknown as WorkflowRunDetail;
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

function makeOptions(
  overrides: Partial<UseSingleWindowWorkflowBridgeOptions> = {},
): UseSingleWindowWorkflowBridgeOptions {
  return {
    projects: [
      { id: 1, hiddenInAll: false },
      { id: 2, hiddenInAll: true },
    ],
    allSessions: [],
    selectedSessionId: null,
    activeView: "sessions",
    isDraftActive: false,
    projectScope: "all" as SingleWindowProjectScope,
    unreadAttentionSessionIds: new Set(),
    attentionBadgeCount: 0,
    setSelectedSessionId: vi.fn(),
    onSelectRealSession: vi.fn(),
    onOpenRealSessionById: vi.fn().mockResolvedValue(undefined),
    onActivateSessionsView: vi.fn(),
    onTouchProjectMru: vi.fn(),
    refreshSessions: vi.fn().mockResolvedValue([]),
    loadLocalIssues: vi.fn().mockResolvedValue([]),
    onNoticeError: vi.fn(),
    ...overrides,
  };
}

describe("useSingleWindowWorkflowBridge 隔离门控", () => {
  beforeEach(() => {
    listeners.length = 0;
    completionOverride.softUnreadSyntheticIds = null;
    listRunsMock.mockReset().mockResolvedValue({ runs: [] });
  });

  it("handleOpenMemberTab 在 detail 不存在时安全空操作且不更新 requestedMemberTab", async () => {
    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions(), wrapper },
    );
    await waitFor(() => expect(listRunsMock).toHaveBeenCalled());

    act(() => {
      result.current.sessionsPaneProps.onOpenMemberTab(9999, 501);
    });

    expect(result.current.sessionsPaneProps.requestedMemberTab).toBeNull();
    expect(result.current.sessionsPaneProps.memberTabsBySessionId).toEqual({});
  });

  it("正数 anchorSessionId 的 waiting_approval/failed Run 不被重复计入合成未读角标", async () => {
    const anchorSession = makeAgentSession({
      sessionId: 100,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:40:node:n0:attempt:1",
    });
    listRunsMock.mockResolvedValue({
      runs: [
        mkRun(40, { anchorSessionId: 100, status: "failed" }, [
          mkNode("n0", "failed", 100),
        ]),
      ],
    });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: makeOptions({
          allSessions: [anchorSession],
          unreadAttentionSessionIds: new Set([100]),
          attentionBadgeCount: 1,
        }),
        wrapper,
      },
    );

    await waitFor(() =>
      expect(result.current.externalWaitingConfirmSessionIds.has(100)).toBe(
        true,
      ),
    );
    expect(result.current.attentionBadgeCount).toBe(1);
    expect([...result.current.unreadAttentionSessionIds]).toEqual([100]);
  });

  it("projectScope=all 过滤 hiddenInAll 项目未读角标，切至特定项目可见，切离后清零 effectiveSelectedSession", async () => {
    const runVisible = mkRun(30, { projectId: 1 }, [
      mkNode("n0", "waiting_approval"),
    ]);
    const runHidden = mkRun(31, { projectId: 2, issueId: 41 }, [
      mkNode("n0", "waiting_approval"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runVisible, runHidden] });

    const { result, rerender } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions({ projectScope: "all" }), wrapper },
    );

    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(2),
    );
    expect(result.current.attentionBadgeCount).toBe(1);

    rerender(makeOptions({ projectScope: 2 }));
    expect(result.current.attentionBadgeCount).toBe(1);
    act(() => {
      const hiddenSession = result.current.projectedSessions.find(
        (s) => s.sessionId === -31,
      )!;
      result.current.handleSelectSession(hiddenSession);
    });
    expect(result.current.effectiveSelectedSession?.sessionId).toBe(-31);

    rerender(makeOptions({ projectScope: 1 }));
    expect(result.current.effectiveSelectedSession).toBeNull();
  });

  it("选中合成会话 -30 时切出 sessions 或进入草稿态，新进入待确认态不被错误清零", async () => {
    const runningRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const waitingRun = mkRun(30, { status: "waiting_approval" }, [
      mkNode("n0", "waiting_approval"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runningRun] });

    const { result, rerender } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions(), wrapper },
    );

    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );
    act(() => {
      result.current.handleSelectSession(result.current.projectedSessions[0]);
    });
    expect(result.current.effectiveSelectedSessionId).toBe(-30);

    // 切到 issues 视图后该 Run 转入 waiting_approval：角标应计为 1，不能被错误清零
    rerender(makeOptions({ activeView: "issues" }));
    listRunsMock.mockResolvedValue({ runs: [waitingRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() => expect(result.current.attentionBadgeCount).toBe(1));

    // 回到 sessions 但处于草稿态 isDraftActive=true：角标仍保持 1
    rerender(makeOptions({ activeView: "sessions", isDraftActive: true }));
    expect(result.current.attentionBadgeCount).toBe(1);

    // 退出草稿态且位于 sessions：聚焦到 -30 后仅停扫光，硬阻塞期间角标仍保持 1
    rerender(makeOptions({ activeView: "sessions", isDraftActive: false }));
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);

    // Run 退出 waiting_approval 后角标归零
    listRunsMock.mockResolvedValue({ runs: [runningRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() => expect(result.current.attentionBadgeCount).toBe(0));
    expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(
      false,
    );
  });

  it("透传 pendingPermissionSessionIds 使隐藏成员权限待处理点亮主卡与合成卡，并暴露 hiddenSessionIds", async () => {
    const anchor = makeAgentSession({
      sessionId: 501,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:50:node:n0:attempt:1",
    });
    const child = makeAgentSession({
      sessionId: 502,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:50:node:n1:attempt:1",
    });
    const synChild = makeAgentSession({
      sessionId: 512,
      projectId: 1,
      issueId: 41,
      status: "running",
      workflowRunNodeId: "run:51:node:n1:attempt:1",
    });
    listRunsMock.mockResolvedValue({
      runs: [
        mkRun(50, { anchorSessionId: 501, status: "running" }, [
          mkNode("n0", "succeeded", 501),
          mkNode("n1", "running", 502),
        ]),
        mkRun(51, { issueId: 41, anchorSessionId: null, status: "running" }, [
          mkNode("n0", "running", null),
          mkNode("n1", "running", 512),
        ]),
      ],
    });

    const baseOpts = { allSessions: [anchor, child, synChild] };
    const { result, rerender } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions(baseOpts), wrapper },
    );

    await waitFor(() =>
      expect(result.current.projectedSessions.map((s) => s.sessionId)).toEqual([
        -51, 501,
      ]),
    );
    expect([...result.current.hiddenSessionIds].sort((a, b) => a - b)).toEqual([
      502, 512,
    ]);
    expect(result.current.externalWaitingConfirmSessionIds.has(501)).toBe(
      false,
    );
    expect(result.current.externalWaitingConfirmSessionIds.has(-51)).toBe(
      false,
    );
    expect(result.current.attentionBadgeCount).toBe(0);

    rerender(
      makeOptions({
        ...baseOpts,
        pendingPermissionSessionIds: new Set([502, 512]),
      }),
    );
    expect(result.current.externalWaitingConfirmSessionIds.has(501)).toBe(true);
    expect(result.current.externalWaitingConfirmSessionIds.has(-51)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(-51)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);

    rerender(
      makeOptions({
        ...baseOpts,
        pendingPermissionSessionIds: new Set(),
      }),
    );
    expect(result.current.externalWaitingConfirmSessionIds.has(501)).toBe(
      false,
    );
    expect(result.current.externalWaitingConfirmSessionIds.has(-51)).toBe(
      false,
    );
    expect(result.current.attentionBadgeCount).toBe(0);
  });

  it("合成卡 -30 点击后仅停扫光但保留等待态角标 1，退出 waiting_approval 后归零", async () => {
    const waitingRun = mkRun(30, { status: "waiting_approval" }, [
      mkNode("n0", "waiting_approval"),
    ]);
    const completedRun = mkRun(30, { status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [waitingRun] });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions(), wrapper },
    );

    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);
    expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);

    act(() => {
      result.current.handleSelectSession(result.current.projectedSessions[0]);
    });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);

    listRunsMock.mockResolvedValue({ runs: [completedRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    // 退出 waiting_approval 进入 completed 后，A1=1 仍先触发软待确认（硬等待集清零，角标保持 1）
    await waitFor(() =>
      expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(
        false,
      ),
    );
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);

    // 显式选中确认后归零
    act(() => {
      result.current.handleSelectSession(result.current.projectedSessions[0]);
    });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(0);
  });

  it("attentionContext 缺省 unreadSoftConfirmSessionIds 时仍将完成态合成卡 -30 并入软待确认集合", async () => {
    const runningRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const completedRun = mkRun(30, { status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runningRun] });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: {
          ...makeOptions(),
          attentionContext: { pendingPermissionSessionIds: new Set<number>() },
        },
        wrapper,
      },
    );
    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );

    listRunsMock.mockResolvedValue({ runs: [completedRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() =>
      expect(
        result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30),
      ).toBe(true),
    );
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);
  });

  it("同一合成卡 -30 同时命中 externalWaitingConfirmSessionIds 与 softUnreadSyntheticIds 时角标去重只 +1", async () => {
    const waitingRun = mkRun(30, { status: "waiting_approval" }, [
      mkNode("n0", "waiting_approval"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [waitingRun] });
    completionOverride.softUnreadSyntheticIds = new Set([-30]);

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions(), wrapper },
    );

    await waitFor(() =>
      expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(
        true,
      ),
    );
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);
  });

  it("mergedAttentionContext 保留既有 unreadSoftConfirmSessionIds（如 999）并合入 softUnreadSyntheticIds（-30）", async () => {
    const runningRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const completedRun = mkRun(30, { status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runningRun] });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: makeOptions({
          attentionContext: {
            pendingPermissionSessionIds: new Set<number>(),
            unreadSoftConfirmSessionIds: new Set<number>([999]),
          },
        }),
        wrapper,
      },
    );
    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );

    listRunsMock.mockResolvedValue({ runs: [completedRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() =>
      expect(
        result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30),
      ).toBe(true),
    );
    expect(
      result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(999),
    ).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);
  });

  it("softUnreadSyntheticIds 在 projectScope=all 且项目 hiddenInAll=true 时不计入角标", async () => {
    const hiddenRunning = mkRun(31, { projectId: 2, status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const hiddenCompleted = mkRun(31, { projectId: 2, status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [hiddenRunning] });

    const { result, rerender } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: makeOptions({ projectScope: "all" }), wrapper },
    );
    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );

    listRunsMock.mockResolvedValue({ runs: [hiddenCompleted] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 2, issueId: 40, runId: 31 } });
        }
      }
    });
    await waitFor(() =>
      expect(result.current.unreadAttentionSessionIds.has(-31)).toBe(true),
    );
    expect(result.current.attentionBadgeCount).toBe(0);

    rerender(makeOptions({ projectScope: 2 }));
    expect(result.current.attentionBadgeCount).toBe(1);
  });

  it("handleOpenSessionById 打开完成态合成卡 -30 时清除 softUnreadSyntheticIds 与角标", async () => {
    const runningRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const completedRun = mkRun(30, { status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runningRun] });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: makeOptions({
          attentionContext: {
            pendingPermissionSessionIds: new Set<number>(),
          },
        }),
        wrapper,
      },
    );
    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );

    listRunsMock.mockResolvedValue({ runs: [completedRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() => expect(result.current.attentionBadgeCount).toBe(1));
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);

    await act(async () => {
      await result.current.handleOpenSessionById(-30);
    });
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(
      result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30) ??
        false,
    ).toBe(false);
  });

  async function renderCompletedSyntheticCardWhileAlreadyFocused() {
    const runningRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const completedRun = mkRun(30, { status: "completed" }, [
      mkNode("n0", "succeeded"),
    ]);
    listRunsMock.mockResolvedValue({ runs: [runningRun] });

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: makeOptions({
          attentionContext: {
            pendingPermissionSessionIds: new Set<number>(),
          },
        }),
        wrapper,
      },
    );
    await waitFor(() =>
      expect(result.current.projectedSessions).toHaveLength(1),
    );

    // 步骤 1：初始已选中合成卡 -30，使 syntheticSelectedId / focusedSessionId === -30
    const runningCard = result.current.projectedSessions.find(
      (s) => s.sessionId === -30,
    )!;
    act(() => {
      result.current.handleSelectSession(runningCard);
    });
    expect(result.current.effectiveSelectedSessionId).toBe(-30);

    // 步骤 2：窗口持续聚焦下 Run 跃迁至 completed（A1=1），仍进入 softUnreadSyntheticIds 与角标
    listRunsMock.mockResolvedValue({ runs: [completedRun] });
    act(() => {
      for (const l of listeners) {
        if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
          l.cb({ payload: { projectId: 1, issueId: 40, runId: 30 } });
        }
      }
    });
    await waitFor(() => expect(result.current.attentionBadgeCount).toBe(1));
    expect(result.current.effectiveSelectedSessionId).toBe(-30);
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(
      result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30),
    ).toBe(true);

    return result;
  }

  it("已选中合成卡 -30 且重获焦点不切卡时，handleOpenSessionById(-30) 仍经 acknowledgeCompleted 清除未读与角标", async () => {
    const result = await renderCompletedSyntheticCardWhileAlreadyFocused();

    await act(async () => {
      await result.current.handleOpenSessionById(-30);
    });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(
      result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30) ??
        false,
    ).toBe(false);
  });

  it("已选中合成卡 -30 且重获焦点不切卡时，handleSelectSession(synCard) 仍经 acknowledgeCompleted 清除未读与角标", async () => {
    const result = await renderCompletedSyntheticCardWhileAlreadyFocused();
    const synCard = result.current.projectedSessions.find(
      (s) => s.sessionId === -30,
    )!;

    act(() => {
      result.current.handleSelectSession(synCard);
    });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(0);
    expect(
      result.current.attentionContext?.unreadSoftConfirmSessionIds?.has(-30) ??
        false,
    ).toBe(false);
  });

  it("透出 runs 并在 sessions 视图选中工作流卡（含合成卡与真实 anchor）时返回 activeWorkflowRunId", async () => {
    const syntheticRun = mkRun(30, { status: "running" }, [
      mkNode("n0", "running"),
    ]);
    const anchorSession = makeAgentSession({
      sessionId: 701,
      projectId: 1,
      issueId: 41,
      issueNumber: 41,
      issueTitle: "锚点会话",
      status: "running",
      workflowRunNodeId: "run:31:node:n0:attempt:1",
    });
    const plainSession = makeAgentSession({
      sessionId: 801,
      projectId: 1,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "running",
    });
    const anchorRun = mkRun(
      31,
      { issueId: 41, status: "waiting_approval", anchorSessionId: 701 },
      [mkNode("n0", "waiting_approval", 701)],
    );
    listRunsMock.mockResolvedValue({ runs: [syntheticRun, anchorRun] });

    const { result, rerender } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      {
        initialProps: makeOptions({
          allSessions: [anchorSession, plainSession],
          selectedSessionId: 701,
          activeView: "sessions",
          isDraftActive: false,
        }),
        wrapper,
      },
    );
    await waitFor(() => expect(result.current.runs).toHaveLength(2));
    expect(result.current.activeWorkflowRunId).toBe(31);

    // 非 sessions 视图返回 null
    rerender(
      makeOptions({
        allSessions: [anchorSession, plainSession],
        selectedSessionId: 701,
        activeView: "issues",
        isDraftActive: false,
      }),
    );
    expect(result.current.activeWorkflowRunId).toBeNull();

    // draft 激活时返回 null
    rerender(
      makeOptions({
        allSessions: [anchorSession, plainSession],
        selectedSessionId: 701,
        activeView: "sessions",
        isDraftActive: true,
      }),
    );
    expect(result.current.activeWorkflowRunId).toBeNull();

    // 选中普通会话返回 null
    rerender(
      makeOptions({
        allSessions: [anchorSession, plainSession],
        selectedSessionId: 801,
        activeView: "sessions",
        isDraftActive: false,
      }),
    );
    expect(result.current.activeWorkflowRunId).toBeNull();

    // 选中合成工作流卡 -30 返回 30
    rerender(
      makeOptions({
        allSessions: [anchorSession, plainSession],
        selectedSessionId: null,
        activeView: "sessions",
        isDraftActive: false,
      }),
    );
    const synCard = result.current.projectedSessions.find(
      (s) => s.sessionId === -30,
    )!;
    act(() => {
      result.current.handleSelectSession(synCard);
    });
    expect(result.current.activeWorkflowRunId).toBe(30);
  });
});
