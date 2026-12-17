import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  countExecutionSessions,
  countUnreadAttentionForScope,
  filterExecutionSessions,
  getExecutionSessionCategory,
  isSessionWaitingConfirmation,
  reconcileAttentionSnapshot,
  type ExecutionAttentionContext,
  type ExecutionSessionSnapshotState,
} from "./execution-attention";

function makeContext(
  overrides: Partial<ExecutionAttentionContext> = {},
): ExecutionAttentionContext {
  return {
    pendingPermissionSessionIds: new Set<number>(),
    ...overrides,
  };
}

describe("execution-attention", () => {
  describe("isSessionWaitingConfirmation 四条独立分支", () => {
    it("pendingPermissionSessionIds 命中时返回 true", () => {
      const session = makeAgentSession({
        sessionId: 101,
        issueStatus: "running",
        attention: "none",
      });
      const ctx = makeContext({
        pendingPermissionSessionIds: new Set([101]),
      });

      expect(isSessionWaitingConfirmation(session, ctx)).toBe(true);
    });

    it("session.attention === 'requested' 时返回 true", () => {
      const session = makeAgentSession({
        sessionId: 102,
        issueStatus: "running",
        attention: "requested",
      });

      expect(isSessionWaitingConfirmation(session, makeContext())).toBe(true);
    });

    it("session.issueStatus === 'review' 时返回 true", () => {
      const session = makeAgentSession({
        sessionId: 103,
        issueStatus: "review",
        attention: "none",
      });

      expect(isSessionWaitingConfirmation(session, makeContext())).toBe(true);
    });

    it("externalWaitingConfirmSessionIds 命中时返回 true", () => {
      const session = makeAgentSession({
        sessionId: 104,
        issueStatus: "running",
        attention: "none",
      });
      const ctx = makeContext({
        externalWaitingConfirmSessionIds: new Set([104]),
      });

      expect(isSessionWaitingConfirmation(session, ctx)).toBe(true);
    });

    it("四条条件均不满足时返回 false", () => {
      const session = makeAgentSession({
        sessionId: 105,
        issueStatus: "running",
        attention: "none",
      });

      expect(isSessionWaitingConfirmation(session, makeContext())).toBe(false);
    });

    it("issueStatus='review' 且 agent 正在执行 turn（status='running' && isTurnRunning=true）时返回 false，归入 running", () => {
      const activeReviewSession = makeAgentSession({
        sessionId: 1807,
        issueStatus: "review",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });
      const ctx = makeContext();

      expect(isSessionWaitingConfirmation(activeReviewSession, ctx)).toBe(
        false,
      );
      expect(getExecutionSessionCategory(activeReviewSession, ctx)).toBe(
        "running",
      );
      expect(countExecutionSessions([activeReviewSession], "all", ctx)).toEqual(
        {
          all: 1,
          confirm: 0,
          running: 1,
          completed: 0,
        },
      );
      expect(
        filterExecutionSessions([activeReviewSession], "all", "confirm", ctx),
      ).toEqual([]);
      expect(
        filterExecutionSessions(
          [activeReviewSession],
          "all",
          "running",
          ctx,
        ).map((s) => s.sessionId),
      ).toEqual([1807]);
    });

    it("复合门控与优先级隔离：review 下非 running 进程态、未处理权限、attention='requested' 或外部等待仍判为待确认", () => {
      const stoppedWithStaleTurnFlag = makeAgentSession({
        sessionId: 1808,
        issueStatus: "review",
        status: "stopped",
        isTurnRunning: true,
        attention: "none",
      });
      expect(
        isSessionWaitingConfirmation(stoppedWithStaleTurnFlag, makeContext()),
      ).toBe(true);

      const runningReview = makeAgentSession({
        sessionId: 1809,
        issueStatus: "review",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });
      expect(
        isSessionWaitingConfirmation(
          runningReview,
          makeContext({ pendingPermissionSessionIds: new Set([1809]) }),
        ),
      ).toBe(true);
      expect(
        isSessionWaitingConfirmation(
          { ...runningReview, attention: "requested" },
          makeContext(),
        ),
      ).toBe(true);
      expect(
        isSessionWaitingConfirmation(
          runningReview,
          makeContext({ externalWaitingConfirmSessionIds: new Set([1809]) }),
        ),
      ).toBe(true);
    });
  });

  describe("getExecutionSessionCategory / filterExecutionSessions / countExecutionSessions", () => {
    it("backlog 与 planning 仍返回 null 且不进入任何筛选或计数", () => {
      const backlog = makeAgentSession({
        sessionId: 201,
        issueStatus: "backlog",
        attention: "requested",
      });
      const planning = makeAgentSession({
        sessionId: 202,
        issueStatus: "planning",
        attention: "requested",
      });
      const running = makeAgentSession({
        sessionId: 203,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      });
      const ctx = makeContext({
        pendingPermissionSessionIds: new Set([201]),
        externalWaitingConfirmSessionIds: new Set([202]),
      });

      expect(getExecutionSessionCategory(backlog, ctx)).toBeNull();
      expect(getExecutionSessionCategory(planning, ctx)).toBeNull();
      expect(getExecutionSessionCategory(running, ctx)).toBe("running");

      const all = [backlog, planning, running];
      expect(
        filterExecutionSessions(all, "all", "all", ctx).map((s) => s.sessionId),
      ).toEqual([203]);
      expect(
        filterExecutionSessions(all, "all", "confirm", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([]);
      expect(countExecutionSessions(all, "all", ctx)).toEqual({
        all: 1,
        confirm: 0,
        running: 1,
        completed: 0,
      });
    });

    it("全部/待确认/运行中/已完成 筛选互斥且统计精确", () => {
      const confirmSession = makeAgentSession({
        sessionId: 211,
        issueStatus: "review",
      });
      const runningSession = makeAgentSession({
        sessionId: 212,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      });
      const doneSession = makeAgentSession({
        sessionId: 213,
        issueStatus: "completed",
        status: "closed",
      });
      const ctx = makeContext();
      const list = [confirmSession, runningSession, doneSession];

      expect(countExecutionSessions(list, "all", ctx)).toEqual({
        all: 2,
        confirm: 1,
        running: 1,
        completed: 1,
      });
      expect(
        filterExecutionSessions(list, "all", "all", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([211, 212]);
      expect(
        filterExecutionSessions(list, "all", "confirm", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([211]);
      expect(
        filterExecutionSessions(list, "all", "running", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([212]);
      expect(
        filterExecutionSessions(list, "all", "completed", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([213]);
    });
  });

  describe("未读待确认状态演进与项目范围统计", () => {
    it("非当前聚焦会话由运行中转入待确认或新出现 attention='requested' 时加入未读；聚焦会话不累加", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          301,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          302,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          303,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
          },
        ],
      ]);

      const nextSessions = [
        // 301：非聚焦，由运行中转入 review
        makeAgentSession({
          sessionId: 301,
          issueStatus: "review",
          isTurnRunning: false,
        }),
        // 302：当前聚焦，由运行中转入 review -> 不累加未读
        makeAgentSession({
          sessionId: 302,
          issueStatus: "review",
          isTurnRunning: false,
        }),
        // 303：非聚焦，新出现 attention="requested"
        makeAgentSession({
          sessionId: 303,
          issueStatus: "running",
          attention: "requested",
        }),
        // 304：首次加载即已是 review 且 attention="none" -> 不凭空累加未读
        makeAgentSession({
          sessionId: 304,
          issueStatus: "review",
          attention: "none",
        }),
      ];

      const result = reconcileAttentionSnapshot({
        sessions: nextSessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set<number>(),
        pendingPermissionSessionIds: new Set<number>(),
        focusedSessionId: 302,
      });

      expect([...result.nextUnreadSessionIds].sort((a, b) => a - b)).toEqual([
        301, 303,
      ]);
    });

    it("已进入 completed 或从列表消失的会话自动从未读集合清理", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          401,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
          },
        ],
      ]);
      const nextSessions = [
        makeAgentSession({
          sessionId: 401,
          issueStatus: "completed",
          status: "closed",
        }),
      ];

      const result = reconcileAttentionSnapshot({
        sessions: nextSessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set<number>([401, 499]),
        pendingPermissionSessionIds: new Set<number>(),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
    });

    it("projectScope 与 hiddenProjectIds 精确过滤未读角标总数（backlog/planning 不计入）", () => {
      const sessions = [
        makeAgentSession({
          sessionId: 501,
          projectId: 10,
          issueStatus: "review",
        }),
        makeAgentSession({
          sessionId: 502,
          projectId: 20,
          issueStatus: "review",
        }),
        makeAgentSession({
          sessionId: 503,
          projectId: 30,
          issueStatus: "review",
        }),
        makeAgentSession({
          sessionId: 504,
          projectId: 10,
          issueStatus: "backlog",
        }),
      ];
      const unread = new Set<number>([501, 502, 503, 504]);
      const hidden = new Set<number>([30]);

      expect(
        countUnreadAttentionForScope(sessions, unread, "all", hidden),
      ).toBe(2);
      expect(countUnreadAttentionForScope(sessions, unread, 10, hidden)).toBe(
        1,
      );
      expect(countUnreadAttentionForScope(sessions, unread, 30, hidden)).toBe(
        1,
      );
      expect(countUnreadAttentionForScope(sessions, unread, 99, hidden)).toBe(
        0,
      );
      expect(
        countUnreadAttentionForScope(
          sessions,
          new Set<number>(),
          "all",
          hidden,
        ),
      ).toBe(0);
    });

    it("首屏会话列表尚为空且无历史快照时保留流事件预写入的未读 ID，completed 会话不计入未读总数", () => {
      const preloaded = reconcileAttentionSnapshot({
        sessions: [],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set([601]),
        pendingPermissionSessionIds: new Set([601]),
        focusedSessionId: null,
      });
      expect([...preloaded.nextUnreadSessionIds]).toEqual([601]);

      const completedOnly = [
        makeAgentSession({
          sessionId: 601,
          projectId: 10,
          issueStatus: "completed",
          status: "closed",
        }),
      ];
      expect(
        countUnreadAttentionForScope(completedOnly, new Set([601]), "all"),
      ).toBe(0);
    });

    it("backlog/planning 不进入 snapshot 或未读集合，且已在 externalWaiting 中的会话二次快照不重复触发", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          701,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: true,
          },
        ],
      ]);
      const sessions = [
        makeAgentSession({
          sessionId: 701,
          projectId: 1,
          issueStatus: "running",
          attention: "none",
        }),
        makeAgentSession({
          sessionId: 702,
          projectId: 1,
          issueStatus: "backlog",
          attention: "requested",
        }),
        makeAgentSession({
          sessionId: 703,
          projectId: 1,
          issueStatus: "running",
          attention: "none",
        }),
      ];
      const result = reconcileAttentionSnapshot({
        sessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set<number>([702]),
        pendingPermissionSessionIds: new Set<number>(),
        externalWaitingConfirmSessionIds: new Set<number>([701, 703]),
        focusedSessionId: null,
      });

      expect(result.nextSnapshot.has(702)).toBe(false);
      expect([...result.nextUnreadSessionIds]).toEqual([703]);
    });

    it("处于未读的 confirm 会话恢复为 running（review 新 turn 或 attention 清除）时自动移出未读集合", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          801,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          802,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
          },
        ],
      ]);

      const sessions = [
        makeAgentSession({
          sessionId: 801,
          issueStatus: "review",
          status: "running",
          isTurnRunning: true,
          attention: "none",
        }),
        makeAgentSession({
          sessionId: 802,
          issueStatus: "running",
          status: "running",
          isTurnRunning: false,
          attention: "none",
        }),
      ];

      const result = reconcileAttentionSnapshot({
        sessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set([801, 802]),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
      expect(result.nextSnapshot.get(801)?.category).toBe("running");
      expect(result.nextSnapshot.get(802)?.category).toBe("running");
    });

    it("处于未读的 confirm 会话被聚焦时自动移出未读集合，同批次未聚焦的仍保留", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          811,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          812,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
          },
        ],
      ]);

      const sessions = [
        makeAgentSession({
          sessionId: 811,
          issueStatus: "review",
          status: "running",
          isTurnRunning: false,
        }),
        makeAgentSession({
          sessionId: 812,
          issueStatus: "review",
          status: "running",
          isTurnRunning: false,
        }),
      ];

      const result = reconcileAttentionSnapshot({
        sessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set([811, 812]),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 811,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([812]);
    });

    it("已读但仍处于 confirm 且 isTurnRunning=true 的会话移开焦点后不重新加回未读", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          821,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          822,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
          },
        ],
      ]);

      const sessions = [
        makeAgentSession({
          sessionId: 821,
          issueStatus: "running",
          status: "running",
          isTurnRunning: true,
          attention: "none",
        }),
        makeAgentSession({
          sessionId: 822,
          issueStatus: "running",
          status: "running",
          isTurnRunning: true,
          attention: "requested",
        }),
      ];

      const result = reconcileAttentionSnapshot({
        sessions,
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set(),
        pendingPermissionSessionIds: new Set([821]),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
    });

    it("真实 session 1807 全序列：running -> review(入未读) -> 聚焦消退 -> review+turn运行(切running且移开不回弹) -> review空闲(再入未读)", () => {
      const base = makeAgentSession({
        sessionId: 1807,
        projectId: 2,
        issueId: 1775,
        issueNumber: 139,
        status: "running",
        attention: "none",
      });

      // 1) running
      const step1 = reconcileAttentionSnapshot({
        sessions: [{ ...base, issueStatus: "running", isTurnRunning: true }],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step1.nextUnreadSessionIds]).toEqual([]);
      expect(step1.nextSnapshot.get(1807)?.category).toBe("running");

      // 2) running -> review (turn=false) 未聚焦 -> 入未读
      const reviewIdle = {
        ...base,
        issueStatus: "review" as const,
        isTurnRunning: false,
      };
      const step2 = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: step1.nextSnapshot,
        currentUnreadSessionIds: step1.nextUnreadSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step2.nextUnreadSessionIds]).toEqual([1807]);

      // 3) 聚焦 1807 -> 消退未读
      const step3 = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: step2.nextSnapshot,
        currentUnreadSessionIds: step2.nextUnreadSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 1807,
      });
      expect([...step3.nextUnreadSessionIds]).toEqual([]);

      // 4) review + isTurnRunning=true（先聚焦再移开焦点）-> 归入 running 且不回弹未读
      const reviewRunning = {
        ...base,
        issueStatus: "review" as const,
        isTurnRunning: true,
      };
      const step4a = reconcileAttentionSnapshot({
        sessions: [reviewRunning],
        previousSnapshot: step3.nextSnapshot,
        currentUnreadSessionIds: step3.nextUnreadSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 1807,
      });
      expect(step4a.nextSnapshot.get(1807)?.category).toBe("running");
      expect([...step4a.nextUnreadSessionIds]).toEqual([]);

      const step4b = reconcileAttentionSnapshot({
        sessions: [reviewRunning],
        previousSnapshot: step4a.nextSnapshot,
        currentUnreadSessionIds: step4a.nextUnreadSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step4b.nextUnreadSessionIds]).toEqual([]);

      // 5) 冲突解决 turn 结束，未聚焦 -> 由 running 迁回 confirm，重新入未读
      const step5 = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: step4b.nextSnapshot,
        currentUnreadSessionIds: step4b.nextUnreadSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step5.nextUnreadSessionIds]).toEqual([1807]);
    });
  });
});
