import { describe, expect, it } from "vitest";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  countSessionsByStatusTab,
  filterSessionsByProjectScope,
  filterSessionsForTab,
  getSingleWindowSessionStatusTab,
} from "./single-window-session-grouping";

describe("single-window-session-grouping", () => {
  it("按三态规则统计 All 与单项目计数并排除 backlog issue", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 1,
        projectId: 10,
        issueId: 101,
        issueStatus: "running",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 2,
        projectId: 10,
        issueId: null,
        issueStatus: null,
        status: "running",
      }),
      makeAgentSession({
        sessionId: 3,
        projectId: 10,
        issueId: 102,
        issueStatus: "review",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 4,
        projectId: 10,
        issueId: null,
        issueStatus: null,
        status: "closed",
      }),
      makeAgentSession({
        sessionId: 5,
        projectId: 10,
        issueId: 103,
        issueStatus: "backlog",
        status: "stopped",
      }),
      makeAgentSession({
        sessionId: 6,
        projectId: 20,
        issueId: 201,
        issueStatus: "completed",
        status: "closed",
      }),
    ];

    expect(countSessionsByStatusTab(sessions, "all")).toEqual({
      running: 2,
      review: 1,
      completed: 2,
    });
    expect(countSessionsByStatusTab(sessions, 10)).toEqual({
      running: 2,
      review: 1,
      completed: 1,
    });
    expect(countSessionsByStatusTab(sessions, 20)).toEqual({
      running: 0,
      review: 0,
      completed: 1,
    });
    expect(
      filterSessionsByProjectScope(sessions, 10).map((s) => s.sessionId),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(
      filterSessionsByProjectScope(sessions, "all").map((s) => s.sessionId),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      filterSessionsForTab(sessions, "all", "running").map((s) => s.sessionId),
    ).toEqual([1, 2]);
    expect(
      filterSessionsForTab(sessions, "all", "review").map((s) => s.sessionId),
    ).toEqual([3]);
    expect(
      filterSessionsForTab(sessions, "all", "completed").map(
        (s) => s.sessionId,
      ),
    ).toEqual([4, 6]);
    expect(
      filterSessionsForTab(sessions, 10, "completed").map((s) => s.sessionId),
    ).toEqual([4]);
  });

  it("关联 Issue 完整映射 running / review / completed / backlog 以及 issueStatus 缺失回退", () => {
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 1,
          issueStatus: "running",
          status: "stopped",
        }),
      ),
    ).toBe("running");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 2,
          issueStatus: "review",
          status: "closed",
        }),
      ),
    ).toBe("review");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 3,
          issueStatus: "completed",
          status: "running",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 4,
          issueStatus: "backlog",
          status: "running",
        }),
      ),
    ).toBeNull();

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 5,
          issueStatus: null,
          status: "running",
        }),
      ),
    ).toBe("running");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 6,
          issueStatus: null,
          status: "closed",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 7,
          issueStatus: null,
          status: "crashed",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 8,
          issueStatus: null,
          status: "stopped",
        }),
      ),
    ).toBe("completed");
  });

  it("独立 Session 按运行状态归入 running 或 completed", () => {
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: null,
          issueStatus: null,
          status: "running",
        }),
      ),
    ).toBe("running");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: null,
          issueStatus: null,
          status: "closed",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: null,
          issueStatus: null,
          status: "crashed",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: null,
          issueStatus: null,
          status: "stopped",
        }),
      ),
    ).toBe("completed");
  });
});
