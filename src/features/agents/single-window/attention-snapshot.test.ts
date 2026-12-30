import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useAttentionHubSync } from "../../../app/single-window/use-attention-hub-sync";
import { useExecutionAttention } from "../../../app/single-window/use-execution-attention";
import { syncAttentionSnapshot } from "../../../shared/commands/attention-commands";
import type { WorkflowRunDetail } from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  buildAttentionSnapshotInput,
  mergePendingPermissionSessionIds,
  pruneResolvedSuppressedSessionIds,
  serializeAttentionSnapshotSignature,
  updatePermissionSessionSets,
} from "./attention-snapshot";
import { countExecutionSessions } from "./execution-attention";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../../shared/commands/attention-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../shared/commands/attention-commands")
  >()),
  syncAttentionSnapshot: vi.fn(async (input) => ({ ...input, revision: 1 })),
}));

function makeWorkflowRunDetail(
  id: number,
  overrides: Partial<WorkflowRunDetail["run"]> = {},
  nodeOverrides: Partial<WorkflowRunDetail["nodes"][number]>[] = [],
  detailOverrides: Partial<Omit<WorkflowRunDetail, "run" | "nodes">> = {},
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 400 + id,
      workflowNameSnapshot: `交付流 ${id}`,
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { workflow: {}, team: {}, members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      status: "running",
      revision: 1,
      activeNodeId: "n0",
      anchorSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1000,
      updatedAt: 2000,
      finishedAt: null,
      ...overrides,
    },
    nodes:
      nodeOverrides.length > 0
        ? nodeOverrides.map((n, index) => ({
            id: index + 1,
            runId: id,
            nodeId: `n${index}`,
            nodeOrder: index,
            name: `节点 ${index}`,
            nodeType: "agent",
            status: "running",
            attempt: 1,
            reworkCount: 0,
            maxReworks: 1,
            memberNameSnapshot: null,
            agentTypeSnapshot: "claude",
            sessionId: null,
            waitingReason: null,
            startedAt: 1000,
            finishedAt: null,
            updatedAt: 2000,
            ...n,
          }))
        : [],
    ...detailOverrides,
  } as unknown as WorkflowRunDetail;
}

