import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  decideWorkflowPlanRevision,
  dispatchWorkflowDirective,
  listChildIssues,
  listWorkflowPlanRevisions,
  type ChildIssueRecord,
  type WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  WORKFLOW_PROGRESS_EVENT,
  listWorkflowRunEvents,
  type WorkflowProgressEvent,
  type WorkflowRunDetail,
  type WorkflowRunEventRecord,
  type WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import { TeamCollabChildBarrierCard } from "./team-collab-child-barrier-card";
import { TeamCollabPlanRevisionCard } from "./team-collab-plan-revision-card";
import type {
  TeamCollabChildBarrierItem,
  TeamCollabPlanRevisionItem,
} from "./team-collab-types";

const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return Promise.resolve(() => {
      if (listeners.get(name) === cb) listeners.delete(name);
    });
  }),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
  };
});

vi.mock(
  "../../../../shared/commands/workflow-directive-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../../shared/commands/workflow-directive-commands")
      >();
    return {
      ...actual,
      listWorkflowPlanRevisions: vi.fn(),
      decideWorkflowPlanRevision: vi.fn(),
      listChildIssues: vi.fn(),
      dispatchWorkflowDirective: vi.fn(),
    };
  },
);

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const listWorkflowPlanRevisionsMock = vi.mocked(listWorkflowPlanRevisions);
const decideWorkflowPlanRevisionMock = vi.mocked(decideWorkflowPlanRevision);
const listChildIssuesMock = vi.mocked(listChildIssues);
const dispatchWorkflowDirectiveMock = vi.mocked(dispatchWorkflowDirective);

