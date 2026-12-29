import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
  WorkflowRunRecord,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  isSyntheticWorkflowSessionId,
  projectWorkflowRuns,
} from "./workflow-run-projection";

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
  withProfile = true,
): WorkflowRunDetail => {
  const id = o.id ?? 1;
  const members = [
    { agentProfile: withProfile ? { agentType: "claude" } : null },
  ];
  return {
    run: {
      id,
      projectId: 1,
      issueId: 100,
      workflowNameSnapshot: "标准研发",
      teamNameSnapshot: "研发小队",
      snapshot: { execution: { members } },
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
  };
};

const s = makeAgentSession;
const wf = (
  sessionId: number,
  issueId: number,
  workflowRunNodeId: string | null = null,
) => s({ sessionId, issueId, sessionKind: "workflow_node", workflowRunNodeId });
const issueRun = (
  id: number,
  status: WorkflowRunStatus,
  anchorSessionId: number | null,
  updatedAt: number,
  nodes: WorkflowRunNodeRecord[] = [],
) => mkRun({ id, issueId: 42, status, anchorSessionId, updatedAt }, nodes);

describe("workflow-run-projection", () => {
  it("同 Run 多节点归并为单卡，隐藏从属会话并保留独立与非归属会话", () => {
    const run7 = mkRun(
      { id: 7, issueId: 42, activeNodeId: "impl", anchorSessionId: 101 },
      [
        mkNode("impl", 1, "开发实现", {
          status: "running",
          sessionId: 102,
          agentTypeSnapshot: "codex",
          startedAt: 1_700_000_070_000,
          gateReason: "继续推进",
        }),
        mkNode("design", 0, "方案设计", {
          nodeType: "interactive",
          status: "succeeded",
          sessionId: 101,
          agentTypeSnapshot: "claude",
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_065_000,
          summary: "完成设计",
        }),
      ],
    );
    const res = projectWorkflowRuns({
      sessions: [
        wf(101, 42, "run:7:node:design:attempt:1"),
        wf(102, 42, "run:7:node:impl:attempt:1"),
        wf(100, 42, "run:7:node:design:attempt:0"),
        s({ sessionId: 201, issueId: null, sessionKind: "standalone" }),
        wf(202, 99, "run:999:node:other:attempt:1"),
        wf(203, 99, "invalid-key"),
      ],
      runs: [run7],
      nowMs: 1_700_000_100_000,
    });

    expect(res.projectedSessions.map((x) => x.sessionId)).toEqual([
      101, 201, 202, 203,
    ]);
    expect(res.executionMetaBySessionId[101]).toMatchObject({
      kind: "team",
      stageLabel: "开发实现",
      activeMemberAgentType: "codex",
      activeNodeStatus: "running",
    });
    expect(res.teamMembersBySessionId[101]).toMatchObject([
      {
        nodeId: "design",
        memberName: undefined,
        durationLabel: "1m 05s",
        summary: "完成设计",
      },
      {
        nodeId: "impl",
        memberName: undefined,
        durationLabel: "30s",
        summary: "继续推进",
      },
    ]);
    expect(res.runsByDisplaySessionId[101]).toBe(run7);
    expect(res.resolveDisplaySessionId(102)).toMatchObject({
      displaySessionId: 101,
      runId: 7,
      memberSessionIdToOpen: 102,
    });
    expect(res.resolveDisplaySessionId(101).memberSessionIdToOpen).toBeNull();
    expect(res.resolveDisplaySessionId(201).runId).toBeNull();
  });

  it("同 issueId 多轮 Run 优先活跃 Run 且比较 updatedAt/id，保留独立单执行", () => {
    const res = projectWorkflowRuns({
      sessions: [
        wf(11, 42),
        wf(21, 42),
        wf(22, 42),
        s({ sessionId: 31, issueId: 42, sessionKind: "single_execution" }),
      ],
      runs: [
        issueRun(1, "cancelled", null, 10, [
          mkNode("a", 0, "取消", { status: "skipped" }),
        ]),
        issueRun(2, "completed", 11, 500, [
          mkNode("n0", 0, "旧", { status: "succeeded", sessionId: 11 }),
        ]),
        issueRun(4, "running", null, 200, [
          mkNode("y", 0, "Y", { status: "running" }),
        ]),
        issueRun(3, "running", null, 100, [
          mkNode("x", 0, "X", { status: "running" }),
        ]),
        mkRun(
          {
            id: 5,
            issueId: 42,
            activeNodeId: "missing",
            anchorSessionId: 21,
            updatedAt: 200,
          },
          [
            mkNode("n0", 0, "阶段一", { status: "succeeded", sessionId: 21 }),
            mkNode("n1", 1, "阶段二", { status: "running", sessionId: 22 }),
          ],
        ),
      ],
    });
    expect(res.projectedSessions.map((x) => x.sessionId)).toEqual([21, 31]);
    expect(res.executionMetaBySessionId[21]?.stageLabel).toBe("阶段二");
    expect(res.resolveDisplaySessionId(11).runId).toBeNull();
    // 无活跃 Run 时 completed(rank 1) 优先于 updatedAt 更大的 cancelled(rank 0)
    const termRes = projectWorkflowRuns({
      sessions: [wf(11, 42), wf(12, 42)],
      runs: [
        issueRun(10, "cancelled", 12, 999),
        issueRun(1, "completed", 11, 100),
      ],
    });
    expect(termRes.projectedSessions.map((x) => x.sessionId)).toEqual([11]);
    for (const st of ["waiting_approval", "failed"] as const) {
      const r = projectWorkflowRuns({
        sessions: [wf(11, 42), wf(21, 42)],
        runs: [issueRun(1, "completed", 11, 999), issueRun(2, st, 21, 1)],
      });
      expect(r.projectedSessions.map((x) => x.sessionId)).toEqual([21]);
    }
  });

  it("非 AI 首节点合成 -run.id 代表卡并覆盖 peer 继承、无 profile 回退与状态派生", () => {
    expect([-15, 0, 15, null].map(isSyntheticWorkflowSessionId)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const peer = makeAgentSession({
      sessionId: 90,
      projectId: 9,
      projectName: "PeerProj",
      issueId: 77,
      issueNumber: 77,
      issueTitle: "Peer标题",
      workspaceBranch: "feat/peer",
    });
    const res = projectWorkflowRuns({
      sessions: [peer],
      runs: [
        mkRun(
          {
            id: 15,
            projectId: 9,
            issueId: 77,
            activeNodeId: "lint",
            workspacePath: null,
          },
          [
            mkNode("lint", 0, "脚本", {
              nodeType: "script",
              status: "running",
              startedAt: 1_700_000_010_000,
            }),
          ],
          false,
        ),
        mkRun({ id: 16, projectId: 8, issueId: 78, status: "completed" }, [
          mkNode("s0", 0, "完成", {
            nodeType: "approval",
            status: "succeeded",
          }),
        ]),
        mkRun(
          { id: 17, projectId: 8, issueId: 79, status: "cancelled" },
          [],
          false,
        ),
        mkRun({ id: 18, projectId: 8, issueId: 80, status: "completed" }, [
          mkNode("sk", 0, "跳过", { status: "skipped" }),
          mkNode("pd", 1, "待办", { status: "pending" }),
        ]),
      ],
    });
    const byId = (id: number) =>
      res.projectedSessions.find((s) => s.sessionId === id);
    expect(byId(-15)).toMatchObject({
      projectName: "PeerProj",
      issueNumber: 77,
      issueTitle: "Peer标题",
      agentType: "claude",
      status: "running",
      isTurnRunning: true,
      workingDir: "",
      workspaceBranch: "feat/peer",
    });
    expect(res.teamMembersBySessionId[-15][0]).toMatchObject({
      startedAtLabel: expect.stringMatching(/^\d{2}:\d{2}:\d{2}$/),
      durationLabel: expect.any(String),
    });
    expect(byId(-16)).toMatchObject({
      issueStatus: "review",
      status: "closed",
      isTurnRunning: false,
    });
    expect(byId(-17)).toMatchObject({
      issueStatus: "cancelled",
      status: "closed",
      isTurnRunning: false,
    });
    expect(res.executionMetaBySessionId[-17]).toMatchObject({
      stageLabel: null,
      activeNodeStatus: "cancelled",
    });
    expect(res.executionMetaBySessionId[-18]?.stageLabel).toBe("待办");
    const activeStatusRes = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun({ id: 21, projectId: 8, issueId: 81, status: "running" }, []),
        mkRun(
          { id: 22, projectId: 8, issueId: 82, status: "waiting_approval" },
          [],
        ),
        mkRun({ id: 23, projectId: 8, issueId: 83, status: "failed" }, []),
      ],
    });
    expect(
      activeStatusRes.projectedSessions.map((item) => [
        item.sessionId,
        item.issueStatus,
      ]),
    ).toEqual([
      [-21, "running"],
      [-22, "running"],
      [-23, "running"],
    ]);
  });

  it("waiting_approval / failed / 节点权限等待纳入 externalWaitingConfirmSessionIds；其余不纳入", () => {
    const check = (
      id: number,
      rSt: WorkflowRunStatus,
      nSt: WorkflowRunNodeStatus,
      anchor: number | null,
      child: number | null,
      perm: number[],
      confirm: boolean,
      activeSt: string,
    ) => {
      const displayId = anchor ?? -id;
      const sessions = [
        ...(anchor != null ? [wf(anchor, id)] : []),
        ...(child != null ? [wf(child, id)] : []),
      ];
      const nodes = [
        mkNode("n0", 0, "N0", {
          status: nSt,
          sessionId: anchor,
          memberNameSnapshot: "架构师",
        }),
        ...(child != null
          ? [mkNode("n1", 1, "N1", { status: nSt, sessionId: child })]
          : []),
      ];
      const res = projectWorkflowRuns({
        sessions,
        runs: [
          mkRun(
            {
              id,
              issueId: id,
              status: rSt,
              activeNodeId: child != null ? "n1" : "n0",
              anchorSessionId: anchor,
            },
            nodes,
          ),
        ],
        pendingPermissionSessionIds: new Set(perm),
      });
      expect(res.externalWaitingConfirmSessionIds.has(displayId)).toBe(confirm);
      expect(res.executionMetaBySessionId[displayId]?.activeNodeStatus).toBe(
        activeSt,
      );
      expect(res.teamMembersBySessionId[displayId][0].memberName).toBe(
        "架构师",
      );
      if (rSt === "failed") {
        expect(res.teamMembersBySessionId[displayId][0].status).toBe("failed");
      }
    };
    check(
      1,
      "waiting_approval",
      "waiting_approval",
      null,
      null,
      [],
      true,
      "waiting_approval",
    );
    check(2, "failed", "failed", 201, 202, [], true, "waiting_approval");
    check(3, "running", "running", 301, 302, [302], true, "waiting_approval");
    check(4, "running", "running", 401, 402, [], false, "running");
    check(
      5,
      "completed",
      "succeeded",
      501,
      null,
      [501],
      true,
      "waiting_approval",
    );
    const terminalOrCancelledPerm = (
      id: number,
      rSt: WorkflowRunStatus,
      issueStatus: "completed" | "running",
    ) => {
      const res = projectWorkflowRuns({
        sessions: [s({ sessionId: id * 100 + 1, issueId: id, issueStatus })],
        runs: [
          mkRun(
            { id, issueId: id, status: rSt, anchorSessionId: id * 100 + 1 },
            [
              mkNode("n0", 0, "N0", {
                status: rSt === "cancelled" ? "stale" : "succeeded",
                sessionId: id * 100 + 1,
              }),
            ],
          ),
        ],
        pendingPermissionSessionIds: new Set([id * 100 + 1]),
      });
      expect(res.externalWaitingConfirmSessionIds.has(id * 100 + 1)).toBe(
        false,
      );
    };
    terminalOrCancelledPerm(7, "completed", "completed");
    terminalOrCancelledPerm(8, "cancelled", "running");
    const waitingChildrenRes = projectWorkflowRuns({
      sessions: [],
      runs: [
        mkRun({ id: 6, issueId: 6, status: "running", activeNodeId: "n0" }, [
          mkNode("n0", 0, "子屏障", {
            nodeType: "child_issues",
            status: "waiting_children",
          }),
        ]),
      ],
    });
    expect(waitingChildrenRes.teamMembersBySessionId[-6][0].status).toBe(
      "running",
    );
    check(6, "cancelled", "stale", null, null, [], false, "stale");
  });

  it("hiddenSessionIds 仅包含非 anchor 从属成员与非主 Run 会话，不含可见 anchor、合成卡与独立会话", () => {
    const res = projectWorkflowRuns({
      sessions: [
        wf(101, 42, "run:7:node:design:attempt:1"),
        wf(102, 42, "run:7:node:impl:attempt:1"),
        wf(100, 42, "run:7:node:design:attempt:0"),
        wf(103, 42, "run:6:node:old:attempt:1"),
        wf(104, 42, "run:6:node:old2:attempt:1"),
        wf(105, 42, "run:6:node:old:attempt:0"),
        wf(106, 88, "run:8:node:step:attempt:1"),
        s({ sessionId: 201, issueId: null, sessionKind: "standalone" }),
        wf(202, 99, "run:999:node:other:attempt:1"),
      ],
      runs: [
        mkRun({ id: 7, issueId: 42, status: "running", anchorSessionId: 101 }, [
          mkNode("design", 0, "设计", { sessionId: 101, status: "succeeded" }),
          mkNode("impl", 1, "实现", { sessionId: 102, status: "running" }),
        ]),
        mkRun(
          {
            id: 6,
            issueId: 42,
            status: "cancelled",
            anchorSessionId: 103,
            updatedAt: 100,
          },
          [
            mkNode("old", 0, "旧设计", { sessionId: 103, status: "skipped" }),
            mkNode("old2", 1, "旧实现", { sessionId: 104, status: "skipped" }),
          ],
        ),
        mkRun(
          { id: 8, issueId: 88, status: "running", anchorSessionId: null },
          [mkNode("step", 0, "步骤", { sessionId: 106, status: "running" })],
        ),
      ],
    });

    expect(res.hiddenSessionIds).toBeInstanceOf(Set);
    expect([...res.hiddenSessionIds].sort((a, b) => a - b)).toEqual([
      100, 102, 103, 104, 105, 106,
    ]);
    expect(res.hiddenSessionIds.has(101)).toBe(false);
    expect(res.hiddenSessionIds.has(-8)).toBe(false);
    expect(res.hiddenSessionIds.has(201)).toBe(false);
    expect(res.hiddenSessionIds.has(202)).toBe(false);
  });

  it("归并隐藏带 run 前缀的 Directive subagent 会话，保留无 workflowRunNodeId 的 subagent 会话", () => {
    const res = projectWorkflowRuns({
      sessions: [
        wf(101, 42, "run:1:node:design:attempt:1"),
        s({
          sessionId: 301,
          issueId: 42,
          sessionKind: "subagent",
          workflowRunNodeId: "run:1:directive:10:round:1",
        }),
        s({
          sessionId: 302,
          issueId: 42,
          sessionKind: "subagent",
          workflowRunNodeId: null,
        }),
      ],
      runs: [
        mkRun({ id: 1, issueId: 42, status: "running", anchorSessionId: 101 }, [
          mkNode("design", 0, "设计", { sessionId: 101, status: "running" }),
        ]),
      ],
    });

    expect(res.hiddenSessionIds.has(301)).toBe(true);
    expect(res.hiddenSessionIds.has(302)).toBe(false);
    expect(res.projectedSessions.map((item) => item.sessionId)).toEqual([
      101, 302,
    ]);
    expect(res.resolveDisplaySessionId(301)).toEqual({
      displaySessionId: 101,
      runId: 1,
      memberSessionIdToOpen: 301,
    });
  });

  it("teamMembersBySessionId 仅剔除 skipped 且 disabled_in_template 的节点并保持 nodeOrder 升序", () => {
    const res = projectWorkflowRuns({
      sessions: [wf(401, 55, "run:30:node:design:attempt:1")],
      runs: [
        mkRun(
          { id: 30, issueId: 55, status: "running", anchorSessionId: 401 },
          [
            mkNode("pending-flag", 5, "待办带标", {
              status: "pending",
              skipReason: "disabled_in_template",
            }),
            mkNode("hidden", 2, "集成测试", {
              nodeType: "script",
              status: "skipped",
              skipReason: "disabled_in_template",
            }),
            mkNode("null-skip", 4, "无因跳过", {
              nodeType: "script",
              status: "skipped",
              skipReason: null,
            }),
            mkNode("rev-skip", 3, "修订跳过", {
              nodeType: "script",
              status: "skipped",
              skipReason: "skipped_by_plan_revision",
            }),
            mkNode("launch-skip", 1, "启动跳过", {
              nodeType: "script",
              status: "skipped",
              skipReason: "skipped_at_launch",
            }),
            mkNode("design", 0, "方案设计", {
              status: "running",
              sessionId: 401,
            }),
          ],
        ),
      ],
    });
    expect(res.teamMembersBySessionId[401].map((item) => item.nodeId)).toEqual([
      "design",
      "launch-skip",
      "rev-skip",
      "null-skip",
      "pending-flag",
    ]);
  });
});