describe("mergePendingPermissionSessionIds & pruneResolvedSuppressedSessionIds", () => {
  it("合并事件态集合与 running 且 pendingPermissionCount > 0 的会话，并忽略非 running 或计数为 0/空", () => {
    const eventPending = new Set<number>([10]);
    const sessions = [
      makeAgentSession({
        sessionId: 11,
        status: "running",
        pendingPermissionCount: 2,
      }),
      makeAgentSession({
        sessionId: 12,
        status: "closed",
        pendingPermissionCount: 3,
      }),
      makeAgentSession({
        sessionId: 13,
        status: "running",
        pendingPermissionCount: 0,
      }),
      makeAgentSession({
        sessionId: 14,
        status: "running",
        pendingPermissionCount: null,
      }),
      makeAgentSession({
        sessionId: 15,
        status: "crashed",
        pendingPermissionCount: 1,
      }),
    ];

    const merged = mergePendingPermissionSessionIds(eventPending, sessions);
    expect([...merged].sort((a, b) => a - b)).toEqual([10, 11]);
  });

  it("无新增会话时复用原 Set 引用", () => {
    const eventPending = new Set<number>([10]);
    const sessions = [
      makeAgentSession({
        sessionId: 10,
        status: "running",
        pendingPermissionCount: 1,
      }),
      makeAgentSession({
        sessionId: 11,
        status: "running",
        pendingPermissionCount: 0,
      }),
    ];

    const merged = mergePendingPermissionSessionIds(eventPending, sessions);
    expect(merged).toBe(eventPending);
  });

  it("suppressedSessionIds 阻止刚 resolve 的旧列表 pendingPermissionCount > 0 回魂，归零/非 running/缺失时移除抑制", () => {
    const eventPending = new Set<number>();
    const staleSessions = [
      makeAgentSession({
        sessionId: 21,
        status: "running",
        pendingPermissionCount: 1,
      }),
      makeAgentSession({
        sessionId: 22,
        status: "running",
        pendingPermissionCount: 2,
      }),
    ];
    const suppressed = new Set<number>([21, 23, 24]);

    const merged = mergePendingPermissionSessionIds(
      eventPending,
      staleSessions,
      suppressed,
    );
    expect([...merged]).toEqual([22]);

    // 列表更新：21 归零，23 缺失，24 变为 closed，25 仍 running 且 count > 0，26 为 null
    const nextSuppressed = new Set<number>([21, 23, 24, 25, 26]);
    const refreshedSessions = [
      makeAgentSession({
        sessionId: 21,
        status: "running",
        pendingPermissionCount: 0,
      }),
      makeAgentSession({
        sessionId: 24,
        status: "closed",
        pendingPermissionCount: 1,
      }),
      makeAgentSession({
        sessionId: 25,
        status: "running",
        pendingPermissionCount: 1,
      }),
      makeAgentSession({
        sessionId: 26,
        status: "running",
        pendingPermissionCount: null,
      }),
    ];

    const changed = pruneResolvedSuppressedSessionIds(
      nextSuppressed,
      refreshedSessions,
    );
    expect(changed).toBe(true);
    expect([...nextSuppressed]).toEqual([25]);

    const unchanged = pruneResolvedSuppressedSessionIds(
      nextSuppressed,
      refreshedSessions,
    );
    expect(unchanged).toBe(false);
    expect(
      pruneResolvedSuppressedSessionIds(new Set(), refreshedSessions),
    ).toBe(false);
  });

  it("updatePermissionSessionSets 原子更新 pending 与 suppressed 且无变化时复用原引用", () => {
    const initial = {
      pending: new Set<number>(),
      suppressed: new Set<number>([10]),
    };
    const added = updatePermissionSessionSets(initial, true, 10);
    expect([...added.pending]).toEqual([10]);
    expect([...added.suppressed]).toEqual([]);
    expect(updatePermissionSessionSets(added, true, 10)).toBe(added);

    const resolved = updatePermissionSessionSets(added, false, 10);
    expect([...resolved.pending]).toEqual([]);
    expect([...resolved.suppressed]).toEqual([10]);
    expect(updatePermissionSessionSets(resolved, false, 10)).toBe(resolved);

    // pending 已含 10 但 suppressed 仍含 10 时 add=true 必须清理 suppressed
    const inconsistent = {
      pending: new Set<number>([10]),
      suppressed: new Set<number>([10]),
    };
    const repaired = updatePermissionSessionSets(inconsistent, true, 10);
    expect([...repaired.pending]).toEqual([10]);
    expect([...repaired.suppressed]).toEqual([]);

    // pending 不含 10 且 suppressed 不含 10 时 add=false 必须写入 suppressed，add=true 必须写入 pending
    const empty = { pending: new Set<number>(), suppressed: new Set<number>() };
    const newlyPending = updatePermissionSessionSets(empty, true, 10);
    expect([...newlyPending.pending]).toEqual([10]);
    expect([...newlyPending.suppressed]).toEqual([]);
    const newlySuppressed = updatePermissionSessionSets(empty, false, 10);
    expect(newlySuppressed).not.toBe(empty);
    expect([...newlySuppressed.pending]).toEqual([]);
    expect([...newlySuppressed.suppressed]).toEqual([10]);
  });
});