function makeIssue(
  overrides: Partial<ChildIssueRecord> = {},
): ChildIssueRecord {
  return {
    id: 100,
    number: 100,
    projectId: 1,
    title: "子任务",
    description: "",
    status: "running",
    createdAt: 1000,
    updatedAt: 1000,
    statusChangedAt: 1000,
    parentIssueId: 42,
    stage: 0,
    ...overrides,
  };
}

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 10,
    nodeId: "n-1",
    nodeOrder: 0,
    name: "开发实现",
    nodeType: "agent",
    status: "pending",
    attempt: 0,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 101,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId: null,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunDetail["run"]> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 10,
      projectId: 1,
      issueId: 42,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "子流程协作流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: {
          workflow: {
            id: 1,
            name: "子流程协作流",
            defaultTeamId: 2,
            templateKey: null,
            isDefault: true,
            nodes: [],
            boundProjectNames: [],
            createdAt: 0,
            updatedAt: 0,
          },
          team: {
            id: 2,
            name: "核心小队",
            description: "",
            isDefault: true,
            enableLeader: true,
            leaderMemberId: 101,
            maxDispatchRounds: 6,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [
            {
              member: {
                id: 101,
                teamId: 2,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
                summary: "",
                agentProfileId: 11,
                defaultModel: null,
                toolPermission: "read_write",
                instructions: "",
                sortOrder: 0,
                requiredSkillIds: [],
                availableSkillIds: [],
                createdAt: 0,
                updatedAt: 0,
              },
              agentProfile: {
                id: 11,
                name: "Codex",
                agentType: "codex",
                command: "codex",
                mode: "json",
                dangerous: false,
                enabled: true,
              },
              requiredSkills: [],
              availableSkills: [],
            },
          ],
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "running",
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
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 1000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeRevision(
  overrides: Partial<WorkflowPlanRevisionRecord> = {},
): WorkflowPlanRevisionRecord {
  return {
    id: 77,
    runId: 10,
    baseRevision: 1,
    appliedRevision: null,
    proposedByMemberId: 101,
    proposedByName: "架构师",
    reason: "追加集成验证节点并跳过冗余检查",
    operations: [
      {
        kind: "skip_node",
        nodeId: "n-1",
        skipReason: "已由前序阶段覆盖",
      },
      {
        kind: "insert_node",
        afterNodeId: "n-1",
        node: {
          id: "n-verify",
          name: "集成冒烟",
          nodeType: "script",
          enabled: true,
          optional: false,
          rejectToNodeId: null,
          maxReworks: 1,
          reportMode: "card",
          instruction: "",
          teamMemberId: null,
          modelOverride: null,
          requireConfirmAfter: false,
          command: "pnpm test",
          timeoutSec: 300,
          approvalChecklist: "",
          subWorkflowId: null,
        },
      },
    ],
    status: "pending_approval",
    decisionReason: null,
    createdAt: 3000,
    decidedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset();
  listWorkflowPlanRevisionsMock.mockReset();
  decideWorkflowPlanRevisionMock.mockReset();
  listChildIssuesMock.mockReset();
  dispatchWorkflowDirectiveMock.mockReset();
  listWorkflowRunEventsMock.mockResolvedValue({ events: [] });
  listWorkflowPlanRevisionsMock.mockResolvedValue({ revisions: [] });
  listChildIssuesMock.mockResolvedValue({ issues: [] });
});

describe("TeamCollabPlanRevisionCard", () => {
  it("pending_approval 状态渲染操作列表与确认/拒绝按钮；applied/rejected 不渲染操作按钮并展示决策结果", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const pendingRev = makeRevision();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabPlanRevisionCard
          revision={pendingRev}
          nodes={[makeNode({ nodeId: "n-1", name: "静态检查" })]}
          onApprove={onApprove}
          onReject={onReject}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText("追加集成验证节点并跳过冗余检查"),
    ).toBeInTheDocument();
    expect(screen.getByText(/静态检查/)).toBeInTheDocument();
    expect(screen.getByText(/集成冒烟/)).toBeInTheDocument();

    const approveBtn = screen.getByRole("button", { name: "确认应用" });
    const rejectBtn = screen.getByRole("button", { name: "拒绝修订" });
    await user.click(approveBtn);
    expect(onApprove).toHaveBeenCalledWith(77);
    await user.click(rejectBtn);
    expect(onReject).toHaveBeenCalledWith(77);

    // isSubmitting 禁用操作按钮并展示 errorMessage
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabPlanRevisionCard
          revision={pendingRev}
          isSubmitting={true}
          errorMessage="revision stale"
          onApprove={onApprove}
          onReject={onReject}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "确认应用" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "拒绝修订" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("revision stale");

    // applied 状态不渲染操作按钮且展示决策版本号
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabPlanRevisionCard
          revision={makeRevision({
            status: "applied",
            appliedRevision: 2,
            decisionReason: "人工核验通过",
            decidedAt: 4000,
          })}
          onApprove={onApprove}
          onReject={onReject}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "确认应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝修订" })).toBeNull();
    expect(screen.getByText(/人工核验通过/)).toBeInTheDocument();

    // rejected 状态不渲染操作按钮且展示拒绝状态
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabPlanRevisionCard
          revision={makeRevision({
            status: "rejected",
            decisionReason: "无需跳过检查",
            decidedAt: 4500,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "确认应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝修订" })).toBeNull();
    expect(screen.getByText(/无需跳过检查/)).toBeInTheDocument();

    // 覆盖 skip_node 无 skipReason、rebind_member（命中与未命中）、reorder_pending、空 reason 与缺少回调的安全分支
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabPlanRevisionCard
          revision={makeRevision({
            reason: "",
            operations: [
              { kind: "skip_node", nodeId: "n-1" },
              { kind: "rebind_member", nodeId: "n-2", teamMemberId: 101 },
              { kind: "rebind_member", nodeId: "n-missing", teamMemberId: 999 },
              { kind: "reorder_pending", nodeIds: ["n-2", "n-x"] },
            ],
          })}
          nodes={[makeNode({ nodeId: "n-2", name: "测试节点" })]}
          members={makeDetail([]).run.snapshot.execution.members}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByText(/重绑 测试节点 执行成员 → 架构师/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/重绑 n-missing 执行成员 → #999/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/重排待执行节点：测试节点 → n-x/),
    ).toBeInTheDocument();
    // 未传 onApprove / onReject 点击不报错
    await user.click(screen.getByRole("button", { name: "确认应用" }));
    await user.click(screen.getByRole("button", { name: "拒绝修订" }));
  });
});

