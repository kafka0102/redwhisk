import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import i18n from "../../../../shared/i18n/i18n-instance";
import type { AgentSessionListItem } from "../../agent-session-commands";
import {
  countExecutionSessions,
  getExecutionFilterBucket,
  isExecutionSessionActivelyRunning,
} from "../../single-window/execution-attention";
import {
  isExecutionCardConfirmStatus,
  resolveExecutionCardViewModel,
} from "../../single-window/execution-card-model";
import { WorkflowGateDialogs } from "../workflow-gate-dialogs";
import { buildRejectSelectItems } from "../workflow-run-node-labels";
import { computeWorkflowRunsProjection } from "../workflow-run-projection";
import { WorkflowRecoveryConfirmDialogs } from "../workflow-recovery-confirm-dialogs";
import { TeamCollabComposer } from "./team-collab-composer";
import { TeamCollabConclusionCard } from "./team-collab-conclusion-card";
import { TeamCollabHeader } from "./team-collab-header";
import { resolveTeamCollabComposerState } from "./team-collab-steps-and-composer";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";
import { isTerminalWorkflowRunStatus } from "./use-workflow-run-eval";

const dispatchDirectiveMock = vi.fn();

vi.mock("../../../../shared/commands/workflow-directive-commands", () => ({
  dispatchWorkflowDirective: (...args: unknown[]) =>
    dispatchDirectiveMock(...args),
}));

vi.mock(
  "../../../../shared/commands/standalone-agent-session-commands",
  () => ({
    listAgentModels: vi.fn().mockResolvedValue({ models: [] }),
  }),
);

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
  options: { enableLeader?: boolean; withMembers?: boolean } = {},
): WorkflowRunDetail {
  const withMembers = options.withMembers ?? true;
  const enableLeader = options.enableLeader ?? false;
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
            enableLeader,
            leaderMemberId: enableLeader ? 70 : null,
          } as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          members: withMembers
            ? [
                {
                  member: {
                    id: 70,
                    name: "队长",
                    abbr: "TL",
                    avatarColor: "#2563eb",
                    agentProfileId: 1,
                    defaultModel: null,
                  },
                  agentProfile: {
                    id: 1,
                    name: "Claude Lead",
                    agentType: "claude",
                  },
                },
                {
                  member: {
                    id: 71,
                    name: "开发者",
                    abbr: "DV",
                    avatarColor: "#0f766e",
                    agentProfileId: 2,
                    defaultModel: null,
                  },
                  agentProfile: {
                    id: 2,
                    name: "Claude Dev",
                    agentType: "claude",
                  },
                },
              ]
            : [],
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

function makeSlot(
  nodeOverrides: Partial<WorkflowRunNodeRecord> = {},
): TeamCollabMemberSlotItem {
  const node = makeNode(nodeOverrides);
  return {
    kind: "member_slot",
    id: `slot:${node.nodeId}:${node.attempt}`,
    nodeId: node.nodeId,
    attempt: node.attempt,
    reworkCount: node.reworkCount,
    isLatestAttempt: true,
    node,
    phase: "gate",
    sessionId: node.sessionId,
    memberName: node.memberNameSnapshot ?? node.name,
    abbr: "DV",
    avatarColor: "#0f766e",
    agentType: "claude",
    displayMode: "json",
    startedAt: node.startedAt,
    finishedAt: node.finishedAt,
    summary: "单测执行失败",
    parsedGateResult: {
      artifacts: [],
      findings: [],
      actionRequired: null,
    },
    waitingReason: node.waitingReason,
    gateReason: node.gateReason,
    embeddedSteers: [],
  };
}

beforeEach(() => {
  dispatchDirectiveMock.mockReset();
  dispatchDirectiveMock.mockResolvedValue({
    event: { seq: 99, eventType: "directive_dispatched" },
  });
});

