import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  countExecutionSessions,
  filterExecutionSessions,
  getExecutionSessionCategory,
  isHardConfirmSession,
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
          running: 1,
          review: 0,
          confirm: 0,
          completed: 0,
        },
      );
      expect(
        filterExecutionSessions([activeReviewSession], "all", "review", ctx),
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
        filterExecutionSessions(all, "all", "review", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([]);
      expect(countExecutionSessions(all, "all", ctx)).toEqual({
        all: 1,
        running: 1,
        review: 0,
        confirm: 0,
        completed: 0,
      });
    });

    it("全部/运行中/Review/已完成 筛选互斥且统计精确", () => {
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
        running: 1,
        review: 1,
        confirm: 1,
        completed: 1,
      });
      expect(
        filterExecutionSessions(list, "all", "all", ctx).map(
          (s) => s.sessionId,
        ),
      ).toEqual([211, 212]);
      expect(
        filterExecutionSessions(list, "all", "review", ctx).map(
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
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
        [
          302,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
        [
          303,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "running",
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
      expect(
        [...result.nextUnreadSoftConfirmSessionIds].sort((a, b) => a - b),
      ).toEqual([301, 303]);
    });

    it("已进入 completed 或从列表消失的会话自动从未读集合清理", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          401,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "running",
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
        currentUnreadSoftConfirmSessionIds: new Set<number>([401, 499]),
        pendingPermissionSessionIds: new Set<number>(),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
      expect([...result.nextUnreadSoftConfirmSessionIds]).toEqual([]);
    });

    it("projectScope 与 hiddenProjectIds 精确过滤待确认角标总数（backlog/planning 不计入）", () => {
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
      const unreadSoft = new Set<number>([501, 502, 503, 504]);
      const hidden = new Set<number>([30]);
      const ctx = makeContext({ unreadSoftConfirmSessionIds: unreadSoft });

      expect(countExecutionSessions(sessions, "all", ctx, hidden).confirm).toBe(
        2,
      );
      expect(countExecutionSessions(sessions, 10, ctx, hidden).confirm).toBe(1);
      expect(countExecutionSessions(sessions, 30, ctx, hidden).confirm).toBe(1);
      expect(countExecutionSessions(sessions, 99, ctx, hidden).confirm).toBe(0);
      expect(
        countExecutionSessions(
          sessions,
          "all",
          makeContext({ unreadSoftConfirmSessionIds: new Set<number>() }),
          hidden,
        ).confirm,
      ).toBe(0);
    });

    it("首屏会话列表尚为空且无历史快照时保留流事件预写入的未读 ID，completed 会话不计入待确认总数", () => {
      const preloaded = reconcileAttentionSnapshot({
        sessions: [],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set([601]),
        currentUnreadSoftConfirmSessionIds: new Set([602]),
        pendingPermissionSessionIds: new Set([601]),
        focusedSessionId: null,
      });
      expect([...preloaded.nextUnreadSessionIds]).toEqual([601]);
      expect([...preloaded.nextUnreadSoftConfirmSessionIds]).toEqual([602]);

      const completedOnly = [
        makeAgentSession({
          sessionId: 601,
          projectId: 10,
          issueStatus: "completed",
          status: "closed",
        }),
      ];
      expect(
        countExecutionSessions(
          completedOnly,
          "all",
          makeContext({ unreadSoftConfirmSessionIds: new Set([601]) }),
        ).confirm,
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
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "running",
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
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "review",
          },
        ],
        [
          802,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "running",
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
        currentUnreadSoftConfirmSessionIds: new Set([801, 802]),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
      expect([...result.nextUnreadSoftConfirmSessionIds]).toEqual([]);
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
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "review",
          },
        ],
        [
          812,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "review",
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
        currentUnreadSoftConfirmSessionIds: new Set([811, 812]),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 811,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([812]);
      expect([...result.nextUnreadSoftConfirmSessionIds]).toEqual([812]);
    });

    it("已读但仍处于 confirm 且 isTurnRunning=true 的会话移开焦点后不重新加回未读", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          821,
          {
            category: "confirm",
            attention: "none",
            externalWaiting: false,
            pendingPermission: true,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
        [
          822,
          {
            category: "confirm",
            attention: "requested",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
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
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set([821]),
        focusedSessionId: null,
      });

      expect([...result.nextUnreadSessionIds]).toEqual([]);
      expect([...result.nextUnreadSoftConfirmSessionIds]).toEqual([]);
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
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step1.nextUnreadSessionIds]).toEqual([]);
      expect([...step1.nextUnreadSoftConfirmSessionIds]).toEqual([]);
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
        currentUnreadSoftConfirmSessionIds:
          step1.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step2.nextUnreadSessionIds]).toEqual([1807]);
      expect([...step2.nextUnreadSoftConfirmSessionIds]).toEqual([1807]);

      // 3) 聚焦 1807 -> 消退未读与软待确认
      const step3 = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: step2.nextSnapshot,
        currentUnreadSessionIds: step2.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step2.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 1807,
      });
      expect([...step3.nextUnreadSessionIds]).toEqual([]);
      expect([...step3.nextUnreadSoftConfirmSessionIds]).toEqual([]);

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
        currentUnreadSoftConfirmSessionIds:
          step3.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 1807,
      });
      expect(step4a.nextSnapshot.get(1807)?.category).toBe("running");
      expect([...step4a.nextUnreadSessionIds]).toEqual([]);
      expect([...step4a.nextUnreadSoftConfirmSessionIds]).toEqual([]);

      const step4b = reconcileAttentionSnapshot({
        sessions: [reviewRunning],
        previousSnapshot: step4a.nextSnapshot,
        currentUnreadSessionIds: step4a.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step4a.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step4b.nextUnreadSessionIds]).toEqual([]);
      expect([...step4b.nextUnreadSoftConfirmSessionIds]).toEqual([]);

      // 5) 冲突解决 turn 结束，未聚焦 -> 重新入软待确认与扫光未读
      const step5 = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: step4b.nextSnapshot,
        currentUnreadSessionIds: step4b.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step4b.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect([...step5.nextUnreadSessionIds]).toEqual([1807]);
      expect([...step5.nextUnreadSoftConfirmSessionIds]).toEqual([1807]);
    });
  });

  describe("Issue #573 软/硬待确认分流与快照对账状态机", () => {
    it("isHardConfirmSession 仅命中 pendingPermissionSessionIds 或 externalWaitingConfirmSessionIds", () => {
      const softOnly = makeAgentSession({
        sessionId: 901,
        issueStatus: "review",
        attention: "requested",
        status: "running",
        isTurnRunning: false,
      });

      expect(isHardConfirmSession(softOnly, makeContext())).toBe(false);
      expect(
        isHardConfirmSession(
          softOnly,
          makeContext({ externalWaitingConfirmSessionIds: new Set() }),
        ),
      ).toBe(false);
      expect(
        isHardConfirmSession(
          softOnly,
          makeContext({ pendingPermissionSessionIds: new Set([901]) }),
        ),
      ).toBe(true);
      expect(
        isHardConfirmSession(
          softOnly,
          makeContext({ externalWaitingConfirmSessionIds: new Set([901]) }),
        ),
      ).toBe(true);
    });

    it("unreadSoftConfirmSessionIds 三态隔离：未传兼容无状态、空集屏蔽软等待、含 ID 激活普通空闲且 review 恢复跑 turn 走 running", () => {
      const plainIdle = makeAgentSession({
        sessionId: 911,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "none",
      });
      const requestedIdle = makeAgentSession({
        sessionId: 912,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "requested",
      });
      const reviewIdle = makeAgentSession({
        sessionId: 913,
        issueStatus: "review",
        status: "running",
        isTurnRunning: false,
        attention: "none",
      });
      const reviewRunning = makeAgentSession({
        sessionId: 914,
        issueStatus: "review",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });

      // 1) 省略 unreadSoftConfirmSessionIds：兼容无状态判定
      const statelessCtx = makeContext();
      expect(isSessionWaitingConfirmation(plainIdle, statelessCtx)).toBe(false);
      expect(isSessionWaitingConfirmation(requestedIdle, statelessCtx)).toBe(
        true,
      );
      expect(isSessionWaitingConfirmation(reviewIdle, statelessCtx)).toBe(true);

      // 2) 传入空集：屏蔽软等待，仅硬阻塞生效
      const emptySoftCtx = makeContext({
        unreadSoftConfirmSessionIds: new Set<number>(),
      });
      expect(isSessionWaitingConfirmation(plainIdle, emptySoftCtx)).toBe(false);
      expect(isSessionWaitingConfirmation(requestedIdle, emptySoftCtx)).toBe(
        false,
      );
      expect(isSessionWaitingConfirmation(reviewIdle, emptySoftCtx)).toBe(
        false,
      );
      expect(
        isSessionWaitingConfirmation(
          requestedIdle,
          makeContext({
            pendingPermissionSessionIds: new Set([912]),
            unreadSoftConfirmSessionIds: new Set<number>(),
          }),
        ),
      ).toBe(true);
      expect(
        isSessionWaitingConfirmation(
          reviewIdle,
          makeContext({
            externalWaitingConfirmSessionIds: new Set([913]),
            unreadSoftConfirmSessionIds: new Set<number>(),
          }),
        ),
      ).toBe(true);

      // 3) 传入含目标 ID：激活普通空闲与空闲 review，但无硬阻塞且 review 恢复跑 turn 走 running（attention="requested" 时保持 confirm）
      const populatedSoftCtx = makeContext({
        unreadSoftConfirmSessionIds: new Set<number>([911, 913, 914]),
      });
      expect(isSessionWaitingConfirmation(plainIdle, populatedSoftCtx)).toBe(
        true,
      );
      expect(isSessionWaitingConfirmation(reviewIdle, populatedSoftCtx)).toBe(
        true,
      );
      expect(
        isSessionWaitingConfirmation(reviewRunning, populatedSoftCtx),
      ).toBe(false);
      expect(
        isSessionWaitingConfirmation(
          { ...reviewRunning, attention: "requested" },
          populatedSoftCtx,
        ),
      ).toBe(true);
    });

    it("reconcileAttentionSnapshot 的 turnEndedToIdle 正例与 5 个子条件独立反例", () => {
      // 正例：非聚焦 running 会话 isTurnRunning true -> false
      const step1 = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 921,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
          // 反例 2：prev.isTurnActivelyRunning 已经为 false
          makeAgentSession({
            sessionId: 922,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          // 反例 3：prev 为 running，但本次 status !== "running"
          makeAgentSession({
            sessionId: 923,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
          // 反例 4：仍 isTurnRunning = true
          makeAgentSession({
            sessionId: 924,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
          // 反例 5：sessionKind === "workflow_node"
          makeAgentSession({
            sessionId: 925,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
            sessionKind: "workflow_node",
          }),
        ],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      const step2 = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 921,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 922,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 923,
            issueStatus: "running",
            status: "stopped",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 924,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 925,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
            sessionKind: "workflow_node",
          }),
          // 反例 1：无 prev 冷启动历史空闲
          makeAgentSession({
            sessionId: 926,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
        ],
        previousSnapshot: step1.nextSnapshot,
        currentUnreadSessionIds: step1.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step1.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...step2.nextUnreadSoftConfirmSessionIds]).toEqual([921]);
      expect([...step2.nextUnreadSessionIds]).toEqual([921]);
    });

    it("newlyRequestedAttention / enteredReviewIdle / attentionExternallyCleared / clearedByTurnResume 跃迁准确", () => {
      // 冷启动：931 已有 attention="requested"，932 已有 review 空闲，933 为 running
      const cold = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 931,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "requested",
          }),
          makeAgentSession({
            sessionId: 932,
            issueStatus: "review",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 933,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 934,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "requested",
          }),
        ],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      // 931 与 934 触发 newlyRequestedAttention；932 冷启动历史 review 不误触发
      expect([...cold.nextUnreadSoftConfirmSessionIds].sort()).toEqual([
        931, 934,
      ]);
      expect([...cold.nextUnreadSessionIds].sort()).toEqual([931, 934]);

      // 下一轮：
      // - 931 外部清零 attention -> attentionExternallyCleared 移出未读
      // - 933 从 running 迁入空闲 review -> enteredReviewIdle 触发入未读
      // - 934 仍在跑 turn 且 attention="requested" -> clearedByTurnResume 不误清
      const next = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 931,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 932,
            issueStatus: "review",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 933,
            issueStatus: "review",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
          makeAgentSession({
            sessionId: 934,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "requested",
          }),
        ],
        previousSnapshot: cold.nextSnapshot,
        currentUnreadSessionIds: cold.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          cold.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...next.nextUnreadSoftConfirmSessionIds].sort()).toEqual([
        933, 934,
      ]);
      expect([...next.nextUnreadSessionIds].sort()).toEqual([933, 934]);

      // 933 恢复跑 turn（attention="none"）-> clearedByTurnResume 移出
      const resumed = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 933,
            issueStatus: "review",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
        ],
        previousSnapshot: next.nextSnapshot,
        currentUnreadSessionIds: next.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          next.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...resumed.nextUnreadSoftConfirmSessionIds]).toEqual([]);
      expect([...resumed.nextUnreadSessionIds]).toEqual([]);
    });

    it("hiddenSessionIds 跳过快照跟踪与未读计数，focusedSessionId 抑制且切走不回弹", () => {
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          941,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
        [
          942,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
      ]);

      const step1 = reconcileAttentionSnapshot({
        sessions: [
          // 941 在 hiddenSessionIds 中，即使发生 turnEndedToIdle 与 pendingPermission 也完全跳过
          makeAgentSession({
            sessionId: 941,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "requested",
          }),
          // 942 当前聚焦，turn 结束不进未读
          makeAgentSession({
            sessionId: 942,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
        ],
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set([941]),
        currentUnreadSoftConfirmSessionIds: new Set([941]),
        pendingPermissionSessionIds: new Set([941]),
        hiddenSessionIds: new Set([941]),
        focusedSessionId: 942,
      });

      expect(step1.nextSnapshot.has(941)).toBe(false);
      expect([...step1.nextUnreadSoftConfirmSessionIds]).toEqual([]);
      expect([...step1.nextUnreadSessionIds]).toEqual([]);

      // 焦点从 942 移开后，因 prev.isTurnActivelyRunning 已为 false，不误回弹未读
      const step2 = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 942,
            issueStatus: "running",
            status: "running",
            isTurnRunning: false,
            attention: "none",
          }),
        ],
        previousSnapshot: step1.nextSnapshot,
        currentUnreadSessionIds: step1.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step1.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });

      expect([...step2.nextUnreadSoftConfirmSessionIds]).toEqual([]);
      expect([...step2.nextUnreadSessionIds]).toEqual([]);
    });

    it("enteredReviewIdle 与硬阻塞持续保留 / 稳态保持隔离测试", () => {
      const idleRunning = makeAgentSession({
        sessionId: 951,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "none",
      });
      const busyRunning = makeAgentSession({
        sessionId: 952,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });
      const steadyIdle = makeAgentSession({
        sessionId: 953,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
        attention: "none",
      });

      const s1 = reconcileAttentionSnapshot({
        sessions: [idleRunning, busyRunning, steadyIdle],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set([953]),
        currentUnreadSoftConfirmSessionIds: new Set([953]),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      // 953 已有软未读在稳态 tick 下通过 keepExistingSoftUnread 保留
      expect([...s1.nextUnreadSoftConfirmSessionIds]).toEqual([953]);

      // 951 isTurnRunning 始终 false，从 running 切入 review -> 仅由 enteredReviewIdle 独立触发
      // 952 切入 review 但仍在跑 turn -> 不触发 enteredReviewIdle
      const s2 = reconcileAttentionSnapshot({
        sessions: [
          { ...idleRunning, issueStatus: "review" },
          { ...busyRunning, issueStatus: "review", isTurnRunning: true },
          steadyIdle,
        ],
        previousSnapshot: s1.nextSnapshot,
        currentUnreadSessionIds: s1.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds: s1.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set([952]),
        focusedSessionId: null,
      });
      expect([...s2.nextUnreadSoftConfirmSessionIds].sort()).toEqual([
        951, 953,
      ]);
      expect([...s2.nextUnreadSessionIds].sort()).toEqual([951, 952, 953]);

      // 952 在后续 tick 仍 pendingPermission：在 currentUnreadSessionIds 中继续闪烁，移出后停闪但保持 confirm
      const s3 = reconcileAttentionSnapshot({
        sessions: [
          { ...idleRunning, issueStatus: "review" },
          { ...busyRunning, issueStatus: "review", isTurnRunning: true },
        ],
        previousSnapshot: s2.nextSnapshot,
        currentUnreadSessionIds: s2.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds: s2.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set([952]),
        focusedSessionId: null,
      });
      expect([...s3.nextUnreadSessionIds].sort()).toEqual([951, 952]);

      // 手动将 952 移出扫光集（如点击停闪），仍为 hardConfirm 但不再进入 nextUnreadSessionIds
      const s4 = reconcileAttentionSnapshot({
        sessions: [
          { ...busyRunning, issueStatus: "review", isTurnRunning: true },
        ],
        previousSnapshot: s3.nextSnapshot,
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set([952]),
        focusedSessionId: null,
      });
      expect(s4.nextSnapshot.get(952)?.category).toBe("confirm");
      expect([...s4.nextUnreadSessionIds]).toEqual([]);

      // 冷启动（prev === undefined）直接携带 pendingPermission -> 触发 newlyHardConfirm 扫光但不进入软待确认
      const coldPerm = reconcileAttentionSnapshot({
        sessions: [
          makeAgentSession({
            sessionId: 954,
            issueStatus: "running",
            status: "running",
            isTurnRunning: true,
            attention: "none",
          }),
        ],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set([954]),
        focusedSessionId: null,
      });
      expect(coldPerm.nextSnapshot.get(954)?.category).toBe("confirm");
      expect([...coldPerm.nextUnreadSessionIds]).toEqual([954]);
      expect([...coldPerm.nextUnreadSoftConfirmSessionIds]).toEqual([]);
    });

    it("reconcileAttentionSnapshot 在硬阻塞会话聚焦时保留 category='confirm' 且不进入 nextUnreadSessionIds", () => {
      const sPerm = makeAgentSession({
        sessionId: 955,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });
      const sExt = makeAgentSession({
        sessionId: 956,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });

      const step1 = reconcileAttentionSnapshot({
        sessions: [sPerm, sExt],
        previousSnapshot: new Map(),
        currentUnreadSessionIds: new Set([955]),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set([955]),
        externalWaitingConfirmSessionIds: new Set([956]),
        focusedSessionId: 955,
      });

      expect(step1.nextSnapshot.get(955)?.category).toBe("confirm");
      expect(step1.nextUnreadSessionIds.has(955)).toBe(false);
      expect(step1.nextSnapshot.get(956)?.category).toBe("confirm");
      expect(step1.nextUnreadSessionIds.has(956)).toBe(true);

      const step2 = reconcileAttentionSnapshot({
        sessions: [sPerm, sExt],
        previousSnapshot: step1.nextSnapshot,
        currentUnreadSessionIds: step1.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          step1.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set([955]),
        externalWaitingConfirmSessionIds: new Set([956]),
        focusedSessionId: 956,
      });

      expect(step2.nextSnapshot.get(956)?.category).toBe("confirm");
      expect(step2.nextUnreadSessionIds.has(956)).toBe(false);
    });

    it("externalSoftConfirmTriggerSessionIds 独立触发软待确认与扫光（省略时不触发）", () => {
      const reviewIdle = makeAgentSession({
        sessionId: 961,
        issueStatus: "review",
        status: "running",
        isTurnRunning: false,
        attention: "none",
      });
      const prevMap = new Map<number, ExecutionSessionSnapshotState>([
        [
          961,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: false,
            issueStatus: "review",
          },
        ],
      ]);

      const withoutExternal = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: null,
      });
      expect(withoutExternal.nextSnapshot.get(961)?.category).toBe("running");
      expect(withoutExternal.nextUnreadSoftConfirmSessionIds.has(961)).toBe(
        false,
      );
      expect(withoutExternal.nextUnreadSessionIds.has(961)).toBe(false);

      const withExternal = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: prevMap,
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        externalSoftConfirmTriggerSessionIds: new Set([961]),
        focusedSessionId: null,
      });
      expect(withExternal.nextSnapshot.get(961)?.category).toBe("confirm");
      expect(withExternal.nextUnreadSoftConfirmSessionIds.has(961)).toBe(true);
      expect(withExternal.nextUnreadSessionIds.has(961)).toBe(true);
    });

    it("isWindowFocused 默认 true 抑制聚焦卡，失焦触发后窗口重新 focus 不清除未读，切走切回才清零", () => {
      const running = makeAgentSession({
        sessionId: 962,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        attention: "none",
      });
      const reviewIdle = {
        ...running,
        issueStatus: "review" as const,
        isTurnRunning: false,
      };
      const prevRunning = new Map<number, ExecutionSessionSnapshotState>([
        [
          962,
          {
            category: "running",
            attention: "none",
            externalWaiting: false,
            pendingPermission: false,
            isTurnActivelyRunning: true,
            issueStatus: "running",
          },
        ],
      ]);

      // 默认 isWindowFocused=true：已聚焦不触发新未读
      const defaultFocused = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: prevRunning,
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 962,
      });
      expect(defaultFocused.nextUnreadSoftConfirmSessionIds.has(962)).toBe(
        false,
      );
      expect(defaultFocused.nextUnreadSessionIds.has(962)).toBe(false);

      // isWindowFocused=false：即使已选中仍触发软待确认与扫光
      const blurred = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: prevRunning,
        currentUnreadSessionIds: new Set(),
        currentUnreadSoftConfirmSessionIds: new Set(),
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 962,
        previousFocusedSessionId: 962,
        isWindowFocused: false,
      });
      expect(blurred.nextUnreadSoftConfirmSessionIds.has(962)).toBe(true);
      expect(blurred.nextUnreadSessionIds.has(962)).toBe(true);

      // 窗口重新 focus 但 previousFocusedSessionId === 962（未切卡/未点击）：保留软未读与扫光
      const refocusedSameCard = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: blurred.nextSnapshot,
        currentUnreadSessionIds: blurred.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          blurred.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 962,
        previousFocusedSessionId: 962,
        isWindowFocused: true,
      });
      expect(refocusedSameCard.nextUnreadSoftConfirmSessionIds.has(962)).toBe(
        true,
      );
      expect(refocusedSameCard.nextUnreadSessionIds.has(962)).toBe(true);

      // 切走再切回（previousFocusedSessionId !== 962）：清零软未读与扫光
      const switchedBack = reconcileAttentionSnapshot({
        sessions: [reviewIdle],
        previousSnapshot: refocusedSameCard.nextSnapshot,
        currentUnreadSessionIds: refocusedSameCard.nextUnreadSessionIds,
        currentUnreadSoftConfirmSessionIds:
          refocusedSameCard.nextUnreadSoftConfirmSessionIds,
        pendingPermissionSessionIds: new Set(),
        focusedSessionId: 962,
        previousFocusedSessionId: 999,
        isWindowFocused: true,
      });
      expect(switchedBack.nextUnreadSoftConfirmSessionIds.has(962)).toBe(false);
      expect(switchedBack.nextUnreadSessionIds.has(962)).toBe(false);
    });
  });
});
