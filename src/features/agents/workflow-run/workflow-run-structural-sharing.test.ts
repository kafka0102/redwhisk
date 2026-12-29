import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  createWorkflowRunsProjector,
  mergeWorkflowRunsWithStructuralSharing,
} from "./workflow-run-structural-sharing";

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 10,
    nodeId: "n0",
    nodeOrder: 0,
    name: "设计",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 7,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "claude",
    sessionId: 101,
    gateDecision: null,
    gateReason: null,
    summary: "进行中",
    gateResult: { passed: true, checks: ["lint", { name: "type", ok: true }] },
    skipReason: null,
    waitingReason: null,
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    updatedAt: 1_700_000_005_000,
    ...overrides,
  };
}

function makeDetail(
  overrides: Partial<WorkflowRunRecord> = {},
  nodes: WorkflowRunNodeRecord[] = [makeNode()],
  extra: Partial<Pick<WorkflowRunDetail, "initialPrompt">> = {},
): WorkflowRunDetail {
  const id = overrides.id ?? 10;
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 3,
      teamId: 5,
      workflowNameSnapshot: "标准研发流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: {
          members: [{ agentProfile: { agentType: "claude" } }],
        } as unknown as WorkflowRunRecord["snapshot"]["execution"],
        overrides: [{ nodeId: "n0", agentProfileId: 1, model: "opus" }],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "running",
      revision: 1,
      activeNodeId: "n0",
      anchorSessionId: 101,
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
      startedAt: 1_700_000_000_000,
      finishedAt: null,
      updatedAt: 1_700_000_005_000,
      ...overrides,
    },
    nodes: nodes.map((node) => ({ ...node, runId: id })),
    ...extra,
  };
}

