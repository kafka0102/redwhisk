import { describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  createMemberTabsProjector,
  createReadSyntheticIdsStore,
  findWaitingNode,
  selectTeamCollabSessions,
} from "./workflow-bridge-stores";

function makeNode(
  runId: number,
  nodeId: string,
  sessionId: number | null,
  status: WorkflowRunNodeRecord["status"] = "running",
  memberNameSnapshot = "成员",
): WorkflowRunNodeRecord {
  return {
    id: runId * 100 + (sessionId ?? 1),
    runId,
    nodeId,
    nodeOrder: 0,
    name: `节点-${nodeId}`,
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 1,
    memberNameSnapshot,
    agentTypeSnapshot: "claude",
    sessionId,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 2000,
  };
}

function makeDetail(
  id: number,
  anchorSessionId: number | null,
  nodes: WorkflowRunNodeRecord[] = [makeNode(id, "n0", anchorSessionId)],
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 1,
      workflowNameSnapshot: "交付流",
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      } as unknown as WorkflowRunDetail["run"]["snapshot"],
      status: "waiting_approval",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? "n0",
      anchorSessionId,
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
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 2000,
    },
    nodes,
  };
}

describe("workflow-bridge-stores", () => {
  it("createReadSyntheticIdsStore 在同尺寸不同成员时替换快照并通知，重复 markRead 不重复通知", () => {
    const store = createReadSyntheticIdsStore();
    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    store.markRead(-30);
    expect(listener).toHaveBeenCalledTimes(1);
    const snap1 = store.getSnapshot();
    store.markRead(-30);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(snap1);

    store.sync(new Set([-31]), -31);
    expect(listener).toHaveBeenCalledTimes(2);
    expect([...store.getSnapshot()]).toEqual([-31]);

    const snap2 = store.getSnapshot();
    store.sync(new Set([-31]), -31);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toBe(snap2);

    store.sync(new Set([-31, -32]), null);
    expect([...store.getSnapshot()]).toEqual([-31]);
    store.sync(new Set([-31, -32]), -99);
    expect([...store.getSnapshot()]).toEqual([-31]);

    unsub();
  });

  it("覆盖等待节点识别、Run 会话筛选三分支与成员 Tab 增量复用/重建", () => {
    const waitingNode = makeNode(12, "w0", 100, "waiting_approval");
    const failedNode = makeNode(12, "f0", 101, "failed");
    const runningNode = makeNode(12, "r0", 102, "running");
    expect(
      findWaitingNode(makeDetail(12, 100, [runningNode, waitingNode])),
    ).toBe(waitingNode);
    expect(
      findWaitingNode(makeDetail(12, 100, [runningNode, failedNode])),
    ).toBe(failedNode);
    expect(findWaitingNode(makeDetail(12, 100, [runningNode]))).toBeNull();

    const run = makeDetail(12, 100, [makeNode(12, "n0", 101, "running")]);
    const byOwned = makeAgentSession({
      sessionId: 101,
      issueId: 999,
      workflowRunNodeId: null,
    });
    const byIssue = makeAgentSession({
      sessionId: 202,
      issueId: 40,
      workflowRunNodeId: null,
    });
    const byRunPrefix = makeAgentSession({
      sessionId: 303,
      issueId: 999,
      workflowRunNodeId: "run:12:directive:1",
    });
    const unrelated = makeAgentSession({
      sessionId: 404,
      issueId: 999,
      workflowRunNodeId: "run:99:node:x",
    });
    const selected = selectTeamCollabSessions(
      run,
      new Map([
        [101, byOwned],
        [202, byIssue],
        [303, byRunPrefix],
        [404, unrelated],
      ]),
      [],
    );
    expect(selected.map((s) => s.sessionId)).toEqual([101, 202, 303]);

    const project = createMemberTabsProjector();
    const renderContent = (id: number) => <div data-id={id} />;
    const d1 = makeDetail(12, 100, [
      makeNode(12, "n0", 501, "waiting_approval", "架构师"),
      makeNode(12, "n1", 502, "running", "测试"),
    ]);
    expect(project({ 100: d1 }, { 12: [] }, renderContent)).toEqual({});

    const r1 = project({ 100: d1 }, { 12: [501, 502] }, renderContent);
    expect(r1[100][0].status).toBe("waiting_approval");
    expect(r1[100][1].status).toBe("running");

    const rDisplayMoved = project(
      { 101: d1 },
      { 12: [501, 502] },
      renderContent,
    );
    expect(rDisplayMoved[101]).not.toBe(r1[100]);
    expect(rDisplayMoved[101][0]).toBe(r1[100][0]);

    const dLabelChanged = makeDetail(12, 101, [
      makeNode(12, "n0", 501, "waiting_approval", "首席架构师"),
      makeNode(12, "n1", 502, "running", "测试"),
    ]);
    const rLabelChanged = project(
      { 101: dLabelChanged },
      { 12: [501, 502] },
      renderContent,
    );
    expect(rLabelChanged).not.toBe(rDisplayMoved);
    expect(rLabelChanged[101]).not.toBe(rDisplayMoved[101]);
    expect(rLabelChanged[101][0].label).toBe("首席架构师");
    expect(rLabelChanged[101][1]).toBe(rDisplayMoved[101][1]);

    const dStatusChanged = makeDetail(12, 101, [
      makeNode(12, "n0", 501, "succeeded", "首席架构师"),
      makeNode(12, "n1", 502, "running", "测试"),
    ]);
    const rStatusChanged = project(
      { 101: dStatusChanged },
      { 12: [501, 502] },
      renderContent,
    );
    expect(rStatusChanged).not.toBe(rLabelChanged);
    expect(rStatusChanged[101]).not.toBe(rLabelChanged[101]);
    expect(rStatusChanged[101][0].status).toBe("completed");

    const rShrunk = project(
      { 101: dStatusChanged },
      { 12: [501] },
      renderContent,
    );
    expect(rShrunk).not.toBe(rStatusChanged);
    expect(rShrunk[101]).toHaveLength(1);
    expect(rShrunk[101][0]).toBe(rStatusChanged[101][0]);

    expect(project({ 101: dStatusChanged }, { 12: [501] }, renderContent)).toBe(
      rShrunk,
    );
  });
});
