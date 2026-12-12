import { describe, expect, it } from "vitest";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  countSessionsByStatusTab,
  filterSessionsByProjectScope,
  filterSessionsForTab,
  getSingleWindowSessionStatusTab,
  isSessionInProjectScope,
  resolveFallbackStatusTabForScope,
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

  it("按 hiddenProjectIds 仅在 all 视角排除隐藏项目，省略、空集与单项目穿透均不排除", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 11,
        projectId: 10,
        issueId: 101,
        issueStatus: "running",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 12,
        projectId: 20,
        issueId: 201,
        issueStatus: "review",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 13,
        projectId: 20,
        issueId: 202,
        issueStatus: "completed",
        status: "closed",
      }),
    ];
    const hiddenProjectIds = new Set<number>([20]);

    // 省略 hiddenProjectIds 默认不隐藏
    expect(
      filterSessionsByProjectScope(sessions, "all").map((s) => s.sessionId),
    ).toEqual([11, 12, 13]);
    expect(countSessionsByStatusTab(sessions, "all")).toEqual({
      running: 1,
      review: 1,
      completed: 1,
    });
    expect(
      filterSessionsForTab(sessions, "all", "review").map((s) => s.sessionId),
    ).toEqual([12]);

    // 传入空 Set 不隐藏
    const emptyHidden = new Set<number>();
    expect(
      filterSessionsByProjectScope(sessions, "all", emptyHidden).map(
        (s) => s.sessionId,
      ),
    ).toEqual([11, 12, 13]);
    expect(countSessionsByStatusTab(sessions, "all", emptyHidden)).toEqual({
      running: 1,
      review: 1,
      completed: 1,
    });
    expect(
      filterSessionsForTab(sessions, "all", "completed", emptyHidden).map(
        (s) => s.sessionId,
      ),
    ).toEqual([13]);

    // "all" 视角排除 hiddenProjectIds 对应项目
    expect(
      filterSessionsByProjectScope(sessions, "all", hiddenProjectIds).map(
        (s) => s.sessionId,
      ),
    ).toEqual([11]);
    expect(countSessionsByStatusTab(sessions, "all", hiddenProjectIds)).toEqual(
      {
        running: 1,
        review: 0,
        completed: 0,
      },
    );
    expect(
      filterSessionsForTab(sessions, "all", "review", hiddenProjectIds).map(
        (s) => s.sessionId,
      ),
    ).toEqual([]);
    expect(
      filterSessionsForTab(sessions, "all", "running", hiddenProjectIds).map(
        (s) => s.sessionId,
      ),
    ).toEqual([11]);

    // 单项目 scope === hiddenProjectId 时绝不排除
    expect(
      filterSessionsByProjectScope(sessions, 20, hiddenProjectIds).map(
        (s) => s.sessionId,
      ),
    ).toEqual([12, 13]);
    expect(countSessionsByStatusTab(sessions, 20, hiddenProjectIds)).toEqual({
      running: 0,
      review: 1,
      completed: 1,
    });
    expect(
      filterSessionsForTab(sessions, 20, "review", hiddenProjectIds).map(
        (s) => s.sessionId,
      ),
    ).toEqual([12]);
  });

  it("isSessionInProjectScope 区分 all、匹配单项目与跨项目", () => {
    const session = makeAgentSession({ sessionId: 1, projectId: 10 });
    expect(isSessionInProjectScope(session, "all")).toBe(true);
    expect(isSessionInProjectScope(session, 10)).toBe(true);
    expect(isSessionInProjectScope(session, 20)).toBe(false);
  });

  it("resolveFallbackStatusTabForScope 优先保持非空当前 Tab，否则按 running > review > completed 回退并尊重 hiddenProjectIds", () => {
    const sessions = [
      // 项目 10: 同时有 running、review、completed（锁定当前非空时优先保持 currentTab）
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
        issueId: 102,
        issueStatus: "review",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 3,
        projectId: 10,
        issueId: 103,
        issueStatus: "completed",
        status: "closed",
      }),
      // 项目 20: 仅 review 与 completed（无 running，锁定 review 优先于 completed）
      makeAgentSession({
        sessionId: 4,
        projectId: 20,
        issueId: 201,
        issueStatus: "review",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 5,
        projectId: 20,
        issueId: 202,
        issueStatus: "completed",
        status: "closed",
      }),
      // 项目 30: 仅 completed
      makeAgentSession({
        sessionId: 6,
        projectId: 30,
        issueId: 301,
        issueStatus: "completed",
        status: "closed",
      }),
      // 项目 40（隐藏）: 有 running，项目 50 仅有 review
      makeAgentSession({
        sessionId: 7,
        projectId: 40,
        issueId: 401,
        issueStatus: "running",
        status: "running",
      }),
    ];

    // 1. 当前 Tab 非空优先保持（即便更靠前的 running 非空也不跳转）
    expect(resolveFallbackStatusTabForScope(sessions, 10, "completed")).toBe(
      "completed",
    );
    expect(resolveFallbackStatusTabForScope(sessions, 10, "review")).toBe(
      "review",
    );

    // 2. 当前 Tab 为空按 running -> review -> completed 回退
    // 项目 10 删掉 completed 后（造仅有 running + review 的夹具），currentTab="completed" 选 running（非 review）
    const runningAndReview = sessions.filter(
      (session) =>
        session.projectId === 10 && session.issueStatus !== "completed",
    );
    expect(
      resolveFallbackStatusTabForScope(runningAndReview, 10, "completed"),
    ).toBe("running");

    // 项目 20（review + completed）在 currentTab="running" 时回退到 review（非 completed）
    expect(resolveFallbackStatusTabForScope(sessions, 20, "running")).toBe(
      "review",
    );

    // 项目 30（仅 completed）在 currentTab="running" 时回退到 completed
    expect(resolveFallbackStatusTabForScope(sessions, 30, "running")).toBe(
      "completed",
    );

    // 3. 全部为空保持原 currentTab
    expect(resolveFallbackStatusTabForScope(sessions, 999, "review")).toBe(
      "review",
    );
    expect(resolveFallbackStatusTabForScope(sessions, 999, "completed")).toBe(
      "completed",
    );

    // 4. all 视角配合 hiddenProjectIds 排除隐藏项目的 running，使仅剩的项目回退到 review；切进该隐藏项目时仍能选中 running
    const onlyHiddenRunningAndVisibleReview = [
      sessions[3], // project 20 review
      sessions[6], // project 40 running
    ];
    expect(
      resolveFallbackStatusTabForScope(
        onlyHiddenRunningAndVisibleReview,
        "all",
        "running",
        new Set([40]),
      ),
    ).toBe("review");
    expect(
      resolveFallbackStatusTabForScope(
        onlyHiddenRunningAndVisibleReview,
        40,
        "review",
        new Set([40]),
      ),
    ).toBe("running");
  });

  it("显式处理 planning / cancelled / blocked 三类扩展阶段映射", () => {
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 10,
          issueStatus: "planning",
          status: "stopped",
        }),
      ),
    ).toBeNull();
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 11,
          issueStatus: "planning",
          status: "running",
        }),
      ),
    ).toBeNull();

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 12,
          issueStatus: "cancelled",
          status: "closed",
        }),
      ),
    ).toBe("completed");
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 13,
          issueStatus: "cancelled",
          status: "running",
        }),
      ),
    ).toBe("completed");

    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 14,
          issueStatus: "blocked",
          status: "stopped",
        }),
      ),
    ).toBe("completed");
    expect(
      getSingleWindowSessionStatusTab(
        makeAgentSession({
          issueId: 15,
          issueStatus: "blocked",
          status: "running",
        }),
      ),
    ).toBe("running");
  });
});