describe("mergeWorkflowRunsWithStructuralSharing", () => {
  it("同引用或双空数组直接复用 prev", () => {
    const empty: WorkflowRunDetail[] = [];
    expect(mergeWorkflowRunsWithStructuralSharing(empty, [])).toBe(empty);

    const list = [makeDetail()];
    expect(mergeWorkflowRunsWithStructuralSharing(list, list)).toBe(list);
  });

  it("snapshot 与 gateResult 递归值相等时复用原 detail、run、node 与整数组引用", () => {
    const prev = [
      makeDetail(
        { id: 10 },
        [
          makeNode({
            id: 1,
            nodeId: "n0",
            gateResult: {
              passed: true,
              score: Number.NaN,
              nested: [1, { k: "v", nil: null }],
            },
          }),
        ],
        { initialPrompt: "初始指令" },
      ),
    ];
    const next = [
      makeDetail(
        { id: 10 },
        [
          makeNode({
            id: 1,
            nodeId: "n0",
            gateResult: {
              passed: true,
              score: Number.NaN,
              nested: [1, { k: "v", nil: null }],
            },
          }),
        ],
        { initialPrompt: "初始指令" },
      ),
    ];

    const merged = mergeWorkflowRunsWithStructuralSharing(prev, next);
    expect(merged).toBe(prev);
    expect(merged[0]).toBe(prev[0]);
    expect(merged[0].run).toBe(prev[0].run);
    expect(merged[0].nodes[0]).toBe(prev[0].nodes[0]);
  });

  it("仅 snapshot 嵌套字段变更时更新 run 并复用未变 nodes 引用", () => {
    const prevDetail = makeDetail({ id: 10 }, [
      makeNode({ id: 1, nodeId: "n0" }),
      makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 102 }),
    ]);
    const nextDetail = makeDetail(
      {
        id: 10,
        snapshot: {
          ...prevDetail.run.snapshot,
          overrides: [{ nodeId: "n0", agentProfileId: 1, model: "sonnet" }],
        },
      },
      [
        makeNode({ id: 1, nodeId: "n0" }),
        makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 102 }),
      ],
    );

    const merged = mergeWorkflowRunsWithStructuralSharing(
      [prevDetail],
      [nextDetail],
    );
    expect(merged[0]).not.toBe(prevDetail);
    expect(merged[0].run).toBe(nextDetail.run);
    expect(merged[0].nodes).toBe(prevDetail.nodes);
    expect(merged[0].nodes[0]).toBe(prevDetail.nodes[0]);
  });

  it("覆盖 gateResult 嵌套差异、对象键数、数组长度、null 与 undefined 差异，未变节点与 run 复用引用", () => {
    const variants: Array<[unknown, unknown]> = [
      [{ a: 1 }, { a: 2 }],
      [{ a: 1 }, { a: 1, b: 2 }],
      [{ a: 1 }, { b: 1 }],
      [{ a: undefined }, { b: undefined }],
      [
        [1, 2],
        [1, 2, 3],
      ],
      [
        [1, 2],
        [1, 3],
      ],
      [[1], { 0: 1, length: 1 }],
      [{ 0: 1, length: 1 }, [1]],
      [[1], { 0: 1 }],
      [{ 0: 1 }, [1]],
      [null, { a: 1 }],
      [{ a: 1 }, null],
      ["x", { 0: "x" }],
      [{ 0: "x" }, "x"],
      [undefined, null],
      ["ok", "fail"],
    ];

    for (const [prevGate, nextGate] of variants) {
      const prevDetail = makeDetail({ id: 10 }, [
        makeNode({ id: 1, nodeId: "n0", gateResult: prevGate }),
        makeNode({
          id: 2,
          nodeId: "n1",
          nodeOrder: 1,
          gateResult: { ok: true },
        }),
      ]);
      const nextDetail = makeDetail({ id: 10 }, [
        makeNode({ id: 1, nodeId: "n0", gateResult: nextGate }),
        makeNode({
          id: 2,
          nodeId: "n1",
          nodeOrder: 1,
          gateResult: { ok: true },
        }),
      ]);

      const merged = mergeWorkflowRunsWithStructuralSharing(
        [prevDetail],
        [nextDetail],
      );
      expect(merged[0]).not.toBe(prevDetail);
      expect(merged[0].run).toBe(prevDetail.run);
      expect(merged[0].nodes[0]).toBe(nextDetail.nodes[0]);
      expect(merged[0].nodes[1]).toBe(prevDetail.nodes[1]);
    }
  });

  it("覆盖 detail 额外字段变更、节点字段数/新增/重排、以及 run 新增/重排", () => {
    const prevA = makeDetail({ id: 10, issueId: 40 }, [
      makeNode({ id: 1, nodeId: "n0" }),
    ]);
    const prevB = makeDetail({ id: 20, issueId: 41, anchorSessionId: 201 }, [
      makeNode({ id: 3, nodeId: "m0", sessionId: 201 }),
    ]);

    const withPrompt = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [
        makeDetail(
          { id: 10, issueId: 40 },
          [makeNode({ id: 1, nodeId: "n0" })],
          { initialPrompt: "新增" },
        ),
      ],
    );
    expect(withPrompt[0]).not.toBe(prevA);
    expect(withPrompt[0].run).toBe(prevA.run);
    expect(withPrompt[0].nodes).toBe(prevA.nodes);

    const samePrompt = mergeWorkflowRunsWithStructuralSharing(withPrompt, [
      makeDetail({ id: 10, issueId: 40 }, [makeNode({ id: 1, nodeId: "n0" })], {
        initialPrompt: "新增",
      }),
    ]);
    expect(samePrompt).toBe(withPrompt);

    const nodeFieldChanged = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [
        makeDetail({ id: 10, issueId: 40 }, [
          {
            ...makeNode({ id: 1, nodeId: "n0" }),
            extraKey: 1,
          } as WorkflowRunNodeRecord,
        ]),
      ],
    );
    expect(nodeFieldChanged[0].nodes[0]).not.toBe(prevA.nodes[0]);

    const runFieldChanged = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [
        makeDetail(
          {
            id: 10,
            issueId: 40,
            baseCommitSha: "abc",
          } as Partial<WorkflowRunRecord>,
          [makeNode({ id: 1, nodeId: "n0" })],
        ),
      ],
    );
    expect(runFieldChanged[0].run).not.toBe(prevA.run);
    expect(runFieldChanged[0].nodes).toBe(prevA.nodes);

    const runReordered = mergeWorkflowRunsWithStructuralSharing(
      [prevA, prevB],
      [
        makeDetail({ id: 20, issueId: 41, anchorSessionId: 201 }, [
          makeNode({ id: 3, nodeId: "m0", sessionId: 201 }),
        ]),
        makeDetail({ id: 10, issueId: 40 }, [
          makeNode({ id: 1, nodeId: "n0" }),
        ]),
      ],
    );
    expect(runReordered).not.toEqual([]);
    expect(runReordered[0]).toBe(prevB);
    expect(runReordered[1]).toBe(prevA);

    const runAdded = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [prevA, prevB],
    );
    expect(runAdded[0]).toBe(prevA);
    expect(runAdded[1]).toBe(prevB);

    // same keys length, different key name on node (areObjectsEqual hasOwnProperty false)
    const diffNodeKey = mergeWorkflowRunsWithStructuralSharing(
      [
        makeDetail({ id: 10, issueId: 40 }, [
          {
            ...makeNode({ id: 1, nodeId: "n0" }),
            k1: 1,
          } as WorkflowRunNodeRecord,
        ]),
      ],
      [
        makeDetail({ id: 10, issueId: 40 }, [
          {
            ...makeNode({ id: 1, nodeId: "n0" }),
            k2: 1,
          } as WorkflowRunNodeRecord,
        ]),
      ],
    );
    expect(diffNodeKey[0].nodes[0]).not.toBe(prevA.nodes[0]);

    // same nodes array reference inside a new detail object (mergeWorkflowRunNodes fast return)
    const sharedNodesDetail = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [{ ...prevA, run: { ...prevA.run, revision: 2 } }],
    );
    expect(sharedNodesDetail[0].nodes).toBe(prevA.nodes);
    expect(sharedNodesDetail[0].run.revision).toBe(2);

    // same extra field count, different extra field name / value (areDetailExtraFieldsEqual)
    const diffExtraVal = mergeWorkflowRunsWithStructuralSharing(withPrompt, [
      makeDetail({ id: 10, issueId: 40 }, [makeNode({ id: 1, nodeId: "n0" })], {
        initialPrompt: "改写",
      }),
    ]);
    expect(diffExtraVal[0]).not.toBe(withPrompt[0]);
    expect(diffExtraVal[0].run).toBe(withPrompt[0].run);
    expect(diffExtraVal[0].nodes).toBe(withPrompt[0].nodes);

    const diffExtraKey = mergeWorkflowRunsWithStructuralSharing(
      [
        {
          ...prevA,
          extraA: undefined,
        } as WorkflowRunDetail,
      ],
      [
        {
          ...prevA,
          extraB: undefined,
        } as WorkflowRunDetail,
      ],
    );
    expect(diffExtraKey[0]).toHaveProperty("extraB", undefined);

    // 既有 run 新增节点时正确纳入并保留未变节点引用
    const nodeAdded = mergeWorkflowRunsWithStructuralSharing(
      [prevA],
      [
        makeDetail({ id: 10, issueId: 40 }, [
          makeNode({ id: 1, nodeId: "n0" }),
          makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 102 }),
        ]),
      ],
    );
    expect(nodeAdded[0].nodes).toHaveLength(2);
    expect(nodeAdded[0].nodes[0]).toBe(prevA.nodes[0]);
  });
});