describe("AC-16: 分离 failed 与 waiting_approval 投影及硬确认分桶", () => {
  it("failed Run 保留在 externalWaitingConfirmSessionIds 且 activeNodeStatus 产出 failed", () => {
    const failedNode = makeNode({ status: "failed" });
    const session = makeSession();
    const proj = computeWorkflowRunsProjection({
      sessions: [session],
      runs: [makeDetail([failedNode], { status: "failed" })],
    }).result;

    expect(proj.externalWaitingConfirmSessionIds.has(501)).toBe(true);
    expect(proj.executionMetaBySessionId[501]?.activeNodeStatus).toBe("failed");

    const ctx = { pendingPermissionSessionIds: new Set<number>() };
    const failedMeta = { kind: "team" as const, activeNodeStatus: "failed" };

    expect(isExecutionCardConfirmStatus(session, ctx, failedMeta)).toBe(true);
    expect(
      resolveExecutionCardViewModel({
        session,
        executionMeta: failedMeta,
        attentionContext: ctx,
      }).statusTone,
    ).toBe("confirm");
    expect(isExecutionSessionActivelyRunning(session, failedMeta)).toBe(false);
    expect(getExecutionFilterBucket(session, ctx, failedMeta)).toBe("review");
    expect(
      countExecutionSessions([session], "all", ctx, undefined, {
        501: failedMeta,
      }),
    ).toMatchObject({ all: 1, running: 0, review: 1, confirm: 1 });
  });
});

