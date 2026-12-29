import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  getExecutionFilterBucket,
  isExecutionSessionActivelyRunning,
} from "../single-window/execution-attention";
import { projectWorkflowRuns } from "./workflow-run-projection";

const mkNode = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  o: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord =>
  ({
    id: nodeOrder + 1,
    nodeId,
    nodeOrder,
    name,
    nodeType: "agent",
    status: "pending",
    attempt: 0,
    sessionId: null,
    ...o,
  }) as unknown as WorkflowRunNodeRecord;

const mkRun = (
  o: Partial<WorkflowRunRecord>,
  nodes: WorkflowRunNodeRecord[],
  extra: Pick<WorkflowRunDetail, "pendingPlanRevisionCount"> = {},
): WorkflowRunDetail => {
  const id = o.id ?? 1;
  return {
    run: {
      id,
      projectId: 1,
      issueId: 42,
      workflowNameSnapshot: "标准研发",
      teamNameSnapshot: "研发小队",
      snapshot: {
        execution: { members: [{ agentProfile: { agentType: "claude" } }] },
      },
      status: "running",
      activeNodeId: null,
      anchorSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1_700_000_000_000,
      finishedAt: null,
      updatedAt: 1_700_000_005_000,
      ...o,
    } as unknown as WorkflowRunRecord,
    nodes: nodes.map((n) => ({ ...n, runId: id })),
    ...extra,
  };
};

