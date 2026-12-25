import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import type { TeamCollabFeedItem } from "./team-collab-types";

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 10,
    nodeId: "n-dev",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 2,
    rejectToNodeId: "n-dev",
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 101,
    memberNameSnapshot: "Coder",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeDetail(nodes: WorkflowRunNodeRecord[]): WorkflowRunDetail {
  return {
    run: {
      id: 10,
      projectId: 1,
      issueId: 42,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准研发流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: {
          workflow: {
            id: 1,
            name: "标准研发流",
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
            enableLeader: false,
            leaderMemberId: null,
            maxDispatchRounds: 2,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [],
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
      workspacePath: null,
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
    },
    nodes,
  };
}

function makeEvent(
  overrides: Partial<WorkflowRunEventRecord> = {},
): WorkflowRunEventRecord {
  return {
    seq: 1,
    runId: 10,
    issueId: 42,
    projectId: 1,
    nodeId: "n-dev",
    eventType: "node_skipped",
    attempt: 1,
    reworkCount: 0,
    payload: {},
    createdAt: 1000,
    ...overrides,
  };
}

describe("assembleTeamCollabFeed node_skipped 模板禁用过滤", () => {
  it("按 payload.skipReason ?? node?.skipReason ?? null 互异值碰撞隐藏模板禁用项并保留其他跳过原因", () => {
    const detail = makeDetail([
      makeNode({
        id: 1,
        nodeId: "n-payload-disabled",
        nodeOrder: 0,
        name: "载荷禁用覆盖节点启动跳过",
        status: "skipped",
        skipReason: "skipped_at_launch",
      }),
      makeNode({
        id: 2,
        nodeId: "n-payload-launch",
        nodeOrder: 1,
        name: "载荷启动跳过覆盖节点禁用",
        status: "skipped",
        skipReason: "disabled_in_template",
      }),
      makeNode({
        id: 3,
        nodeId: "n-node-disabled",
        nodeOrder: 2,
        name: "节点回退禁用",
        status: "skipped",
        skipReason: "disabled_in_template",
      }),
      makeNode({
        id: 4,
        nodeId: "n-node-launch",
        nodeOrder: 3,
        name: "节点回退启动跳过",
        status: "skipped",
        skipReason: "skipped_at_launch",
      }),
      makeNode({
        id: 5,
        nodeId: "n-both-null",
        nodeOrder: 4,
        name: "双空回退",
        status: "skipped",
        skipReason: null,
      }),
      makeNode({
        id: 6,
        nodeId: "n-plan-rev",
        nodeOrder: 5,
        name: "计划修订跳过",
        status: "skipped",
        skipReason: null,
      }),
    ]);

    const events: WorkflowRunEventRecord[] = [
      makeEvent({
        seq: 1,
        nodeId: "n-payload-disabled",
        payload: { skipReason: "disabled_in_template" },
      }),
      makeEvent({
        seq: 2,
        nodeId: "n-payload-launch",
        payload: { skipReason: "skipped_at_launch" },
      }),
      makeEvent({
        seq: 3,
        nodeId: "n-node-disabled",
        payload: null,
      }),
      makeEvent({
        seq: 4,
        nodeId: "n-node-disabled",
        payload: {},
      }),
      makeEvent({
        seq: 5,
        nodeId: "n-node-launch",
        payload: null,
      }),
      makeEvent({
        seq: 6,
        nodeId: "n-both-null",
        payload: null,
      }),
      makeEvent({
        seq: 7,
        nodeId: "n-missing",
        payload: null,
      }),
      makeEvent({
        seq: 8,
        nodeId: "n-plan-rev",
        payload: { skipReason: "skipped_by_plan_revision" },
      }),
    ];

    const feed = assembleTeamCollabFeed({
      detail,
      events,
      sessions: [
        makeAgentSession({
          sessionId: 501,
          projectId: 1,
          workflowRunNodeId: "run:10:node:n-dev:attempt:1",
        }),
      ],
    });
    const skipped = feed.filter(
      (item): item is Extract<TeamCollabFeedItem, { kind: "engine_handoff" }> =>
        item.kind === "engine_handoff" && item.eventType === "node_skipped",
    );

    expect(
      skipped.map((item) => ({
        id: item.id,
        nodeId: item.nodeId,
        nodeName: item.nodeName,
        reason: item.reason,
      })),
    ).toEqual([
      {
        id: "handoff:2",
        nodeId: "n-payload-launch",
        nodeName: "载荷启动跳过覆盖节点禁用",
        reason: "skipped_at_launch",
      },
      {
        id: "handoff:5",
        nodeId: "n-node-launch",
        nodeName: "节点回退启动跳过",
        reason: "skipped_at_launch",
      },
      {
        id: "handoff:6",
        nodeId: "n-both-null",
        nodeName: "双空回退",
        reason: null,
      },
      {
        id: "handoff:7",
        nodeId: "n-missing",
        nodeName: "n-missing",
        reason: null,
      },
      {
        id: "handoff:8",
        nodeId: "n-plan-rev",
        nodeName: "计划修订跳过",
        reason: "skipped_by_plan_revision",
      },
    ]);
  });
});
