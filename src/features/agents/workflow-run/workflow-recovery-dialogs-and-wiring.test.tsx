import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { TeamCollabOverviewPanel } from "./team-collab-overview-panel";
import { useWorkflowBridgeActions } from "./use-workflow-bridge-actions";
import { useWorkflowBridgeDialogs } from "./use-workflow-bridge-dialogs";
import { buildTeamTopbarGateHandlers } from "./workflow-bridge-stores";

const decideWorkflowGateMock = vi.fn();
const cancelWorkflowRunMock = vi.fn();

vi.mock("../../../shared/commands/workflow-directive-commands", () => ({
  dispatchWorkflowDirective: vi.fn(),
  listWorkflowPlanRevisions: vi.fn().mockResolvedValue({ revisions: [] }),
  listChildIssues: vi.fn().mockResolvedValue({ issues: [] }),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async () => {
  const actual = await vi.importActual<
    typeof import("../../../shared/commands/workflow-run-commands")
  >("../../../shared/commands/workflow-run-commands");
  return {
    ...actual,
    decideWorkflowGate: (...args: unknown[]) => decideWorkflowGateMock(...args),
    cancelWorkflowRun: (...args: unknown[]) => cancelWorkflowRunMock(...args),
    listWorkflowRunEvents: vi.fn().mockResolvedValue({ events: [] }),
  };
});

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n1",
    nodeOrder: 0,
    name: "代码实现",
    nodeType: "agent",
    status: "failed",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 71,
    memberNameSnapshot: "开发者",
    agentTypeSnapshot: "claude",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: "agent_fail",
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_005_000,
    updatedAt: 1_700_000_005_000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunRecord> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      snapshot: {
        execution: {
          workflow:
            {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["workflow"],
          team: {
            id: 2,
            enableLeader: false,
            leaderMemberId: null,
          } as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          members: [],
        } as unknown as WorkflowRunDetail["run"]["snapshot"]["execution"],
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "failed",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? null,
      anchorSessionId: 501,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      workspacePath: "/repo",
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1_700_000_000_000,
      finishedAt: null,
      updatedAt: 1_700_000_005_000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    sessionId: 501,
    projectId: 1,
    projectName: "RedWhisk",
    number: 1,
    agentProfileId: 1,
    agentProfileName: "Claude Dev",
    title: "实现修复",
    agentType: "claude",
    workflowSkillName: null,
    canCompleteClean: false,
    canCompleteAgentCommit: false,
    displayMode: "json",
    status: "running",
    isTurnRunning: false,
    attention: "none",
    issueId: 40,
    issueNumber: 661,
    issueTitle: "工作流失败恢复",
    issueStatus: "running",
    issueSource: "local",
    issueExternalProvider: null,
    workspaceMode: "current_branch",
    workingDir: "/repo",
    workspacePath: "/repo",
    targetBranch: null,
    workspaceBranch: "feat/661",
    originBranch: null,
    worktreeOwner: "redwhisk",
    logPath: "",
    runtimeLogPath: null,
    latestOutput: null,
    processingMs: 0,
    lastOutputAt: null,
    lastActiveAt: 1_700_000_005_000,
    startedAt: 1_700_000_000_000,
    closedAt: null,
    startupModel: null,
    tokenInput: null,
    tokenOutput: null,
    tokenCache: null,
    providerSessionId: null,
    originalSessionUnavailableReason: null,
    sessionKind: "workflow_node",
    parentSessionId: null,
    workflowRunNodeId: "run:12:node:n1:attempt:1",
    ...overrides,
  };
}

beforeEach(() => {
  decideWorkflowGateMock.mockReset();
  cancelWorkflowRunMock.mockReset();
  decideWorkflowGateMock.mockResolvedValue({});
  cancelWorkflowRunMock.mockResolvedValue({});
});

describe("恢复链路接线与分支覆盖：buildTeamTopbarGateHandlers / dialogs / actions / overview fallback", () => {
  it("buildTeamTopbarGateHandlers 覆盖 failed / waiting_approval / completed / null", () => {
    const runNodeMutation = vi.fn().mockResolvedValue(undefined);
    const decideGate = vi.fn().mockResolvedValue({});
    const openGateDialog = vi.fn();
    const openRecoveryDialog = vi.fn();
    const failedNode = makeNode({ status: "failed" });
    const waitingNode = makeNode({ status: "waiting_approval" });
    const doneNode = makeNode({ status: "succeeded" });

    const empty = buildTeamTopbarGateHandlers({
      selectedRun: null,
      waitingNode: null,
      reviewAnchorNode: null,
      runNodeMutation,
      decideGate,
      openGateDialog,
      openRecoveryDialog,
    });
    expect(empty.handleApproveTeamGate).toBeUndefined();
    expect(empty.handleRetryTeamGate).toBeUndefined();
    expect(empty.handleRerunTeamNote).toBeUndefined();
    expect(empty.handleSkipFailedTeamGate).toBeUndefined();
    expect(empty.handleCancelWorkflow).toBeUndefined();
    expect(empty.handleRerunTeamUpstream).toBeUndefined();
    expect(empty.handleRerunReviewWorkflow).toBeUndefined();

    const failedDetail = makeDetail([failedNode], { status: "failed" });
    const failedHandlers = buildTeamTopbarGateHandlers({
      selectedRun: failedDetail,
      waitingNode: failedNode,
      reviewAnchorNode: null,
      runNodeMutation,
      decideGate,
      openGateDialog,
      openRecoveryDialog,
    });
    failedHandlers.handleRetryTeamGate?.();
    expect(runNodeMutation).toHaveBeenCalledTimes(1);
    const retryTask = runNodeMutation.mock
      .calls[0][1] as () => Promise<unknown>;
    void retryTask();
    expect(decideGate).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      action: "rerun",
      reason: null,
    });
    failedHandlers.handleApproveTeamGate?.();
    const approveTask = runNodeMutation.mock
      .calls[1][1] as () => Promise<unknown>;
    void approveTask();
    expect(decideGate).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      action: "approve",
    });
    failedHandlers.handleRerunTeamNote?.();
    expect(openGateDialog).toHaveBeenCalledWith({
      detail: failedDetail,
      kind: "rerun",
      targetNode: failedNode,
      reviewMode: false,
    });
    failedHandlers.handleRerunTeamUpstream?.();
    expect(openGateDialog).toHaveBeenCalledWith({
      detail: failedDetail,
      kind: "reject_to",
      targetNode: failedNode,
      reviewMode: false,
    });
    failedHandlers.handleSkipFailedTeamGate?.();
    expect(openRecoveryDialog).toHaveBeenCalledWith({
      kind: "skip_failed",
      detail: failedDetail,
      targetNode: failedNode,
    });
    failedHandlers.handleCancelWorkflow?.();
    expect(openRecoveryDialog).toHaveBeenCalledWith({
      kind: "cancel_run",
      detail: failedDetail,
      targetNode: failedNode,
    });

    const waitingDetail = makeDetail([waitingNode], {
      status: "waiting_approval",
    });
    const waitingHandlers = buildTeamTopbarGateHandlers({
      selectedRun: waitingDetail,
      waitingNode,
      reviewAnchorNode: null,
      runNodeMutation,
      decideGate,
      openGateDialog,
      openRecoveryDialog,
    });
    expect(waitingHandlers.handleRetryTeamGate).toBeUndefined();
    expect(waitingHandlers.handleSkipFailedTeamGate).toBeUndefined();
    waitingHandlers.handleCancelWorkflow?.();

    const completedDetail = makeDetail([doneNode], { status: "completed" });
    const completedHandlers = buildTeamTopbarGateHandlers({
      selectedRun: completedDetail,
      waitingNode: null,
      reviewAnchorNode: doneNode,
      runNodeMutation,
      decideGate,
      openGateDialog,
      openRecoveryDialog,
    });
    completedHandlers.handleRerunReviewWorkflow?.();
    expect(openGateDialog).toHaveBeenCalledWith({
      detail: completedDetail,
      kind: "reject_to",
      targetNode: doneNode,
      reviewMode: true,
    });
  });

  it("useWorkflowBridgeDialogs 覆盖 skip_failed、cancel_run、取消、提交中防重入与失败保留错误", async () => {
    const user = userEvent.setup();
    const refreshRuns = vi.fn().mockResolvedValue([]);
    const refreshSessions = vi.fn().mockResolvedValue([]);
    const failedNode = makeNode({ status: "failed" });
    const detail = makeDetail([failedNode], { status: "failed" });

    const { result } = renderHook(
      () =>
        useWorkflowBridgeDialogs({
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns,
          refreshSessions,
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    act(() => {
      result.current.openRecoveryDialog({
        kind: "skip_failed",
        detail,
        targetNode: failedNode,
      });
    });
    const view = render(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "确认跳过并继续" }));
    await waitFor(() =>
      expect(decideWorkflowGateMock).toHaveBeenCalledWith({
        runId: 12,
        nodeId: "n1",
        action: "approve",
        reason: null,
      }),
    );

    cancelWorkflowRunMock.mockRejectedValueOnce(new Error("cancel failed"));
    act(() => {
      result.current.openRecoveryDialog({
        kind: "cancel_run",
        detail,
        targetNode: null,
      });
    });
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "确认取消工作流" }));
    await waitFor(() =>
      expect(cancelWorkflowRunMock).toHaveBeenCalledWith({ runId: 12 }),
    );
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("cancel failed");

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(result.current.dialogsNode).toBeNull();

    let resolvePending!: () => void;
    cancelWorkflowRunMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePending = resolve;
        }),
    );
    act(() => {
      result.current.openRecoveryDialog({
        kind: "cancel_run",
        detail,
        targetNode: null,
      });
    });
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    const pendingElement = result.current.dialogsNode as {
      props: {
        children: Array<{
          props?: { onConfirm?: () => void; onCancel?: () => void };
        }>;
      };
    };
    const dialogChild = pendingElement.props.children.find(
      (c) => c?.props?.onConfirm,
    )!;
    act(() => {
      dialogChild.props?.onConfirm?.();
    });
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    const busyElement = result.current.dialogsNode as {
      props: {
        children: Array<{
          props?: { onConfirm?: () => void; onCancel?: () => void };
        }>;
      };
    };
    const busyChild = busyElement.props.children.find(
      (c) => c?.props?.onConfirm,
    )!;
    act(() => {
      busyChild.props?.onConfirm?.();
      busyChild.props?.onCancel?.();
    });
    expect(cancelWorkflowRunMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolvePending();
    });
  });

  it("useWorkflowBridgeActions 与 TeamCollabOverviewPanel fallback 覆盖 retry/skip/returnToStage", async () => {
    const user = userEvent.setup();
    const failedNode = makeNode({ status: "failed" });
    const detail = makeDetail([failedNode], { status: "failed" });
    const onRejectToUpstream = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={detail}
          sessions={[makeSession({ issueStatus: "running" })]}
          onRejectToUpstream={onRejectToUpstream}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getAllByRole("button", { name: "退回阶段重跑…" })[0]!,
    );
    expect(onRejectToUpstream).toHaveBeenCalledWith(failedNode);

    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: { 501: detail },
          openMemberSessionIdsByRunId: {},
          sessionsById: new Map([[501, makeSession()]]),
          selectedDisplaySessionId: 501,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const element = result.current.renderTeamCollabContent?.({
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    }) as {
      props: {
        onRetryNode: (n: WorkflowRunNodeRecord) => void;
        onSkipFailedGate: (n: WorkflowRunNodeRecord) => void;
        onReturnToStage: (
          n: WorkflowRunNodeRecord,
          reviewMode: boolean,
        ) => void;
      };
    };
    act(() => {
      element.props.onRetryNode(failedNode);
      element.props.onSkipFailedGate(failedNode);
      element.props.onReturnToStage(failedNode, false);
    });
    await waitFor(() =>
      expect(decideWorkflowGateMock).toHaveBeenCalledWith({
        runId: 12,
        nodeId: "n1",
        action: "rerun",
        reason: null,
      }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} />
      </I18nProvider>,
    );

    const { result: emptyActions, rerender: rerenderActions } = renderHook(
      ({
        selectedDisplaySessionId,
      }: {
        selectedDisplaySessionId: number | null;
      }) =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: { 501: detail },
          openMemberSessionIdsByRunId: {},
          sessionsById: new Map([[501, makeSession()]]),
          selectedDisplaySessionId,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      {
        initialProps: { selectedDisplaySessionId: 501 as number | null },
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );
    const savedElement = emptyActions.current.renderTeamCollabContent?.({
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    }) as {
      props: {
        onRetryNode: (n: WorkflowRunNodeRecord) => void;
        onSkipFailedGate: (n: WorkflowRunNodeRecord) => void;
        onReturnToStage: (
          n: WorkflowRunNodeRecord,
          reviewMode: boolean,
        ) => void;
      };
    };
    rerenderActions({ selectedDisplaySessionId: null });
    decideWorkflowGateMock.mockClear();
    act(() => {
      savedElement.props.onRetryNode(failedNode);
      savedElement.props.onSkipFailedGate(failedNode);
      savedElement.props.onReturnToStage(failedNode, false);
    });
    expect(decideWorkflowGateMock).not.toHaveBeenCalled();
  });
});