describe("buildAttentionSnapshotInput & serializeAttentionSnapshotSignature", () => {
  it("准确映射全部 7 种 AttentionItemKind 与 urgency，并按 urgent 优先 → updatedAt 降序 → sessionId 升序排列", () => {
    const sessions = [
      // 1) permission_requested (urgent, updatedAt=100, id=11)
      makeAgentSession({
        sessionId: 11,
        projectId: 1,
        projectName: "alpha",
        title: "Permission",
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        lastActiveAt: 100,
      }),
      // 2) workflow_waiting_approval (urgent, updatedAt=300, id=12)
      makeAgentSession({
        sessionId: 12,
        projectId: 1,
        projectName: "alpha",
        title: "WF Approval",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 300,
      }),
      // 3) workflow_failed (urgent, updatedAt=300, id=10)
      makeAgentSession({
        sessionId: 10,
        projectId: 1,
        projectName: "alpha",
        title: "WF Failed",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 300,
      }),
      // 4) attention_requested (normal, updatedAt=500, id=20)
      makeAgentSession({
        sessionId: 20,
        projectId: 1,
        projectName: "alpha",
        title: "Attention Req",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "requested",
        lastActiveAt: 500,
      }),
      // 5) turn_completed (normal, updatedAt=400, id=21)
      makeAgentSession({
        sessionId: 21,
        projectId: 1,
        projectName: "alpha",
        title: "Turn Done",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "none",
        lastActiveAt: 400,
      }),
      // 6) review_idle (normal, updatedAt=400, id=19)
      makeAgentSession({
        sessionId: 19,
        projectId: 1,
        projectName: "alpha",
        title: "Review Idle",
        issueStatus: "review",
        status: "closed",
        isTurnRunning: false,
        attention: "none",
        lastActiveAt: 400,
      }),
      // 7) workflow_completed (normal, updatedAt=200, id=-30 合成卡)
      makeAgentSession({
        sessionId: -30,
        projectId: 1,
        projectName: "alpha",
        title: "WF Done",
        issueStatus: "review",
        status: "closed",
        isTurnRunning: false,
        attention: "none",
        sessionKind: "workflow_node",
        workflowRunNodeId: "run:30:n0:1",
        lastActiveAt: 200,
      }),
      // 正常活跃运行中会话（不应入列）
      makeAgentSession({
        sessionId: 99,
        projectId: 1,
        projectName: "alpha",
        title: "Active Running",
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        attention: "none",
        lastActiveAt: 999,
      }),
    ];

    const runsByDisplaySessionId: Record<number, WorkflowRunDetail> = {
      10: makeWorkflowRunDetail(10, { status: "failed", updatedAt: 300 }),
      12: makeWorkflowRunDetail(12, {
        status: "waiting_approval",
        updatedAt: 300,
      }),
      [-30]: makeWorkflowRunDetail(30, { status: "completed", updatedAt: 200 }),
    };

    const snapshot = buildAttentionSnapshotInput({
      sessions,
      projectScope: "all",
      attentionContext: {
        pendingPermissionSessionIds: new Set([11]),
        externalWaitingConfirmSessionIds: new Set([10, 12]),
        unreadSoftConfirmSessionIds: new Set([20, 21, 19, -30]),
      },
      runsByDisplaySessionId,
      externalWaitingConfirmSessionIds: new Set([10, 12]),
      softUnreadSyntheticIds: new Set([-30]),
      completedSoftTriggerSessionIds: new Set([-30]),
      executionMetaBySessionId: {
        10: { activeNodeStatus: "failed" },
        12: { activeNodeStatus: "waiting_approval", stageLabel: "人工审批" },
      },
    });

    expect(snapshot.scopeKind).toBe("all");
    expect(snapshot.scopeProjectId).toBeNull();
    expect(snapshot.badgeCount).toBe(7);
    expect(snapshot.badgeCount).toBe(snapshot.items.length);
    expect(snapshot.globalBadgeCount).toBe(snapshot.globalItems.length);
    expect(snapshot.globalBadgeCount).toBe(7);

    expect(
      snapshot.items.map((item) => ({
        sessionId: item.sessionId,
        kind: item.kind,
        urgency: item.urgency,
        isSyntheticWorkflow: item.isSyntheticWorkflow,
      })),
    ).toEqual([
      {
        sessionId: 10,
        kind: "workflow_failed",
        urgency: "urgent",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: 12,
        kind: "workflow_waiting_approval",
        urgency: "urgent",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: 11,
        kind: "permission_requested",
        urgency: "urgent",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: 20,
        kind: "attention_requested",
        urgency: "normal",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: 19,
        kind: "review_idle",
        urgency: "normal",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: 21,
        kind: "turn_completed",
        urgency: "normal",
        isSyntheticWorkflow: false,
      },
      {
        sessionId: -30,
        kind: "workflow_completed",
        urgency: "normal",
        isSyntheticWorkflow: true,
      },
    ]);
    expect(snapshot.items[1].summary).toBe("人工审批");
    // 无 stageLabel 时回退到 latestOutput.trim()
    expect(
      buildAttentionSnapshotInput({
        sessions: [
          makeAgentSession({
            sessionId: 801,
            projectId: 1,
            projectName: "alpha",
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            latestOutput: "  等待用户确认参数  ",
          }),
        ],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set([801]) },
      }).items[0].summary,
    ).toBe("等待用户确认参数");
    // 无 stageLabel / latestOutput / issueTitle 时回退到空串
    expect(
      buildAttentionSnapshotInput({
        sessions: [
          makeAgentSession({
            sessionId: 802,
            projectId: 1,
            projectName: "alpha",
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            latestOutput: null,
            issueTitle: null,
          }),
        ],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set([802]) },
      }).items[0].summary,
    ).toBe("");
  });

  it("all 与单项目双口径严格扣除 hiddenInAll，并与 countExecutionSessions 同源", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 200,
      }),
      makeAgentSession({
        sessionId: 201,
        projectId: 2,
        projectName: "beta",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 250,
      }),
      makeAgentSession({
        sessionId: 301,
        projectId: 3,
        projectName: "hidden-proj",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 300,
      }),
    ];
    const hiddenProjectIds = new Set([3]);
    const attentionContext = {
      pendingPermissionSessionIds: new Set([101, 201, 301]),
      externalWaitingConfirmSessionIds: new Set<number>(),
      unreadSoftConfirmSessionIds: new Set<number>(),
    };

    const allSnapshot = buildAttentionSnapshotInput({
      sessions,
      projectScope: "all",
      hiddenProjectIds,
      attentionContext,
    });
    const expectedAllCount = countExecutionSessions(
      sessions,
      "all",
      attentionContext,
      hiddenProjectIds,
    ).confirm;
    expect(allSnapshot.scopeKind).toBe("all");
    expect(allSnapshot.scopeProjectId).toBeNull();
    expect(allSnapshot.badgeCount).toBe(expectedAllCount);
    expect(allSnapshot.globalBadgeCount).toBe(expectedAllCount);
    expect(allSnapshot.items.map((i) => i.sessionId)).toEqual([201, 101]);

    const projectSnapshot = buildAttentionSnapshotInput({
      sessions,
      projectScope: 1,
      hiddenProjectIds,
      attentionContext,
    });
    const expectedProjectCount = countExecutionSessions(
      sessions,
      1,
      attentionContext,
      hiddenProjectIds,
    ).confirm;
    expect(projectSnapshot.scopeKind).toBe("project");
    expect(projectSnapshot.scopeProjectId).toBe(1);
    expect(projectSnapshot.badgeCount).toBe(expectedProjectCount);
    expect(projectSnapshot.items.map((i) => i.sessionId)).toEqual([101]);
    expect(projectSnapshot.globalBadgeCount).toBe(2);
    expect(projectSnapshot.globalItems.map((i) => i.sessionId)).toEqual([
      201, 101,
    ]);

    // 切到被 hiddenInAll 的项目 3 时，主口径仍包含项目 3，全局口径排除项目 3
    const hiddenProjectSnapshot = buildAttentionSnapshotInput({
      sessions,
      projectScope: 3,
      hiddenProjectIds,
      attentionContext,
    });
    expect(hiddenProjectSnapshot.badgeCount).toBe(1);
    expect(hiddenProjectSnapshot.items.map((i) => i.sessionId)).toEqual([301]);
    expect(hiddenProjectSnapshot.globalBadgeCount).toBe(2);
    expect(hiddenProjectSnapshot.globalItems.map((i) => i.sessionId)).toEqual([
      201, 101,
    ]);
  });

  it("workflow 成员节点待审批权限映射为 permission_requested (urgent)", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 500,
        projectId: 1,
        projectName: "alpha",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        lastActiveAt: 100,
      }),
    ];
    const runsByDisplaySessionId: Record<number, WorkflowRunDetail> = {
      500: makeWorkflowRunDetail(
        50,
        { anchorSessionId: 500, status: "running" },
        [{ nodeId: "n0", status: "running", sessionId: 501 }],
      ),
    };
    const snapshot = buildAttentionSnapshotInput({
      sessions,
      projectScope: "all",
      attentionContext: {
        pendingPermissionSessionIds: new Set([501]),
        externalWaitingConfirmSessionIds: new Set([500]),
      },
      runsByDisplaySessionId,
    });

    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0].kind).toBe("permission_requested");
    expect(snapshot.items[0].urgency).toBe("urgent");
  });

  it("serializeAttentionSnapshotSignature 稳定去重", () => {
    const base = buildAttentionSnapshotInput({
      sessions: [
        makeAgentSession({
          sessionId: 1,
          projectId: 1,
          projectName: "alpha",
          issueStatus: "running",
          status: "running",
          isTurnRunning: false,
          lastActiveAt: 100,
        }),
      ],
      projectScope: "all",
      attentionContext: {
        pendingPermissionSessionIds: new Set([1]),
      },
    });
    const clone = { ...base, items: [...base.items] };
    expect(serializeAttentionSnapshotSignature(base)).toBe(
      serializeAttentionSnapshotSignature(clone),
    );

    const changed = {
      ...base,
      scopeKind: "project" as const,
      scopeProjectId: 1,
    };
    expect(serializeAttentionSnapshotSignature(changed)).not.toBe(
      serializeAttentionSnapshotSignature(base),
    );
  });

  it("逐项隔离 workflow_failed / workflow_waiting_approval / workflow_completed / review_idle / hasPendingWorkflowMemberPermission / isAttentionTargetSession 全部门控分支", () => {
    const running = (id: number, overrides = {}) =>
      makeAgentSession({
        sessionId: id,
        projectId: 1,
        projectName: "alpha",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "none",
        lastActiveAt: 100,
        ...overrides,
      });

    // 1) hasPendingWorkflowMemberPermission: anchor 命中 / null 节点不误命中 / 空集短路 / anchor 未命中
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(600)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set([601]),
          externalWaitingConfirmSessionIds: new Set([600]),
        },
        runsByDisplaySessionId: {
          600: makeWorkflowRunDetail(
            60,
            { anchorSessionId: 601, status: "running" },
            [],
          ),
        },
      }).items[0].kind,
    ).toBe("permission_requested");
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(600)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set([999]),
          unreadSoftConfirmSessionIds: new Set([600]),
        },
        runsByDisplaySessionId: {
          600: makeWorkflowRunDetail(
            60,
            { anchorSessionId: 602, status: "running" },
            [
              { nodeId: "n0", status: "running", sessionId: null },
              { nodeId: "n1", status: "running", sessionId: 603 },
            ],
          ),
        },
      }).items[0].kind,
    ).toBe("turn_completed");
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(600)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([600]),
        },
        runsByDisplaySessionId: {
          600: makeWorkflowRunDetail(
            60,
            { anchorSessionId: 600, status: "running" },
            [],
          ),
        },
      }).items[0].kind,
    ).toBe("turn_completed");

    // 2) workflow_failed 单条件隔离：仅 run.status / 仅 executionMeta.activeNodeStatus
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(701)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([701]),
        },
        runsByDisplaySessionId: {
          701: makeWorkflowRunDetail(71, { status: "failed" }),
        },
      }).items[0].kind,
    ).toBe("workflow_failed");
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(702)],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set() },
        executionMetaBySessionId: { 702: { activeNodeStatus: "failed" } },
      }).items[0].kind,
    ).toBe("workflow_failed");

    // 3) workflow_waiting_approval 4 条件单条件隔离
    for (const cfg of [
      {
        runsByDisplaySessionId: {
          710: makeWorkflowRunDetail(710, { status: "waiting_approval" }),
        },
        ctx: { unreadSoftConfirmSessionIds: new Set([710]) },
      },
      {
        runsByDisplaySessionId: {
          710: makeWorkflowRunDetail(710, { status: "running" }, [], {
            pendingPlanRevisionCount: 1,
          }),
        },
        ctx: { unreadSoftConfirmSessionIds: new Set([710]) },
      },
      {
        executionMetaBySessionId: {
          710: { activeNodeStatus: "waiting_approval" },
        },
        ctx: {},
      },
      {
        externalWaitingConfirmSessionIds: new Set([710]),
        ctx: { externalWaitingConfirmSessionIds: new Set([710]) },
      },
    ]) {
      expect(
        buildAttentionSnapshotInput({
          sessions: [running(710)],
          projectScope: "all",
          attentionContext: {
            pendingPermissionSessionIds: new Set(),
            ...cfg.ctx,
          },
          runsByDisplaySessionId: cfg.runsByDisplaySessionId,
          executionMetaBySessionId: cfg.executionMetaBySessionId,
          externalWaitingConfirmSessionIds:
            cfg.externalWaitingConfirmSessionIds,
        }).items[0].kind,
      ).toBe("workflow_waiting_approval");
    }

    // 4) workflow_completed 3 条件隔离 + 非合成会话反例
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(720)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([720]),
        },
        runsByDisplaySessionId: {
          720: makeWorkflowRunDetail(720, { status: "completed" }),
        },
      }).items[0].kind,
    ).toBe("workflow_completed");
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(721)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([721]),
        },
        completedSoftTriggerSessionIds: new Set([721]),
      }).items[0].kind,
    ).toBe("workflow_completed");
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(-722, { sessionKind: "workflow_node" })],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set() },
        softUnreadSyntheticIds: new Set([-722]),
      }).items[0].kind,
    ).toBe("workflow_completed");
    // 非合成会话仅在 softUnreadSyntheticIds 中 -> 应为 turn_completed 而非 workflow_completed
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(723)],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([723]),
        },
        softUnreadSyntheticIds: new Set([723]),
      }).items[0].kind,
    ).toBe("turn_completed");

    // 5) review_idle 反例：review 但 turn 活跃运行 -> 不判定为 review_idle
    expect(
      buildAttentionSnapshotInput({
        sessions: [
          running(730, {
            issueStatus: "review",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
        ],
        projectScope: "all",
        attentionContext: {
          pendingPermissionSessionIds: new Set(),
          externalWaitingConfirmSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([730]),
        },
        executionMetaBySessionId: { 730: { activeNodeStatus: "running" } },
      }).items,
    ).toEqual([]);
    // 合成卡仅命中 externalWaitingConfirmSessionIds 时也入列
    expect(
      buildAttentionSnapshotInput({
        sessions: [running(-731, { sessionKind: "workflow_node" })],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set() },
        externalWaitingConfirmSessionIds: new Set([-731]),
        softUnreadSyntheticIds: new Set(),
      }).items.map((i) => i.sessionId),
    ).toEqual([-731]);
    // backlog (category === null) 与 completed (category === "completed") 即使带 waiting_approval meta 也不入列
    expect(
      buildAttentionSnapshotInput({
        sessions: [
          running(740, { issueStatus: "backlog" }),
          running(741, { issueStatus: "completed", status: "closed" }),
        ],
        projectScope: "all",
        attentionContext: { pendingPermissionSessionIds: new Set() },
        executionMetaBySessionId: {
          740: { activeNodeStatus: "waiting_approval" },
          741: { activeNodeStatus: "waiting_approval" },
        },
      }).items,
    ).toEqual([]);
  });

  it("useAttentionHubSync 默认空 attentionContext 可同步，且签名未变不重复调用", () => {
    vi.mocked(syncAttentionSnapshot).mockClear();
    const sessions = [
      makeAgentSession({
        sessionId: 1,
        projectId: 1,
        projectName: "alpha",
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
      }),
    ];
    const { rerender } = renderHook(
      (props: { sessions: typeof sessions }) =>
        useAttentionHubSync({
          projects: [{ id: 1 }],
          sessions: props.sessions,
          projectScope: "all",
        }),
      { initialProps: { sessions } },
    );
    expect(syncAttentionSnapshot).toHaveBeenCalledTimes(1);
    expect(syncAttentionSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ badgeCount: 0, items: [] }),
    );
    rerender({ sessions: [...sessions] });
    expect(syncAttentionSnapshot).toHaveBeenCalledTimes(1);
  });

  it("useExecutionAttention 在 suppressed 为空且 sessions 引用变更时不额外触发 render", () => {
    const s1 = [
      makeAgentSession({
        sessionId: 1,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      }),
    ];
    let renderCount = 0;
    const { rerender } = renderHook(
      ({ sessions }) => {
        renderCount += 1;
        return useExecutionAttention({
          sessions,
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
        });
      },
      { initialProps: { sessions: s1 } },
    );
    const before = renderCount;
    act(() => {
      rerender({
        sessions: [
          makeAgentSession({
            sessionId: 1,
            projectId: 1,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            title: "updated",
          }),
        ],
      });
    });
    expect(renderCount - before).toBe(1);
  });
});