describe("createWorkflowRunsProjector", () => {
  it("后台无关会话权限变化不击穿未变工作流的 meta、teamMembers、runsByDisplaySessionId、合成会话与集合引用", () => {
    const projector = createWorkflowRunsProjector();
    const anchorA = makeAgentSession({
      sessionId: 101,
      issueId: 40,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:10:node:n0:attempt:1",
    });
    const standalone = makeAgentSession({
      sessionId: 999,
      issueId: null,
      sessionKind: "standalone",
    });
    const runA = makeDetail(
      { id: 10, issueId: 40, anchorSessionId: 101, status: "running" },
      [makeNode({ id: 1, nodeId: "n0", sessionId: 101, status: "running" })],
    );
    const runB = makeDetail(
      { id: 20, issueId: 41, anchorSessionId: null, status: "running" },
      [
        makeNode({
          id: 2,
          nodeId: "m0",
          sessionId: 202,
          status: "running",
          nodeType: "script",
        }),
      ],
    );
    const childB = makeAgentSession({
      sessionId: 202,
      issueId: 41,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:20:node:m0:attempt:1",
    });
    const runs = [runA, runB];
    const sessions = [anchorA, childB, standalone];

    const first = projector({
      sessions,
      runs,
      pendingPermissionSessionIds: new Set(),
      nowMs: 1_700_000_010_000,
    });

    // 非工作流后台会话权限变化 + 时间推进：所有引用与容器全量复用
    const second = projector({
      sessions,
      runs,
      pendingPermissionSessionIds: new Set([999]),
      nowMs: 1_700_000_090_000,
    });
    expect(second).toBe(first);
    expect(second.executionMetaBySessionId).toBe(
      first.executionMetaBySessionId,
    );
    expect(second.teamMembersBySessionId).toBe(first.teamMembersBySessionId);
    expect(second.runsByDisplaySessionId).toBe(first.runsByDisplaySessionId);
    expect(second.projectedSessions).toBe(first.projectedSessions);
    expect(second.hiddenSessionIds).toBe(first.hiddenSessionIds);
    expect(second.externalWaitingConfirmSessionIds).toBe(
      first.externalWaitingConfirmSessionIds,
    );
    expect(second.resolveDisplaySessionId).toBe(first.resolveDisplaySessionId);

    // 仅工作流 B 的成员会话进入权限等待：工作流 A 的条目与 teamMembers/runs/projectedSessions/hidden/resolve 全部复用
    const third = projector({
      sessions,
      runs,
      pendingPermissionSessionIds: new Set([202]),
      nowMs: 1_700_000_120_000,
    });
    expect(third.externalWaitingConfirmSessionIds).not.toBe(
      first.externalWaitingConfirmSessionIds,
    );
    expect(third.externalWaitingConfirmSessionIds.has(-20)).toBe(true);
    expect(third.executionMetaBySessionId).not.toBe(
      first.executionMetaBySessionId,
    );
    expect(third.executionMetaBySessionId[101]).toBe(
      first.executionMetaBySessionId[101],
    );
    expect(third.executionMetaBySessionId[-20].activeNodeStatus).toBe(
      "waiting_approval",
    );
    expect(third.executionMetaBySessionId[-20].teamActivelyRunning).toBe(false);
    expect(third.teamMembersBySessionId).toBe(first.teamMembersBySessionId);
    expect(third.teamMembersBySessionId[101]).toBe(
      first.teamMembersBySessionId[101],
    );
    expect(third.runsByDisplaySessionId).toBe(first.runsByDisplaySessionId);
    expect(third.projectedSessions).not.toBe(first.projectedSessions);
    expect(
      third.projectedSessions.find((s) => s.sessionId === -20)?.isTurnRunning,
    ).toBe(false);
    expect(third.projectedSessions.find((s) => s.sessionId === 101)).toBe(
      first.projectedSessions.find((s) => s.sessionId === 101),
    );
    expect(third.projectedSessions.find((s) => s.sessionId === 999)).toBe(
      first.projectedSessions.find((s) => s.sessionId === 999),
    );
    expect(third.hiddenSessionIds).toBe(first.hiddenSessionIds);
    expect(third.resolveDisplaySessionId).toBe(first.resolveDisplaySessionId);
  });

  it("detail 引用更新时刷新对应 teamMembers，resolveDisplaySessionId 映射变化时更新函数引用", () => {
    const projector = createWorkflowRunsProjector();
    const anchorA = makeAgentSession({
      sessionId: 101,
      issueId: 40,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:10:node:n0:attempt:1",
    });
    const runA = makeDetail({ id: 10, issueId: 40, anchorSessionId: 101 }, [
      makeNode({
        id: 1,
        nodeId: "n0",
        sessionId: 101,
        status: "running",
        summary: null,
        gateReason: null,
      }),
    ]);
    const runB = makeDetail({ id: 20, issueId: 41, anchorSessionId: null }, [
      makeNode({ id: 2, nodeId: "m0", sessionId: null, nodeType: "script" }),
    ]);

    const first = projector({
      sessions: [anchorA],
      runs: [runA, runB],
      nowMs: 1_700_000_010_000,
    });
    expect(first.teamMembersBySessionId[101][0].summary).toBeNull();

    const updatedRunA = makeDetail(
      { id: 10, issueId: 40, anchorSessionId: 101 },
      [
        makeNode({
          id: 1,
          nodeId: "n0",
          sessionId: 101,
          status: "succeeded",
          finishedAt: 1_700_000_020_000,
        }),
        makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 102 }),
      ],
    );
    const second = projector({
      sessions: [anchorA],
      runs: [updatedRunA, runB],
      nowMs: 1_700_000_025_000,
    });

    expect(second.teamMembersBySessionId[101]).not.toBe(
      first.teamMembersBySessionId[101],
    );
    expect(second.teamMembersBySessionId[-20]).toBe(
      first.teamMembersBySessionId[-20],
    );
    expect(second.projectedSessions[0]).toBe(first.projectedSessions[0]);
    expect(second.resolveDisplaySessionId).not.toBe(
      first.resolveDisplaySessionId,
    );
    expect(second.resolveDisplaySessionId(102)).toEqual({
      displaySessionId: 101,
      runId: 10,
      memberSessionIdToOpen: 102,
    });
    expect(first.resolveDisplaySessionId(102).runId).toBeNull();

    // 合成会话依赖的 peer 标题更新时仅替换对应合成会话对象
    const updatedRunB = makeDetail(
      {
        id: 20,
        issueId: 41,
        anchorSessionId: null,
        workflowNameSnapshot: "新流程",
      },
      [makeNode({ id: 2, nodeId: "m0", sessionId: null, nodeType: "script" })],
    );
    const third = projector({
      sessions: [anchorA],
      runs: [updatedRunA, updatedRunB],
      nowMs: 1_700_000_030_000,
    });
    expect(third.projectedSessions).not.toBe(second.projectedSessions);
    expect(third.projectedSessions[0].title).toBe("新流程");
    expect(third.projectedSessions[1]).toBe(second.projectedSessions[1]);
    expect(third.resolveDisplaySessionId).toBe(second.resolveDisplaySessionId);

    // same-size Set with different member (reuseSet) & same-size toPrimary map with different sid / displayId
    const swappedRunA = makeDetail(
      { id: 10, issueId: 40, anchorSessionId: 101 },
      [
        makeNode({ id: 1, nodeId: "n0", sessionId: 101, status: "succeeded" }),
        makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 103 }),
      ],
    );
    const fourth = projector({
      sessions: [anchorA],
      runs: [swappedRunA, updatedRunB],
      nowMs: 1_700_000_035_000,
    });
    expect(fourth.hiddenSessionIds).not.toBe(third.hiddenSessionIds);
    expect(fourth.hiddenSessionIds.has(103)).toBe(true);
    expect(fourth.resolveDisplaySessionId).not.toBe(
      third.resolveDisplaySessionId,
    );
    expect(fourth.resolveDisplaySessionId(103).runId).toBe(10);

    // same sid & size in toPrimary, different runId
    const replacedRunA = makeDetail(
      { id: 11, issueId: 40, anchorSessionId: 101 },
      [
        makeNode({ id: 1, nodeId: "n0", sessionId: 101, status: "succeeded" }),
        makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 103 }),
      ],
    );
    const fifth = projector({
      sessions: [anchorA],
      runs: [replacedRunA, updatedRunB],
      nowMs: 1_700_000_040_000,
    });
    expect(fifth.resolveDisplaySessionId).not.toBe(
      fourth.resolveDisplaySessionId,
    );
    expect(fifth.resolveDisplaySessionId(103).runId).toBe(11);

    // 同 sid、同 runId 但 displayId 变更（anchorSessionId 变化）必须更新 resolveDisplaySessionId
    const movedAnchorRunA = makeDetail(
      { id: 11, issueId: 40, anchorSessionId: 103 },
      [
        makeNode({ id: 1, nodeId: "n0", sessionId: 101, status: "succeeded" }),
        makeNode({ id: 2, nodeId: "n1", nodeOrder: 1, sessionId: 103 }),
      ],
    );
    const sixth = projector({
      sessions: [anchorA],
      runs: [movedAnchorRunA, updatedRunB],
      nowMs: 1_700_000_045_000,
    });
    expect(sixth.resolveDisplaySessionId).not.toBe(
      fifth.resolveDisplaySessionId,
    );
    expect(sixth.resolveDisplaySessionId(101).displaySessionId).toBe(103);

    // 仅 peer 的 issueTitle 变化：只变更 projectedSessions，外层投影对象仍不能复用 prev
    const peerRun = makeDetail(
      {
        id: 20,
        issueId: 41,
        anchorSessionId: null,
        workflowNameSnapshot: "新流程",
      },
      [makeNode({ id: 2, nodeId: "m0", sessionId: null, nodeType: "script" })],
    );
    const peerV1 = makeAgentSession({
      sessionId: 800,
      issueId: 41,
      issueTitle: "标题一",
      sessionKind: "standalone",
    });
    const peerV2 = makeAgentSession({
      sessionId: 800,
      issueId: 41,
      issueTitle: "标题二",
      sessionKind: "standalone",
    });
    const peerProj = createWorkflowRunsProjector();
    const p1 = peerProj({ sessions: [peerV1], runs: [peerRun] });
    const p2 = peerProj({ sessions: [peerV2], runs: [peerRun] });
    expect(p2).not.toBe(p1);
    expect(p2.projectedSessions).not.toBe(p1.projectedSessions);
    expect(p2.hiddenSessionIds).toBe(p1.hiddenSessionIds);
    expect(p2.executionMetaBySessionId).toBe(p1.executionMetaBySessionId);
    expect(p2.teamMembersBySessionId).toBe(p1.teamMembersBySessionId);
    expect(p2.externalWaitingConfirmSessionIds).toBe(
      p1.externalWaitingConfirmSessionIds,
    );
    expect(p2.runsByDisplaySessionId).toBe(p1.runsByDisplaySessionId);
    expect(p2.resolveDisplaySessionId).toBe(p1.resolveDisplaySessionId);
  });

  it("仅非主 Run 的未入列会话变更时仅替换 hiddenSessionIds 并返回新投影对象", () => {
    const projector = createWorkflowRunsProjector();
    const anchorA = makeAgentSession({
      sessionId: 101,
      issueId: 40,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:10:node:n0:attempt:1",
    });
    const primaryRun = makeDetail(
      { id: 10, issueId: 40, anchorSessionId: 101, status: "running" },
      [makeNode({ id: 1, nodeId: "n0", sessionId: 101, status: "running" })],
    );
    const secondaryV1 = makeDetail(
      { id: 9, issueId: 40, anchorSessionId: null, status: "cancelled" },
      [makeNode({ id: 2, nodeId: "c0", sessionId: 901, status: "skipped" })],
    );
    const secondaryV2 = makeDetail(
      { id: 9, issueId: 40, anchorSessionId: null, status: "cancelled" },
      [makeNode({ id: 2, nodeId: "c0", sessionId: 902, status: "skipped" })],
    );

    const prev = projector({
      sessions: [anchorA],
      runs: [primaryRun, secondaryV1],
    });
    const next = projector({
      sessions: [anchorA],
      runs: [primaryRun, secondaryV2],
    });

    expect(next).not.toBe(prev);
    expect(next.hiddenSessionIds).not.toBe(prev.hiddenSessionIds);
    expect(next.hiddenSessionIds.has(902)).toBe(true);
    expect(next.hiddenSessionIds.has(901)).toBe(false);
    expect(next.projectedSessions).toBe(prev.projectedSessions);
    expect(next.executionMetaBySessionId).toBe(prev.executionMetaBySessionId);
    expect(next.teamMembersBySessionId).toBe(prev.teamMembersBySessionId);
    expect(next.externalWaitingConfirmSessionIds).toBe(
      prev.externalWaitingConfirmSessionIds,
    );
    expect(next.runsByDisplaySessionId).toBe(prev.runsByDisplaySessionId);
    expect(next.resolveDisplaySessionId).toBe(prev.resolveDisplaySessionId);
  });

  it("活动节点已为 waiting_approval 时权限等待切换仅替换 externalWaitingConfirmSessionIds 并返回新投影对象", () => {
    const projector = createWorkflowRunsProjector();
    const anchorA = makeAgentSession({
      sessionId: 101,
      issueId: 40,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:10:node:n0:attempt:1",
    });
    const runA = makeDetail(
      { id: 10, issueId: 40, anchorSessionId: 101, status: "running" },
      [
        makeNode({
          id: 1,
          nodeId: "n0",
          sessionId: 101,
          status: "waiting_approval",
        }),
      ],
    );

    const initial = projector({
      sessions: [anchorA],
      runs: [runA],
      pendingPermissionSessionIds: new Set(),
    });
    const withPermWait = projector({
      sessions: [anchorA],
      runs: [runA],
      pendingPermissionSessionIds: new Set([101]),
    });

    expect(withPermWait).not.toBe(initial);
    expect(withPermWait.externalWaitingConfirmSessionIds).not.toBe(
      initial.externalWaitingConfirmSessionIds,
    );
    expect(withPermWait.externalWaitingConfirmSessionIds.has(101)).toBe(true);
    expect(withPermWait.projectedSessions).toBe(initial.projectedSessions);
    expect(withPermWait.hiddenSessionIds).toBe(initial.hiddenSessionIds);
    expect(withPermWait.executionMetaBySessionId).toBe(
      initial.executionMetaBySessionId,
    );
    expect(withPermWait.teamMembersBySessionId).toBe(
      initial.teamMembersBySessionId,
    );
    expect(withPermWait.runsByDisplaySessionId).toBe(
      initial.runsByDisplaySessionId,
    );
    expect(withPermWait.resolveDisplaySessionId).toBe(
      initial.resolveDisplaySessionId,
    );

    const cleared = projector({
      sessions: [anchorA],
      runs: [runA],
      pendingPermissionSessionIds: new Set(),
    });

    expect(cleared).not.toBe(withPermWait);
    expect(cleared.externalWaitingConfirmSessionIds).not.toBe(
      withPermWait.externalWaitingConfirmSessionIds,
    );
    expect(cleared.externalWaitingConfirmSessionIds.has(101)).toBe(false);
    expect(cleared.projectedSessions).toBe(withPermWait.projectedSessions);
    expect(cleared.hiddenSessionIds).toBe(withPermWait.hiddenSessionIds);
    expect(cleared.executionMetaBySessionId).toBe(
      withPermWait.executionMetaBySessionId,
    );
    expect(cleared.teamMembersBySessionId).toBe(
      withPermWait.teamMembersBySessionId,
    );
    expect(cleared.runsByDisplaySessionId).toBe(
      withPermWait.runsByDisplaySessionId,
    );
    expect(cleared.resolveDisplaySessionId).toBe(
      withPermWait.resolveDisplaySessionId,
    );
  });
});
