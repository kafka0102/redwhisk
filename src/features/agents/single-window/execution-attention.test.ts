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
            wasTurnRunning: true,
            category: "running",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          302,
          {
            wasTurnRunning: true,
            category: "running",
            attention: "none",
            externalWaiting: false,
          },
        ],
        [
          303,
          {
            wasTurnRunning: false,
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
            wasTurnRunning: false,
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
            wasTurnRunning: false,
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
  });
});
