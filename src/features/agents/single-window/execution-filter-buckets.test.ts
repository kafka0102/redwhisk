import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  countExecutionSessions,
  filterExecutionSessions,
  getExecutionFilterBucket,
  isExecutionSessionActivelyRunning,
  type ExecutionAttentionContext,
} from "./execution-attention";
import { resolveExecutionCardViewModel } from "./execution-card-model";

function makeContext(
  overrides: Partial<ExecutionAttentionContext> = {},
): ExecutionAttentionContext {
  return {
    pendingPermissionSessionIds: new Set<number>(),
    ...overrides,
  };
}

describe("execution-filter-buckets", () => {
  it("按绿点(running)与停下等人(review = 橘红点 + 蓝点)分流计数并筛选", () => {
    const greenActive = makeAgentSession({
      sessionId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
      attention: "none",
    });
    const orangeHardConfirm = makeAgentSession({
      sessionId: 2,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const blueIdle = makeAgentSession({
      sessionId: 3,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const completed = makeAgentSession({
      sessionId: 4,
      issueStatus: "completed",
      status: "closed",
      isTurnRunning: false,
    });
    const backlog = makeAgentSession({
      sessionId: 5,
      issueStatus: "backlog",
      status: "running",
      isTurnRunning: true,
    });
    const ctx = makeContext({
      pendingPermissionSessionIds: new Set([2]),
      unreadSoftConfirmSessionIds: new Set(),
    });
    const sessions = [
      greenActive,
      orangeHardConfirm,
      blueIdle,
      completed,
      backlog,
    ];

    const counts = countExecutionSessions(sessions, "all", ctx);
    expect(counts).toEqual({
      all: 3,
      running: 1,
      review: 2,
      confirm: 1,
      completed: 1,
    });
    expect(counts.all).toBe(counts.running + counts.review);
    expect(counts.confirm).toBeLessThanOrEqual(counts.review);

    expect(
      filterExecutionSessions(sessions, "all", "all", ctx).map(
        (s) => s.sessionId,
      ),
    ).toEqual([1, 2, 3]);
    expect(
      filterExecutionSessions(sessions, "all", "running", ctx).map(
        (s) => s.sessionId,
      ),
    ).toEqual([1]);
    expect(
      filterExecutionSessions(sessions, "all", "review", ctx).map(
        (s) => s.sessionId,
      ),
    ).toEqual([2, 3]);
    expect(
      filterExecutionSessions(sessions, "all", "completed", ctx).map(
        (s) => s.sessionId,
      ),
    ).toEqual([4]);
  });

  it("isExecutionSessionActivelyRunning 覆盖 executionMeta 各节点状态与回退 turn 门控", () => {
    const idleRunningStatus = makeAgentSession({
      sessionId: 11,
      status: "running",
      isTurnRunning: false,
    });
    const activeTurnSession = makeAgentSession({
      sessionId: 12,
      status: "running",
      isTurnRunning: true,
    });
    const closedWithTurnFlag = makeAgentSession({
      sessionId: 13,
      status: "closed",
      isTurnRunning: true,
    });

    expect(isExecutionSessionActivelyRunning(idleRunningStatus)).toBe(false);
    expect(isExecutionSessionActivelyRunning(activeTurnSession)).toBe(true);
    expect(isExecutionSessionActivelyRunning(closedWithTurnFlag)).toBe(false);

    expect(
      isExecutionSessionActivelyRunning(idleRunningStatus, {
        activeNodeStatus: "running",
      }),
    ).toBe(true);
    expect(
      isExecutionSessionActivelyRunning(idleRunningStatus, {
        activeNodeStatus: "waiting_children",
      }),
    ).toBe(true);
    expect(
      isExecutionSessionActivelyRunning(activeTurnSession, {
        activeNodeStatus: "waiting_approval",
      }),
    ).toBe(false);
    expect(
      isExecutionSessionActivelyRunning(idleRunningStatus, {
        activeNodeStatus: "succeeded",
      }),
    ).toBe(false);
    expect(
      isExecutionSessionActivelyRunning(activeTurnSession, {
        activeNodeStatus: null,
      }),
    ).toBe(true);
  });

  it("getExecutionFilterBucket / count / filter 与卡片 statusTone 严格同源（含 team executionMeta 与软待回复已读变蓝）", () => {
    const teamWaitingChildren = makeAgentSession({
      sessionId: 21,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      sessionKind: "workflow_node",
    });
    const teamWaitingApproval = makeAgentSession({
      sessionId: 22,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
      sessionKind: "workflow_node",
    });
    const softConfirmReview = makeAgentSession({
      sessionId: 23,
      issueStatus: "review",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const idleRunningIssue = makeAgentSession({
      sessionId: 24,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const backlog = makeAgentSession({
      sessionId: 25,
      issueStatus: "backlog",
      status: "running",
      isTurnRunning: true,
    });
    const completed = makeAgentSession({
      sessionId: 26,
      issueStatus: "completed",
      status: "closed",
      isTurnRunning: false,
    });

    const executionMetaBySessionId = {
      21: { kind: "team" as const, activeNodeStatus: "waiting_children" },
      22: { kind: "team" as const, activeNodeStatus: "waiting_approval" },
    };
    const unreadCtx = makeContext({
      unreadSoftConfirmSessionIds: new Set([23]),
    });
    const sessions = [
      teamWaitingChildren,
      teamWaitingApproval,
      softConfirmReview,
      idleRunningIssue,
      backlog,
      completed,
    ];

    expect(getExecutionFilterBucket(backlog, unreadCtx)).toBeNull();
    expect(getExecutionFilterBucket(completed, unreadCtx)).toBe("completed");
    expect(getExecutionFilterBucket(teamWaitingChildren, unreadCtx)).toBe(
      "review",
    );
    expect(getExecutionFilterBucket(teamWaitingApproval, unreadCtx)).toBe(
      "running",
    );
    const activeHardConfirm = makeAgentSession({
      sessionId: 27,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });
    expect(
      getExecutionFilterBucket(
        activeHardConfirm,
        makeContext({ pendingPermissionSessionIds: new Set([27]) }),
      ),
    ).toBe("review");
    expect(
      getExecutionFilterBucket(
        teamWaitingChildren,
        unreadCtx,
        executionMetaBySessionId[21],
      ),
    ).toBe("running");
    expect(
      resolveExecutionCardViewModel({
        session: teamWaitingChildren,
        executionMeta: executionMetaBySessionId[21],
        attentionContext: unreadCtx,
      }).statusTone,
    ).toBe("running");

    expect(
      getExecutionFilterBucket(
        teamWaitingApproval,
        unreadCtx,
        executionMetaBySessionId[22],
      ),
    ).toBe("review");
    expect(
      resolveExecutionCardViewModel({
        session: teamWaitingApproval,
        executionMeta: executionMetaBySessionId[22],
        attentionContext: unreadCtx,
      }).statusTone,
    ).toBe("confirm");

    expect(
      resolveExecutionCardViewModel({
        session: idleRunningIssue,
        attentionContext: unreadCtx,
      }).statusTone,
    ).toBe("in-progress");
    expect(getExecutionFilterBucket(idleRunningIssue, unreadCtx)).toBe(
      "review",
    );

    // 省略 executionMetaBySessionId 时，21（isTurnRunning=false）归 review、22（isTurnRunning=true）归 running
    expect(countExecutionSessions(sessions, "all", unreadCtx)).toEqual({
      all: 4,
      running: 1,
      review: 3,
      confirm: 1,
      completed: 1,
    });

    // 传入 executionMetaBySessionId 时，21 归 running、22 归 review 且计入 confirm
    expect(
      countExecutionSessions(
        sessions,
        "all",
        unreadCtx,
        undefined,
        executionMetaBySessionId,
      ),
    ).toEqual({
      all: 4,
      running: 1,
      review: 3,
      confirm: 2,
      completed: 1,
    });
    expect(
      filterExecutionSessions(
        sessions,
        "all",
        "running",
        unreadCtx,
        undefined,
        executionMetaBySessionId,
      ).map((s) => s.sessionId),
    ).toEqual([21]);
    expect(
      filterExecutionSessions(
        sessions,
        "all",
        "review",
        unreadCtx,
        undefined,
        executionMetaBySessionId,
      ).map((s) => s.sessionId),
    ).toEqual([22, 23, 24]);

    // 软待回复 23 点开变蓝后：confirm 减 1，23 仍留在 review 列表内，all === running + review
    const readCtx = makeContext({
      unreadSoftConfirmSessionIds: new Set(),
    });
    const afterReadCounts = countExecutionSessions(
      sessions,
      "all",
      readCtx,
      undefined,
      executionMetaBySessionId,
    );
    expect(afterReadCounts).toEqual({
      all: 4,
      running: 1,
      review: 3,
      confirm: 1,
      completed: 1,
    });
    expect(afterReadCounts.all).toBe(
      afterReadCounts.running + afterReadCounts.review,
    );
    expect(afterReadCounts.confirm).toBeLessThanOrEqual(afterReadCounts.review);
    expect(
      filterExecutionSessions(
        sessions,
        "all",
        "review",
        readCtx,
        undefined,
        executionMetaBySessionId,
      ).map((s) => s.sessionId),
    ).toEqual([22, 23, 24]);
    expect(
      resolveExecutionCardViewModel({
        session: softConfirmReview,
        attentionContext: readCtx,
      }).statusTone,
    ).toBe("in-progress");
  });
});