describe("AC-17: buildRejectSelectItems、rerun 原因选填、失败结论卡按钮顺位与二次确认弹窗", () => {
  it("非 reviewMode 下 buildRejectSelectItems 允许当前失败节点及上游非跳过节点", () => {
    const t = i18n.getFixedT("zh");
    const nodes = [
      makeNode({ nodeId: "n0", nodeOrder: 0, name: "跳过", status: "skipped" }),
      makeNode({
        nodeId: "n1",
        nodeOrder: 1,
        name: "澄清",
        status: "succeeded",
      }),
      makeNode({ nodeId: "n2", nodeOrder: 2, name: "实现", status: "failed" }),
      makeNode({ nodeId: "n3", nodeOrder: 3, name: "发布", status: "pending" }),
    ];
    expect(
      buildRejectSelectItems(nodes, nodes[2], false, t).map((i) => i.value),
    ).toEqual(["n1", "n2"]);
    // 首个节点失败时仍可选自身原地重跑
    expect(
      buildRejectSelectItems(nodes, nodes[1], false, t).map((i) => i.value),
    ).toEqual(["n1"]);
  });

  it("WorkflowGateDialogs rerun 模式允许留空提交并传 null", async () => {
    const onConfirmRerun = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    const nodes = [makeNode({ nodeId: "n1", nodeOrder: 0, status: "failed" })];

    render(
      <I18nProvider fixedLocale="zh">
        <WorkflowGateDialogs
          kind="rerun"
          nodes={nodes}
          open
          targetNode={nodes[0]}
          onConfirmRejectTo={vi.fn()}
          onConfirmRerun={onConfirmRerun}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "确认重跑" }));
    await waitFor(() => {
      expect(onConfirmRerun).toHaveBeenCalledWith(nodes[0], null);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("TeamCollabConclusionCard failed 节点按钮顺位为重试→退回→带补充说明重跑→跳过失败并继续→打开会话", async () => {
    const user = userEvent.setup();
    const onRetryNode = vi.fn();
    const onRejectToUpstream = vi.fn();
    const onRerunNode = vi.fn();
    const onSkipFailedGate = vi.fn();
    const onApproveGate = vi.fn();
    const onOpenMemberTab = vi.fn();
    const slot = makeSlot({ status: "failed", sessionId: 501 });

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConclusionCard
          canDecideGate
          canViewChanges={false}
          isPending={false}
          reasonLine="智能体判定失败"
          slot={slot}
          timeText=""
          validSessionId={501}
          onApproveGate={onApproveGate}
          onOpenMemberTab={onOpenMemberTab}
          onRejectToUpstream={onRejectToUpstream}
          onRerunNode={onRerunNode}
          onRetryNode={onRetryNode}
          onSkipFailedGate={onSkipFailedGate}
        />
      </I18nProvider>,
    );

    const actions = document.querySelector(
      ".wf-node-card__actions",
    ) as HTMLElement;
    const buttons = within(actions).getAllByRole("button");
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      "重试此节点",
      "退回阶段重跑…",
      "带补充说明重跑…",
      "跳过失败并继续",
      "在 Tab 打开会话 →",
    ]);
    expect(buttons[0]).toHaveClass("bg-primary");
    expect(buttons[1]).toHaveClass("border-border");
    expect(buttons[1]).not.toHaveClass("text-destructive");
    expect(buttons[2]).toHaveClass("bg-secondary");
    expect(buttons[3]).toHaveClass("text-destructive");
    expect(buttons[4]).toHaveClass("hover:bg-muted");

    await user.click(buttons[0]!);
    expect(onRetryNode).toHaveBeenCalledWith(slot.node);
    await user.click(buttons[1]!);
    expect(onRejectToUpstream).toHaveBeenCalledWith(slot.node);
    await user.click(buttons[2]!);
    expect(onRerunNode).toHaveBeenCalledWith(slot.node);
    await user.click(buttons[3]!);
    expect(onSkipFailedGate).toHaveBeenCalledWith(slot.node);
    expect(onApproveGate).not.toHaveBeenCalled();
    await user.click(buttons[4]!);
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, slot.node);
  });

  it("WorkflowRecoveryConfirmDialogs 覆盖跳过失败与取消工作流二次确认弹窗及错误保留", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowRecoveryConfirmDialogs
          kind="skip_failed"
          open
          targetNodeName="代码实现"
          workflowName="标准交付流"
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("确认跳过失败并继续？")).toBeInTheDocument();
    expect(screen.getByText(/代码实现/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "确认跳过并继续" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowRecoveryConfirmDialogs
          errorMessage="后端取消失败"
          kind="cancel_run"
          open
          workflowName="标准交付流"
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("确认取消工作流？")).toBeInTheDocument();
    expect(screen.getByText(/标准交付流/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("后端取消失败");
    fireEvent.click(screen.getByRole("button", { name: "确认取消工作流" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowRecoveryConfirmDialogs
          isSubmitting
          kind="cancel_run"
          open
          workflowName="标准交付流"
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowRecoveryConfirmDialogs
          kind={null}
          open={false}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("AC-18: TeamCollabHeader 暴露紧凑「退回阶段重跑…」入口", () => {
  it("failed / waiting_approval / 验收期 completed 有可选阶段时展示按钮，终态与 running 隐藏", async () => {
    const user = userEvent.setup();
    const onReturnToStage = vi.fn();
    const failedNode = makeNode({ status: "failed" });
    const waitingNode = makeNode({ status: "waiting_approval" });
    const doneNode = makeNode({ status: "succeeded" });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([failedNode], { status: "failed" })}
          issueStatus="running"
          onReturnToStage={onReturnToStage}
        />
      </I18nProvider>,
    );

    const btn = screen.getByRole("button", { name: "退回阶段重跑…" });
    await user.click(btn);
    expect(onReturnToStage).toHaveBeenCalledWith(failedNode, false);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([waitingNode], { status: "waiting_approval" })}
          issueStatus="running"
          onReturnToStage={onReturnToStage}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getAllByRole("button", { name: "退回阶段重跑…" })[0]!,
    );
    expect(onReturnToStage).toHaveBeenCalledWith(waitingNode, false);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([doneNode], { status: "completed" })}
          issueStatus="review"
          onReturnToStage={onReturnToStage}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getAllByRole("button", { name: "退回阶段重跑…" })[0]!,
    );
    expect(onReturnToStage).toHaveBeenCalledWith(doneNode, true);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([doneNode], { status: "completed" })}
          issueStatus="completed"
          onReturnToStage={onReturnToStage}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "退回阶段重跑…" })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([makeNode({ status: "running" })], {
            status: "running",
          })}
          issueStatus="running"
          onReturnToStage={onReturnToStage}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "退回阶段重跑…" })).toBeNull();
  });
});

