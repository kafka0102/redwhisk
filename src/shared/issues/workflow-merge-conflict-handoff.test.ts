import { beforeEach, describe, expect, it, vi } from "vitest";

import { dispatchWorkflowDirective } from "../commands/workflow-directive-commands";
import {
  getWorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../commands/workflow-run-commands";
import {
  resolveWorkflowMergeConflictTargetMemberId,
  tryDispatchWorkflowMergeConflictDirective,
} from "./workflow-merge-conflict-handoff";

vi.mock("../commands/workflow-run-commands", () => ({
  getWorkflowRun: vi.fn(),
}));

vi.mock("../commands/workflow-directive-commands", () => ({
  dispatchWorkflowDirective: vi.fn(),
}));

const getWorkflowRunMock = vi.mocked(getWorkflowRun);
const dispatchDirectiveMock = vi.mocked(dispatchWorkflowDirective);

type MemberEntry =
  WorkflowRunDetail["run"]["snapshot"]["execution"]["members"][number];

function makeMember(
  id: number,
  options: {
    memberProfileId?: number | null;
    snapshotProfileId?: number | null;
  } = {},
): MemberEntry {
  return {
    member: {
      id,
      teamId: 1,
      name: `Member-${id}`,
      rolePrompt: "",
      agentProfileId: options.memberProfileId ?? null,
      modelOverride: null,
      effortOverride: null,
      sortOrder: id,
    },
    agentProfile:
      options.snapshotProfileId != null
        ? {
            id: options.snapshotProfileId,
            name: `Profile-${options.snapshotProfileId}`,
            agentType: "codex",
            command: "codex",
            mode: "full-auto",
            dangerous: true,
            enabled: true,
          }
        : null,
    requiredSkills: [],
    availableSkills: [],
  } as unknown as MemberEntry;
}

function makeNode(
  nodeId: string,
  nodeOrder: number,
  teamMemberId: number | null,
  status: WorkflowRunNodeRecord["status"] = "succeeded",
): WorkflowRunNodeRecord {
  return {
    id: nodeOrder + 1,
    runId: 10,
    nodeId,
    nodeOrder,
    name: nodeId,
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId,
    memberNameSnapshot: null,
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
    updatedAt: 1,
  };
}

function makeRunDetail(params: {
  id?: number;
  status?: WorkflowRunDetail["run"]["status"];
  anchorSessionId?: number | null;
  enableLeader?: boolean;
  leaderMemberId?: number | null;
  members: MemberEntry[];
  nodes: WorkflowRunNodeRecord[];
}): WorkflowRunDetail {
  return {
    run: {
      id: params.id ?? 10,
      projectId: 1,
      issueId: 99,
      workflowDefinitionId: 1,
      teamId: 1,
      workflowNameSnapshot: "WF",
      teamNameSnapshot: "Team",
      snapshot: {
        execution: {
          workflow:
            {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["workflow"],
          team: {
            id: 1,
            name: "Team",
            enableLeader: params.enableLeader ?? false,
            leaderMemberId: params.leaderMemberId ?? null,
          } as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          members: params.members,
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: params.status ?? "completed",
      revision: 1,
      activeNodeId: null,
      anchorSessionId:
        params.anchorSessionId === undefined ? 500 : params.anchorSessionId,
      sourceSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1,
      finishedAt: 2,
      updatedAt: 2,
    },
    nodes: params.nodes,
  };
}

describe("workflow-merge-conflict-handoff", () => {
  beforeEach(() => {
    getWorkflowRunMock.mockReset();
    dispatchDirectiveMock.mockReset();
    dispatchDirectiveMock.mockResolvedValue({
      event: {} as never,
      sessionId: 888,
      targetMemberId: 1,
      targetMemberName: "Leader",
      origin: "user",
      directiveRoundsUsed: 1,
    });
  });

  it("启用 Leader 且 Leader 具备 member.agentProfileId 时返回 leader 并派发 targetMemberId: null；仅 agentProfile.id 非空时回退下一优先级成员", async () => {
    const detailByMemberProfile = makeRunDetail({
      enableLeader: true,
      leaderMemberId: 1,
      anchorSessionId: 501,
      members: [
        makeMember(1, { memberProfileId: 11 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [makeNode("dev", 1, 2)],
    });
    expect(
      resolveWorkflowMergeConflictTargetMemberId(detailByMemberProfile),
    ).toEqual({
      kind: "leader",
    });

    getWorkflowRunMock.mockResolvedValueOnce(detailByMemberProfile);
    const res = await tryDispatchWorkflowMergeConflictDirective({
      runId: 10,
      prompt: "resolve conflict",
    });

    expect(dispatchDirectiveMock).toHaveBeenCalledWith({
      runId: 10,
      targetMemberId: null,
      prompt: "resolve conflict",
    });
    expect(res).toEqual({
      handled: true,
      runId: 10,
      displaySessionId: 501,
      directiveSessionId: 888,
    });

    // 后端 directive_service 仅读取 member.agent_profile_id，不回退 agent_profile.id。
    const leaderWithOnlySnapshotProfile = makeRunDetail({
      enableLeader: true,
      leaderMemberId: 1,
      anchorSessionId: 501,
      members: [
        makeMember(1, { snapshotProfileId: 21 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [makeNode("dev", 1, 2)],
    });
    expect(
      resolveWorkflowMergeConflictTargetMemberId(leaderWithOnlySnapshotProfile),
    ).toEqual({
      kind: "member",
      memberId: 2,
    });
  });

  it("Leader 无有效 profile 时回退末非跳过 AI 节点成员，无 Leader 时跳过 skipped 与无 teamMemberId 节点", async () => {
    const leaderWithoutProfile = makeRunDetail({
      enableLeader: true,
      leaderMemberId: 1,
      members: [
        makeMember(1),
        makeMember(2, { memberProfileId: 12 }),
        makeMember(3, { memberProfileId: 13 }),
      ],
      nodes: [
        makeNode("early", 0, 2, "succeeded"),
        makeNode("late", 1, 3, "succeeded"),
        makeNode("gate", 2, null, "succeeded"),
        makeNode("skipped", 3, 2, "skipped"),
      ],
    });
    getWorkflowRunMock.mockResolvedValueOnce(leaderWithoutProfile);
    const res = await tryDispatchWorkflowMergeConflictDirective({
      runId: 10,
      prompt: "merge",
    });
    expect(dispatchDirectiveMock).toHaveBeenCalledWith({
      runId: 10,
      targetMemberId: 3,
      prompt: "merge",
    });
    expect(res).toMatchObject({ handled: true, displaySessionId: 500 });

    const noLeader = makeRunDetail({
      enableLeader: false,
      leaderMemberId: 1,
      members: [
        makeMember(1, { memberProfileId: 11 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [
        makeNode("n1", 0, 2, "succeeded"),
        makeNode("n2", 1, 1, "skipped"),
      ],
    });
    expect(resolveWorkflowMergeConflictTargetMemberId(noLeader)).toEqual({
      kind: "member",
      memberId: 2,
    });
  });

  it("Leader 为 null、不存在，或节点引用缺失成员时均跳过并回退下一优先级成员", () => {
    const leaderIdNull = makeRunDetail({
      enableLeader: true,
      leaderMemberId: null,
      members: [
        makeMember(1, { memberProfileId: 11 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [makeNode("dev", 0, 2, "succeeded")],
    });
    expect(resolveWorkflowMergeConflictTargetMemberId(leaderIdNull)).toEqual({
      kind: "member",
      memberId: 2,
    });

    const missingLeader = makeRunDetail({
      enableLeader: true,
      leaderMemberId: 999,
      members: [
        makeMember(1, { memberProfileId: 11 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [makeNode("dev", 0, 2, "succeeded")],
    });
    expect(resolveWorkflowMergeConflictTargetMemberId(missingLeader)).toEqual({
      kind: "member",
      memberId: 2,
    });

    const missingNodeMember = makeRunDetail({
      enableLeader: false,
      members: [
        makeMember(1, { memberProfileId: 11 }),
        makeMember(2, { memberProfileId: 12 }),
      ],
      nodes: [
        makeNode("early", 0, 2, "succeeded"),
        makeNode("dangling", 1, 888, "succeeded"),
      ],
    });
    expect(
      resolveWorkflowMergeConflictTargetMemberId(missingNodeMember),
    ).toEqual({
      kind: "member",
      memberId: 2,
    });
  });

  it("节点成员均无有效 profile 时回退 snapshot 首个有效成员，全员无 member.agentProfileId 返回 handled: false", async () => {
    const fallbackDetail = makeRunDetail({
      anchorSessionId: null,
      id: 42,
      members: [makeMember(1), makeMember(2, { memberProfileId: 22 })],
      nodes: [makeNode("n1", 0, 1, "succeeded")],
    });
    getWorkflowRunMock.mockResolvedValueOnce(fallbackDetail);
    const fallbackRes = await tryDispatchWorkflowMergeConflictDirective({
      runId: 42,
      prompt: "fix",
    });
    expect(dispatchDirectiveMock).toHaveBeenCalledWith({
      runId: 42,
      targetMemberId: 2,
      prompt: "fix",
    });
    expect(fallbackRes).toEqual({
      handled: true,
      runId: 42,
      displaySessionId: -42,
      directiveSessionId: 888,
    });

    const emptyDetail = makeRunDetail({
      members: [makeMember(1, { snapshotProfileId: 21 }), makeMember(2)],
      nodes: [makeNode("n1", 0, 1, "succeeded")],
    });
    getWorkflowRunMock.mockResolvedValueOnce(emptyDetail);
    expect(
      await tryDispatchWorkflowMergeConflictDirective({
        runId: 10,
        prompt: "fix",
      }),
    ).toEqual({ handled: false });
    expect(dispatchDirectiveMock).toHaveBeenCalledTimes(1);
  });

  it("cancelled Run 返回 handled: false 且不派发 Directive", async () => {
    getWorkflowRunMock.mockResolvedValueOnce(
      makeRunDetail({
        status: "cancelled",
        members: [makeMember(1, { memberProfileId: 11 })],
        nodes: [],
      }),
    );
    expect(
      await tryDispatchWorkflowMergeConflictDirective({
        runId: 10,
        prompt: "fix",
      }),
    ).toEqual({ handled: false });
    expect(dispatchDirectiveMock).not.toHaveBeenCalled();
  });

  it("dispatchWorkflowDirective 抛错时直接透传不静默吞错", async () => {
    getWorkflowRunMock.mockResolvedValueOnce(
      makeRunDetail({
        enableLeader: true,
        leaderMemberId: 1,
        members: [makeMember(1, { memberProfileId: 11 })],
        nodes: [],
      }),
    );
    dispatchDirectiveMock.mockRejectedValueOnce(new Error("directive boom"));
    await expect(
      tryDispatchWorkflowMergeConflictDirective({
        runId: 10,
        prompt: "fix",
      }),
    ).rejects.toThrow("directive boom");
  });
});