describe("workflow-run-projection status tracking", () => {
  it("interactive 首节点与非首节点按底层会话 isTurnRunning 计算 teamActivelyRunning，缺失会话保底为 true", () => {
    const firstTurnRunning = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:1:node:chat:attempt:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 1,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 101,
          },
          [
            mkNode("chat", 0, "需求沟通", {
              nodeType: "interactive",
              status: "running",
              sessionId: 101,
            }),
          ],
        ),
      ],
    });
    expect(
      firstTurnRunning.executionMetaBySessionId[101]?.teamActivelyRunning,
    ).toBe(true);

    const firstTurnIdle = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:1:node:chat:attempt:1",
          status: "running",
          isTurnRunning: false,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 1,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 101,
          },
          [
            mkNode("chat", 0, "需求沟通", {
              nodeType: "interactive",
              status: "running",
              sessionId: 101,
            }),
          ],
        ),
      ],
    });
    expect(
      firstTurnIdle.executionMetaBySessionId[101]?.teamActivelyRunning,
    ).toBe(false);
    expect(
      getExecutionFilterBucket(
        firstTurnIdle.projectedSessions[0],
        {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set(),
        },
        firstTurnIdle.executionMetaBySessionId[101],
      ),
    ).toBe("review");

    const laterRunning = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:2:node:init:attempt:1",
          status: "closed",
          isTurnRunning: false,
        }),
        makeAgentSession({
          sessionId: 102,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:2:node:chat:attempt:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 2,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 101,
          },
          [
            mkNode("init", 0, "初始化", {
              status: "succeeded",
              sessionId: 101,
            }),
            mkNode("chat", 1, "互动确认", {
              nodeType: "interactive",
              status: "running",
              sessionId: 102,
            }),
          ],
        ),
      ],
    });
    expect(
      laterRunning.executionMetaBySessionId[101]?.teamActivelyRunning,
    ).toBe(true);

    const laterIdle = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:2:node:init:attempt:1",
          status: "running",
          isTurnRunning: true,
        }),
        makeAgentSession({
          sessionId: 102,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:2:node:chat:attempt:1",
          status: "running",
          isTurnRunning: false,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 2,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 101,
          },
          [
            mkNode("init", 0, "初始化", {
              status: "succeeded",
              sessionId: 101,
            }),
            mkNode("chat", 1, "互动确认", {
              nodeType: "interactive",
              status: "running",
              sessionId: 102,
            }),
          ],
        ),
      ],
    });
    expect(laterIdle.executionMetaBySessionId[101]?.teamActivelyRunning).toBe(
      false,
    );

    const nullSession = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun(
          {
            id: 3,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: null,
          },
          [
            mkNode("chat", 0, "互动确认", {
              nodeType: "interactive",
              status: "running",
              sessionId: null,
            }),
          ],
        ),
      ],
    });
    expect(nullSession.executionMetaBySessionId[-3]?.teamActivelyRunning).toBe(
      true,
    );
    expect(nullSession.projectedSessions[0]?.isTurnRunning).toBe(true);

    const missingSession = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun(
          {
            id: 4,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: null,
          },
          [
            mkNode("chat", 0, "互动确认", {
              nodeType: "interactive",
              status: "running",
              sessionId: 999,
            }),
          ],
        ),
      ],
    });
    expect(
      missingSession.executionMetaBySessionId[-4]?.teamActivelyRunning,
    ).toBe(true);

    const syntheticIdle = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 202,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:5:node:chat:attempt:1",
          status: "running",
          isTurnRunning: false,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 5,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: null,
          },
          [
            mkNode("chat", 0, "互动确认", {
              nodeType: "interactive",
              status: "running",
              sessionId: 202,
            }),
          ],
        ),
      ],
    });
    expect(
      syntheticIdle.executionMetaBySessionId[-5]?.teamActivelyRunning,
    ).toBe(false);
    expect(syntheticIdle.projectedSessions[0]?.isTurnRunning).toBe(false);
  });

  it("非 interactive 节点按 activeNode.status 判定，teamActivelyRunning 省略时回退既有 activeNodeStatus 逻辑", () => {
    const waitingChildren = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun({ id: 6, status: "running", activeNodeId: "kids" }, [
          mkNode("kids", 0, "子任务屏障", {
            nodeType: "child_issues",
            status: "waiting_children",
          }),
        ]),
      ],
    });
    expect(
      waitingChildren.executionMetaBySessionId[-6]?.teamActivelyRunning,
    ).toBe(true);

    const pendingNode = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun({ id: 7, status: "running", activeNodeId: "todo" }, [
          mkNode("todo", 0, "待启动", { status: "pending" }),
        ]),
      ],
    });
    expect(pendingNode.executionMetaBySessionId[-7]?.teamActivelyRunning).toBe(
      false,
    );
    expect(pendingNode.projectedSessions[0]?.isTurnRunning).toBe(false);

    const succeededInteractive = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          issueId: 42,
          issueStatus: "running",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 8,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 101,
          },
          [
            mkNode("chat", 0, "互动", {
              nodeType: "interactive",
              status: "succeeded",
              sessionId: 101,
            }),
          ],
        ),
      ],
    });
    expect(
      succeededInteractive.executionMetaBySessionId[101]?.teamActivelyRunning,
    ).toBe(false);

    const idleSession = makeAgentSession({
      status: "running",
      isTurnRunning: false,
    });
    const busySession = makeAgentSession({
      status: "running",
      isTurnRunning: true,
    });
    expect(
      isExecutionSessionActivelyRunning(busySession, {
        activeNodeStatus: "running",
        teamActivelyRunning: false,
      }),
    ).toBe(false);
    expect(
      isExecutionSessionActivelyRunning(idleSession, {
        activeNodeStatus: "waiting_approval",
        teamActivelyRunning: true,
      }),
    ).toBe(true);
    expect(
      isExecutionSessionActivelyRunning(idleSession, {
        activeNodeStatus: "running",
      }),
    ).toBe(true);
    expect(
      isExecutionSessionActivelyRunning(busySession, {
        activeNodeStatus: "waiting_approval",
        teamActivelyRunning: null,
      }),
    ).toBe(false);
  });

  it("pendingPlanRevisionCount 与 permWait 在非终态且非取消时上浮硬待确认，cancelled 或终态 Issue 不上浮", () => {
    const planRunning = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 301,
          issueId: 42,
          issueStatus: "running",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 10,
            status: "running",
            activeNodeId: "n0",
            anchorSessionId: 301,
          },
          [mkNode("n0", 0, "实现", { status: "running", sessionId: 301 })],
          { pendingPlanRevisionCount: 1 },
        ),
      ],
    });
    expect(planRunning.externalWaitingConfirmSessionIds.has(301)).toBe(true);
    expect(planRunning.executionMetaBySessionId[301]?.activeNodeStatus).toBe(
      "waiting_approval",
    );
    expect(planRunning.executionMetaBySessionId[301]?.teamActivelyRunning).toBe(
      false,
    );

    const planCompletedReview = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 302,
          issueId: 42,
          issueStatus: "review",
          status: "closed",
        }),
      ],
      runs: [
        mkRun(
          {
            id: 11,
            status: "completed",
            activeNodeId: "n0",
            anchorSessionId: 302,
          },
          [mkNode("n0", 0, "实现", { status: "succeeded", sessionId: 302 })],
          { pendingPlanRevisionCount: 2 },
        ),
      ],
    });
    expect(planCompletedReview.externalWaitingConfirmSessionIds.has(302)).toBe(
      true,
    );

    const planZeroAndOmitted = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 303,
          issueId: 43,
          issueStatus: "review",
          status: "closed",
        }),
        makeAgentSession({
          sessionId: 304,
          issueId: 44,
          issueStatus: "review",
          status: "closed",
        }),
      ],
      runs: [
        mkRun(
          { id: 12, issueId: 43, status: "completed", anchorSessionId: 303 },
          [mkNode("n0", 0, "实现", { status: "succeeded", sessionId: 303 })],
          { pendingPlanRevisionCount: 0 },
        ),
        mkRun(
          { id: 13, issueId: 44, status: "completed", anchorSessionId: 304 },
          [mkNode("n0", 0, "实现", { status: "succeeded", sessionId: 304 })],
        ),
      ],
    });
    expect(planZeroAndOmitted.externalWaitingConfirmSessionIds.has(303)).toBe(
      false,
    );
    expect(planZeroAndOmitted.externalWaitingConfirmSessionIds.has(304)).toBe(
      false,
    );

    const planCancelled = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 305,
          issueId: 45,
          issueStatus: "review",
          status: "closed",
        }),
      ],
      runs: [
        mkRun(
          { id: 14, issueId: 45, status: "cancelled", anchorSessionId: 305 },
          [mkNode("n0", 0, "实现", { status: "stale", sessionId: 305 })],
          { pendingPlanRevisionCount: 1 },
        ),
      ],
    });
    expect(planCancelled.externalWaitingConfirmSessionIds.has(305)).toBe(false);
    expect(
      planCancelled.executionMetaBySessionId[305]?.teamActivelyRunning,
    ).toBe(false);

    const planSyntheticTerminalFallback = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 306,
          issueId: 46,
          issueStatus: "completed",
          status: "closed",
        }),
      ],
      runs: [
        mkRun(
          { id: 15, issueId: 46, status: "completed", anchorSessionId: null },
          [mkNode("n0", 0, "实现", { status: "succeeded", sessionId: 306 })],
          { pendingPlanRevisionCount: 1 },
        ),
      ],
      pendingPermissionSessionIds: new Set([306]),
    });
    expect(
      planSyntheticTerminalFallback.externalWaitingConfirmSessionIds.has(-15),
    ).toBe(false);

    const permUnrelatedSession = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 307,
          issueId: 47,
          issueStatus: "review",
          status: "closed",
        }),
      ],
      runs: [
        mkRun(
          { id: 16, issueId: 47, status: "completed", anchorSessionId: 307 },
          [mkNode("n0", 0, "实现", { status: "succeeded", sessionId: 307 })],
        ),
      ],
      pendingPermissionSessionIds: new Set([9999]),
    });
    expect(permUnrelatedSession.externalWaitingConfirmSessionIds.has(307)).toBe(
      false,
    );
  });

  it("运行期与验收期 completed 下归属运行中 subagent Directive 点亮 teamActivelyRunning，终态或 cancelled 或 waiting 不亮", () => {
    const runningDirectiveInActiveRun = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 401,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:20:node:chat:attempt:1",
          status: "running",
          isTurnRunning: false,
        }),
        makeAgentSession({
          sessionId: 402,
          issueId: 42,
          issueStatus: "running",
          sessionKind: "subagent",
          workflowRunNodeId: "run:20:directive:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          {
            id: 20,
            status: "running",
            activeNodeId: "chat",
            anchorSessionId: 401,
          },
          [
            mkNode("chat", 0, "互动", {
              nodeType: "interactive",
              status: "running",
              sessionId: 401,
            }),
          ],
        ),
      ],
    });
    expect(
      runningDirectiveInActiveRun.executionMetaBySessionId[401]
        ?.teamActivelyRunning,
    ).toBe(true);

    const runningDirectiveInCompletedRun = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 403,
          issueId: 43,
          issueStatus: "review",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:21:node:impl:attempt:1",
          status: "closed",
          isTurnRunning: false,
        }),
        makeAgentSession({
          sessionId: 404,
          issueId: 43,
          issueStatus: "review",
          sessionKind: "subagent",
          workflowRunNodeId: "run:21:directive:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          { id: 21, issueId: 43, status: "completed", anchorSessionId: null },
          [mkNode("impl", 0, "实现", { status: "succeeded", sessionId: 403 })],
        ),
      ],
    });
    expect(
      runningDirectiveInCompletedRun.executionMetaBySessionId[-21]
        ?.teamActivelyRunning,
    ).toBe(true);
    expect(
      runningDirectiveInCompletedRun.projectedSessions[0]?.isTurnRunning,
    ).toBe(true);

    const nonSubagentAndIdleSubagent = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 405,
          issueId: 44,
          issueStatus: "review",
          sessionKind: "workflow_node",
          workflowRunNodeId: "run:22:node:impl:attempt:1",
          status: "running",
          isTurnRunning: true,
        }),
        makeAgentSession({
          sessionId: 406,
          issueId: 44,
          issueStatus: "review",
          sessionKind: "subagent",
          workflowRunNodeId: "run:22:directive:1",
          status: "running",
          isTurnRunning: false,
        }),
      ],
      runs: [
        mkRun(
          { id: 22, issueId: 44, status: "completed", anchorSessionId: 405 },
          [mkNode("impl", 0, "实现", { status: "succeeded", sessionId: 405 })],
        ),
      ],
    });
    expect(
      nonSubagentAndIdleSubagent.executionMetaBySessionId[405]
        ?.teamActivelyRunning,
    ).toBe(false);

    const waitingWithDirective = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 407,
          issueId: 45,
          issueStatus: "review",
          sessionKind: "subagent",
          workflowRunNodeId: "run:23:directive:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          { id: 23, issueId: 45, status: "completed", anchorSessionId: null },
          [mkNode("impl", 0, "实现", { status: "succeeded" })],
          { pendingPlanRevisionCount: 1 },
        ),
      ],
    });
    expect(
      waitingWithDirective.executionMetaBySessionId[-23]?.teamActivelyRunning,
    ).toBe(false);

    const terminalOrCancelledWithDirective = projectWorkflowRuns({
      sessions: [
        makeAgentSession({
          sessionId: 408,
          issueId: 46,
          issueStatus: "completed",
          sessionKind: "subagent",
          workflowRunNodeId: "run:24:directive:1",
          status: "running",
          isTurnRunning: true,
        }),
        makeAgentSession({
          sessionId: 409,
          issueId: 47,
          issueStatus: "running",
          sessionKind: "subagent",
          workflowRunNodeId: "run:25:directive:1",
          status: "running",
          isTurnRunning: true,
        }),
      ],
      runs: [
        mkRun(
          { id: 24, issueId: 46, status: "completed", anchorSessionId: null },
          [mkNode("impl", 0, "实现", { status: "succeeded" })],
        ),
        mkRun(
          { id: 25, issueId: 47, status: "cancelled", anchorSessionId: null },
          [mkNode("impl", 0, "实现", { status: "stale" })],
        ),
      ],
    });
    expect(
      terminalOrCancelledWithDirective.executionMetaBySessionId[-24]
        ?.teamActivelyRunning,
    ).toBe(false);
    expect(
      terminalOrCancelledWithDirective.executionMetaBySessionId[-25]
        ?.teamActivelyRunning,
    ).toBe(false);
  });
});