describe("TeamCollabChildBarrierCard & assembleTeamCollabFeed", () => {
  it("按 stage 分组渲染子 Issue 并行/阻塞进度及 sub_workflow 子工作流摘要", async () => {
    const subNode = makeNode({
      nodeId: "n-sub",
      nodeOrder: 0,
      name: "子工作流阶段",
      nodeType: "sub_workflow",
      status: "running",
      attempt: 1,
    });
    const barrierNode = makeNode({
      nodeId: "n-bar",
      nodeOrder: 1,
      name: "子 Issue 屏障",
      nodeType: "child_issues",
      status: "waiting_children",
      waitingReason: "stage:1",
      attempt: 1,
    });
    const events: WorkflowRunEventRecord[] = [
      {
        seq: 1,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub",
        eventType: "subworkflow_started",
        attempt: 1,
        reworkCount: 0,
        payload: { childRunId: 99, subWorkflowId: 5, nestingDepth: 1 },
        createdAt: 1500,
      },
      {
        seq: 2,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar",
        eventType: "child_stage_advanced",
        attempt: 1,
        reworkCount: 0,
        payload: { nodeId: "n-bar", stage: 1, childIssueIds: [202, 203] },
        createdAt: 2500,
      },
    ];
    const childIssues: ChildIssueRecord[] = [
      makeIssue({
        id: 201,
        number: 11,
        title: "底座重构",
        stage: 0,
        status: "completed",
      }),
      makeIssue({
        id: 202,
        number: 12,
        title: "接口适配",
        stage: 1,
        status: "running",
      }),
      makeIssue({
        id: 203,
        number: 13,
        title: "文档校准",
        stage: 1,
        status: "blocked",
      }),
      makeIssue({
        id: 204,
        number: 14,
        title: "灰度验收",
        stage: 2,
        status: "backlog",
      }),
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([subNode, barrierNode]),
      events,
      sessions: [],
      childIssues,
    });

    const barriers = feed.filter(
      (item): item is TeamCollabChildBarrierItem =>
        item.kind === "child_barrier",
    );
    expect(barriers).toHaveLength(2);
    expect(barriers[0]).toMatchObject({
      barrierKind: "sub_workflow",
      childRunId: 99,
      subWorkflowId: 5,
      nestingDepth: 1,
    });
    expect(barriers[1]).toMatchObject({
      barrierKind: "child_issues",
      activeStage: 1,
    });

    const onOpenChildRun = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <div>
          {barriers.map((item) => (
            <TeamCollabChildBarrierCard
              key={item.id}
              item={item}
              onOpenChildRun={onOpenChildRun}
            />
          ))}
        </div>
      </I18nProvider>,
    );

    expect(screen.getByText(/子工作流阶段/)).toBeInTheDocument();
    expect(screen.getByText(/#99/)).toBeInTheDocument();

    const stage0 = screen.getByTestId("child-barrier-stage-0");
    const stage1 = screen.getByTestId("child-barrier-stage-1");
    const stage2 = screen.getByTestId("child-barrier-stage-2");

    expect(stage0).toHaveTextContent("底座重构");
    expect(stage0).toHaveTextContent(/已完成\s*1/);
    const issue11Row = screen.getByText(/#11 底座重构/).closest("li")!;
    expect(within(issue11Row).getByText("已完成")).toBeInTheDocument();
    expect(within(issue11Row).queryByText("completed")).toBeNull();

    expect(stage1).toHaveTextContent("接口适配");
    expect(stage1).toHaveTextContent("文档校准");
    expect(stage1).toHaveTextContent(/运行中\s*1/);
    expect(stage1).toHaveTextContent(/阻塞\/等待\s*1/);
    const issue12Row = screen.getByText(/#12 接口适配/).closest("li")!;
    expect(within(issue12Row).getByText("进行中")).toBeInTheDocument();
    expect(within(issue12Row).queryByText("running")).toBeNull();
    const issue13Row = screen.getByText(/#13 文档校准/).closest("li")!;
    expect(within(issue13Row).getByText("已阻塞")).toBeInTheDocument();
    expect(within(issue13Row).queryByText("blocked")).toBeNull();

    expect(stage2).toHaveTextContent("灰度验收");
    expect(stage2).toHaveTextContent(/阻塞\/等待\s*1/);
    const issue14Row = screen.getByText(/#14 灰度验收/).closest("li")!;
    expect(within(issue14Row).getByText("待办")).toBeInTheDocument();
    expect(within(issue14Row).queryByText("backlog")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "查看子 Run" }));
    expect(onOpenChildRun).toHaveBeenCalledWith(99);

    // 覆盖 node_started / node_succeeded / subworkflow_finished / child_issue_created / child_barrier_released / plan_revision_* 事件装配与空子任务/未知状态回退
    const fullDetail = makeDetail([
      makeNode({
        nodeId: "n-sub-done",
        nodeOrder: 0,
        name: "完成子流",
        nodeType: "sub_workflow",
        status: "succeeded",
        attempt: 1,
      }),
      makeNode({
        nodeId: "n-bar-done",
        nodeOrder: 1,
        name: "清空屏障",
        nodeType: "child_issues",
        status: "succeeded",
        waitingReason: "custom_barrier",
        attempt: 1,
      }),
      makeNode({
        nodeId: "n-sub-cancelled",
        nodeOrder: 2,
        name: "已跳过子流",
        nodeType: "sub_workflow",
        status: "skipped",
        waitingReason: "custom_pause",
        attempt: 1,
      }),
    ]);
    const extraEvents: WorkflowRunEventRecord[] = [
      {
        seq: 1,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub-done",
        eventType: "node_started",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 1000,
      },
      {
        seq: 2,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub-done",
        eventType: "subworkflow_finished",
        attempt: 1,
        reworkCount: 0,
        payload: {
          childRunId: 120,
          status: "completed",
          summary: "子流已收尾",
        },
        createdAt: 2000,
      },
      {
        seq: 3,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub-done",
        eventType: "node_succeeded",
        attempt: 1,
        reworkCount: 0,
        payload: { summary: "完成" },
        createdAt: 2100,
      },
      {
        seq: 4,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar-done",
        eventType: "child_issue_created",
        attempt: 1,
        reworkCount: 0,
        payload: { childIssueId: 500 },
        createdAt: 2200,
      },
      {
        seq: 5,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar-done",
        eventType: "child_barrier_released",
        attempt: 1,
        reworkCount: 0,
        payload: { nodeId: "n-bar-done", totalChildren: 2 },
        createdAt: 2300,
      },
      {
        seq: 6,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_proposed",
        attempt: 0,
        reworkCount: 0,
        payload: { revisionId: 77 },
        createdAt: 2400,
      },
      {
        seq: 7,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_applied",
        attempt: 0,
        reworkCount: 0,
        payload: { revisionId: 77 },
        createdAt: 2500,
      },
      {
        seq: 8,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_rejected",
        attempt: 0,
        reworkCount: 0,
        payload: { revisionId: 78 },
        createdAt: 2600,
      },
      // nodeId 缺失与 payload 缺字段回退分支
      {
        seq: 9,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-missing",
        eventType: "subworkflow_started",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2700,
      },
      {
        seq: 10,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-missing",
        eventType: "subworkflow_finished",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2710,
      },
      {
        seq: 11,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-missing",
        eventType: "child_stage_advanced",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2720,
      },
      {
        seq: 12,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-missing",
        eventType: "child_barrier_released",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2730,
      },
      {
        seq: 13,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub-done",
        eventType: "subworkflow_started",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2740,
      },
      {
        seq: 14,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub-done",
        eventType: "subworkflow_finished",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2750,
      },
      {
        seq: 15,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar-done",
        eventType: "child_stage_advanced",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2760,
      },
      {
        seq: 16,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar-done",
        eventType: "child_barrier_released",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2770,
      },
      {
        seq: 17,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-bar-done",
        eventType: "node_succeeded",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 2780,
      },
      {
        seq: 18,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_proposed",
        attempt: 0,
        reworkCount: 0,
        payload: { revisionId: 999 },
        createdAt: 2790,
      },
      {
        seq: 19,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_proposed",
        attempt: 0,
        reworkCount: 0,
        payload: null,
        createdAt: 2800,
      },
    ];
    const fullFeed = assembleTeamCollabFeed({
      detail: fullDetail,
      events: extraEvents,
      sessions: [],
      planRevisions: [makeRevision({ id: 77 })],
      childIssues: [],
    });
    expect(
      fullFeed.filter(
        (i): i is TeamCollabPlanRevisionItem => i.kind === "plan_revision",
      ),
    ).toHaveLength(1);
    const fullBarriers = fullFeed.filter(
      (i): i is TeamCollabChildBarrierItem => i.kind === "child_barrier",
    );
    expect(fullBarriers).toHaveLength(3);
    expect(fullBarriers[0].summary).toBe("子流已收尾");
    expect(fullBarriers[1].barrierReleased).toBe(true);
    expect(fullBarriers[1].activeStage).toBeNull();
    expect(fullBarriers[2].node?.nodeId).toBe("n-sub-cancelled");

    const onOpenChildIssue = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <div>
          <TeamCollabChildBarrierCard item={fullBarriers[0]} />
          <TeamCollabChildBarrierCard item={fullBarriers[1]} />
          <TeamCollabChildBarrierCard
            item={{
              ...fullBarriers[0],
              childRunId: null,
              nestingDepth: null,
              childRunStatus: "custom_status",
              summary: null,
              node: null,
            }}
          />
          <TeamCollabChildBarrierCard
            item={{
              ...fullBarriers[1],
              node: null,
              childIssues: [
                makeIssue({
                  id: 301,
                  number: 31,
                  title: "评审中子单",
                  stage: 0,
                  status: "review",
                }),
                makeIssue({
                  id: 302,
                  number: 32,
                  title: "已取消子单",
                  stage: 0,
                  status: "cancelled",
                }),
              ],
            }}
            onOpenChildIssue={onOpenChildIssue}
          />
        </div>
      </I18nProvider>,
    );
    expect(screen.getByText("子流已收尾")).toBeInTheDocument();
    expect(screen.getByText("暂无关联子 Issue")).toBeInTheDocument();
    expect(screen.getByText("custom_status")).toBeInTheDocument();
    const issue31Row = screen.getByText(/#31 评审中子单/).closest("li")!;
    expect(within(issue31Row).getByText("待验收")).toBeInTheDocument();
    expect(within(issue31Row).queryByText("review")).toBeNull();
    const issue32Row = screen.getByText(/#32 已取消子单/).closest("li")!;
    expect(within(issue32Row).getByText("已取消")).toBeInTheDocument();
    expect(within(issue32Row).queryByText("cancelled")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "#31 评审中子单" }),
    );
    expect(onOpenChildIssue).toHaveBeenCalledWith(301);
  });

  it("isActive 复合门控隔离与 childRunId 为空时隐藏查看子 Run 按钮", () => {
    const baseBarrierNode = makeNode({
      nodeId: "n-bar-iso",
      nodeOrder: 0,
      name: "子任务屏障",
      nodeType: "child_issues",
      status: "waiting_children",
      attempt: 1,
    });
    const baseSubNode = makeNode({
      nodeId: "n-sub-iso",
      nodeOrder: 1,
      name: "子流屏障",
      nodeType: "sub_workflow",
      status: "running",
      attempt: 1,
    });

    const stageMatchNoRunning: TeamCollabChildBarrierItem = {
      kind: "child_barrier",
      id: "barrier:iso-1",
      barrierKind: "child_issues",
      node: baseBarrierNode,
      timestamp: 1000,
      childRunId: null,
      subWorkflowId: null,
      nestingDepth: null,
      childRunStatus: null,
      summary: null,
      activeStage: 0,
      totalChildren: 1,
      barrierReleased: false,
      childIssues: [
        makeIssue({
          id: 401,
          number: 41,
          title: "阶段零等待",
          stage: 0,
          status: "blocked",
        }),
      ],
    };
    const runningNoStageMatch: TeamCollabChildBarrierItem = {
      ...stageMatchNoRunning,
      id: "barrier:iso-2",
      activeStage: 0,
      childIssues: [
        makeIssue({
          id: 402,
          number: 42,
          title: "阶段一并行中",
          stage: 1,
          status: "running",
        }),
      ],
    };
    const subNoChildRunId: TeamCollabChildBarrierItem = {
      kind: "child_barrier",
      id: "barrier:iso-sub",
      barrierKind: "sub_workflow",
      node: baseSubNode,
      timestamp: 1000,
      childRunId: null,
      subWorkflowId: 5,
      nestingDepth: 1,
      childRunStatus: null,
      summary: null,
      activeStage: null,
      totalChildren: null,
      barrierReleased: false,
      childIssues: [],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabChildBarrierCard item={stageMatchNoRunning} />
      </I18nProvider>,
    );
    expect(
      within(screen.getByTestId("child-barrier-stage-0")).getByText("当前并行"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabChildBarrierCard item={runningNoStageMatch} />
      </I18nProvider>,
    );
    expect(
      within(screen.getByTestId("child-barrier-stage-1")).getByText("当前并行"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabChildBarrierCard
          item={subNoChildRunId}
          onOpenChildRun={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "查看子 Run" })).toBeNull();
  });
});

describe("TeamCollabOverviewPanel — 计划修订确认、子屏障与 @ 指令联调", () => {
  it("拉取修订与子 Issue，批准修订触发 decideWorkflowPlanRevision，且在 waiting_approval 下允许发送 @成员 指令", async () => {
    const user = userEvent.setup();
    const pendingRev = makeRevision();
    const appliedRev = makeRevision({
      status: "applied",
      appliedRevision: 2,
      decidedAt: 5000,
    });
    const detail = makeDetail(
      [
        makeNode({
          nodeId: "n-1",
          nodeOrder: 0,
          name: "静态检查",
          nodeType: "approval",
          status: "waiting_approval",
        }),
        makeNode({
          nodeId: "n-bar",
          nodeOrder: 1,
          name: "子任务屏障",
          nodeType: "child_issues",
          status: "waiting_children",
          waitingReason: "stage:0",
          attempt: 1,
        }),
      ],
      { status: "waiting_approval" },
    );

    listWorkflowPlanRevisionsMock.mockResolvedValue({
      revisions: [pendingRev],
    });
    listChildIssuesMock.mockResolvedValue({
      issues: [
        makeIssue({
          id: 301,
          number: 21,
          title: "联调子单",
          stage: 0,
          status: "running",
        }),
      ],
    });
    decideWorkflowPlanRevisionMock.mockResolvedValue({
      revision: appliedRev,
      run: detail,
    });
    dispatchWorkflowDirectiveMock.mockResolvedValue({
      event: {
        seq: 40,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {
          origin: "engine",
          targetMemberId: 101,
          targetMemberName: "架构师",
          sessionId: 902,
          round: 1,
          prompt: "确认子任务进度",
        },
        createdAt: 6000,
      },
      sessionId: 902,
      targetMemberId: 101,
      targetMemberName: "架构师",
      origin: "engine",
      directiveRoundsUsed: 1,
    });

    const onRefreshRun = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} onRefreshRun={onRefreshRun} />
      </I18nProvider>,
    );

    await waitFor(() =>
      expect(listWorkflowPlanRevisionsMock).toHaveBeenCalledWith({ runId: 10 }),
    );
    expect(listChildIssuesMock).toHaveBeenCalledWith({
      projectId: 1,
      parentIssueId: 42,
    });

    const approveBtn = await screen.findByRole("button", { name: "确认应用" });
    await user.click(approveBtn);

    await waitFor(() =>
      expect(decideWorkflowPlanRevisionMock).toHaveBeenCalledWith({
        revisionId: 77,
        approve: true,
      }),
    );
    expect(onRefreshRun).toHaveBeenCalled();

    // 子 Issue 屏障也已呈现
    expect(screen.getByText(/联调子单/)).toBeInTheDocument();

    // 在 waiting_approval 下输入 @架构师 并发送指令
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "@架构师 确认子任务进度");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(dispatchWorkflowDirectiveMock).toHaveBeenCalledWith({
        runId: 10,
        targetMemberId: 101,
        prompt: "@架构师 确认子任务进度",
      }),
    );
    expect(await screen.findByText("确认子任务进度")).toBeInTheDocument();

    // runId <= 0 时拦截 IPC
    listWorkflowPlanRevisionsMock.mockClear();
    listChildIssuesMock.mockClear();
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={makeDetail([], { id: 0, projectId: 0, issueId: 0 })}
        />
      </I18nProvider>,
    );
    expect(listWorkflowPlanRevisionsMock).not.toHaveBeenCalled();
    expect(listChildIssuesMock).not.toHaveBeenCalled();
  });

  it("支持拒绝计划修订、错误处理、实时事件重拉修订/子任务、加载异常降级与回调透传", async () => {
    const user = userEvent.setup();
    const pendingRev = makeRevision({ id: 88 });
    const otherRev = makeRevision({
      id: 89,
      status: "applied",
      appliedRevision: 2,
    });
    const rejectedRev = makeRevision({
      id: 88,
      status: "rejected",
      decisionReason: "暂不调整",
    });
    const detail = makeDetail([
      makeNode({
        nodeId: "n-sub",
        nodeOrder: 0,
        name: "子流",
        nodeType: "sub_workflow",
        status: "running",
        attempt: 1,
      }),
      makeNode({
        nodeId: "n-bar",
        nodeOrder: 1,
        name: "子任务屏障",
        nodeType: "child_issues",
        status: "waiting_children",
        waitingReason: "stage:0",
        attempt: 1,
      }),
    ]);

    listWorkflowPlanRevisionsMock
      .mockResolvedValueOnce({ revisions: [pendingRev, otherRev] })
      .mockRejectedValueOnce(new Error("rev load fail"));
    listChildIssuesMock
      .mockResolvedValueOnce({
        issues: [
          makeIssue({
            id: 302,
            number: 22,
            title: "回调联调子单",
            stage: 0,
            status: "running",
          }),
        ],
      })
      .mockRejectedValueOnce(new Error("child load fail"));
    decideWorkflowPlanRevisionMock
      .mockRejectedValueOnce(new Error("reject failed"))
      .mockResolvedValueOnce({ revision: rejectedRev, run: detail });

    const onOpenMemberTab = vi.fn();
    const onOpenChildRun = vi.fn();
    const onOpenChildIssue = vi.fn();

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={detail}
          onOpenMemberTab={onOpenMemberTab}
          onOpenChildRun={onOpenChildRun}
          onOpenChildIssue={onOpenChildIssue}
        />
      </I18nProvider>,
    );

    const rejectBtn = await screen.findByRole("button", { name: "拒绝修订" });
    await user.click(
      await screen.findByRole("button", { name: "#22 回调联调子单" }),
    );
    expect(onOpenChildIssue).toHaveBeenCalledWith(302);
    await user.click(rejectBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent("reject failed");

    // 再次点击拒绝成功并清除错误
    await user.click(screen.getByRole("button", { name: "拒绝修订" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "拒绝修订" })).toBeNull(),
    );

    // 推送 directive_dispatched + plan_revision_proposed + subworkflow_started 实时事件触发重拉（命中 catch 降级）与子 Run 回调透传
    act(() => {
      const evt1: WorkflowProgressEvent = {
        seq: 1,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "directive_dispatched",
        attempt: 1,
        reworkCount: 0,
        payload: {
          origin: "leader",
          targetMemberId: 101,
          targetMemberName: "架构师",
          sessionId: 666,
          round: 1,
          prompt: "实时指令",
        },
        createdAt: 7000,
      };
      const evt2: WorkflowProgressEvent = {
        seq: 2,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: null,
        eventType: "plan_revision_proposed",
        attempt: 1,
        reworkCount: 0,
        payload: { revisionId: 99 },
        createdAt: 7100,
      };
      const evt3: WorkflowProgressEvent = {
        seq: 3,
        runId: 10,
        issueId: 42,
        projectId: 1,
        nodeId: "n-sub",
        eventType: "subworkflow_started",
        attempt: 1,
        reworkCount: 0,
        payload: { childRunId: 777, subWorkflowId: 5, nestingDepth: 1 },
        createdAt: 7200,
      };
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt1 });
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt2 });
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt3 });
    });

    await waitFor(() =>
      expect(listWorkflowPlanRevisionsMock).toHaveBeenCalledTimes(2),
    );
    const openBtn = await screen.findByRole("button", { name: /打开会话/ });
    await user.click(openBtn);
    expect(onOpenMemberTab).toHaveBeenCalledWith(666, detail.nodes[0]);
    await user.click(await screen.findByRole("button", { name: "查看子 Run" }));
    expect(onOpenChildRun).toHaveBeenCalledWith(777);

    // 挂起拉取与决策期间切换 runId / 卸载，旧请求 settle 不污染新状态
    let resolveRevPending!: (v: {
      revisions: WorkflowPlanRevisionRecord[];
    }) => void;
    let rejectRevPending!: (e: Error) => void;
    let resolveChildPending!: (v: { issues: ChildIssueRecord[] }) => void;
    let rejectChildPending!: (e: Error) => void;
    let resolveDecidePending!: (v: {
      revision: WorkflowPlanRevisionRecord;
      run: WorkflowRunDetail;
    }) => void;
    let rejectDecidePending!: (e: Error) => void;

    listWorkflowPlanRevisionsMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveRevPending = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise((_r, reject) => (rejectRevPending = reject)),
      );
    listChildIssuesMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveChildPending = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise((_r, reject) => (rejectChildPending = reject)),
      );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeDetail([], { id: 20 })} />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={makeDetail([], { id: 21 })}
          onOpenChildRun={onOpenChildRun}
        />
      </I18nProvider>,
    );
    resolveRevPending({ revisions: [] });
    resolveChildPending({ issues: [] });
    rejectRevPending(new Error("late rev err"));
    rejectChildPending(new Error("late child err"));
    await Promise.resolve();

    // decideWorkflowPlanRevision 挂起时切换 runId / unmount
    listWorkflowPlanRevisionsMock.mockResolvedValueOnce({
      revisions: [makeRevision({ id: 199 })],
    });
    listChildIssuesMock.mockResolvedValueOnce({ issues: [] });
    decideWorkflowPlanRevisionMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveDecidePending = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise((_r, reject) => (rejectDecidePending = reject)),
      );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeDetail([], { id: 22 })} />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "确认应用" }));
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeDetail([], { id: 23 })} />
      </I18nProvider>,
    );
    resolveDecidePending({ revision: rejectedRev, run: detail });
    await Promise.resolve();

    listWorkflowPlanRevisionsMock.mockResolvedValueOnce({
      revisions: [],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={makeDetail([], { id: 25, issueId: 0 })}
        />
      </I18nProvider>,
    );
    await waitFor(() =>
      expect(listWorkflowPlanRevisionsMock).toHaveBeenCalledWith({ runId: 25 }),
    );

    listWorkflowPlanRevisionsMock.mockResolvedValueOnce({
      revisions: [makeRevision({ id: 200 })],
    });
    listChildIssuesMock.mockResolvedValueOnce({ issues: [] });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeDetail([], { id: 24 })} />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "确认应用" }));
    unmount();
    rejectDecidePending(new Error("late decide err"));
    await Promise.resolve();
  });
});