describe("AC-19: 协作输入框停泊态/验收期 Leader 直发与精准引导文案", () => {
  it("启用 Leader 时 failed / waiting_approval / 验收期 completed 均为 directive_leader 且可直接发送", async () => {
    const user = userEvent.setup();
    for (const [runStatus, issueStatus] of [
      ["failed", "running"],
      ["waiting_approval", "running"],
      ["completed", "review"],
    ] as const) {
      const detail = makeDetail(
        [
          makeNode({
            status: runStatus === "completed" ? "succeeded" : runStatus,
          }),
        ],
        { status: runStatus },
        { enableLeader: true },
      );
      const state = resolveTeamCollabComposerState({
        detail,
        feed: [],
        sessions: [makeSession({ issueStatus })],
        issueStatus,
      });
      expect(state).toMatchObject({
        mode: "directive_leader",
        disabled: false,
        reason: "directive_leader_ready",
      });
    }

    const failedDetail = makeDetail(
      [makeNode({ status: "failed" })],
      { status: "failed" },
      { enableLeader: true },
    );
    const failedState = resolveTeamCollabComposerState({
      detail: failedDetail,
      feed: [],
      sessions: [makeSession({ issueStatus: "running" })],
      issueStatus: "running",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          composerState={failedState}
          projectId={1}
          runId={12}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    const textarea = screen.getByRole("textbox");
    await user.type(textarea, "先检查环境变量再重试");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => {
      expect(dispatchDirectiveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 12,
          targetMemberId: 70,
          prompt: "先检查环境变量再重试",
        }),
      );
    });
  });

  it("未启用 Leader 时返回精准状态引导（无「暂停或已结束」）；仅 cancelled 与终态 completed 返回 run_terminal", () => {
    const failedState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ status: "failed" })], {
        status: "failed",
      }),
      feed: [],
      sessions: [makeSession({ issueStatus: "running" })],
      issueStatus: "running",
    });
    expect(failedState.reason).toBe("run_failed_parked");

    const waitingState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ status: "waiting_approval" })], {
        status: "waiting_approval",
      }),
      feed: [],
      sessions: [makeSession({ issueStatus: "running" })],
      issueStatus: "running",
    });
    expect(waitingState.reason).toBe("run_waiting_approval");

    const reviewState = resolveTeamCollabComposerState({
      detail: makeDetail([makeNode({ status: "succeeded" })], {
        status: "completed",
      }),
      feed: [],
      sessions: [makeSession({ issueStatus: "review" })],
      issueStatus: "review",
    });
    expect(reviewState.reason).toBe("run_completed_review");

    expect(
      resolveTeamCollabComposerState({
        detail: makeDetail([makeNode({ status: "failed" })], {
          status: "cancelled",
        }),
        feed: [],
        sessions: [makeSession({ issueStatus: "cancelled" })],
        issueStatus: "cancelled",
      }).reason,
    ).toBe("run_terminal");

    expect(
      resolveTeamCollabComposerState({
        detail: makeDetail([makeNode({ status: "succeeded" })], {
          status: "completed",
        }),
        feed: [],
        sessions: [makeSession({ issueStatus: "completed" })],
        issueStatus: "completed",
      }).reason,
    ).toBe("run_terminal");

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          composerState={failedState}
          projectId={1}
          runId={12}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "暂停或已结束",
    );
    expect(screen.getByRole("status")).toHaveTextContent("重试此节点");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          composerState={waitingState}
          projectId={1}
          runId={12}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "暂停或已结束",
    );
    expect(screen.getByRole("status")).toHaveTextContent("批准继续");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          composerState={reviewState}
          projectId={1}
          runId={12}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "暂停或已结束",
    );
    expect(screen.getByRole("status")).toHaveTextContent("退回阶段重跑…");
  });
});

describe("AC-20: RunEval 前端终态边界排除 failed", () => {
  it("仅 completed 与 cancelled 判定为终态，failed 返回 false", () => {
    expect(isTerminalWorkflowRunStatus("completed")).toBe(true);
    expect(isTerminalWorkflowRunStatus("cancelled")).toBe(true);
    expect(isTerminalWorkflowRunStatus("failed")).toBe(false);
    expect(isTerminalWorkflowRunStatus("waiting_approval")).toBe(false);
    expect(isTerminalWorkflowRunStatus("running")).toBe(false);
  });
});
