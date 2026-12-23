import { describe, expect, it } from "vitest";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  isExecutionCardConfirmStatus,
  resolveExecutionCardViewModel,
  resolveExecutionKind,
} from "./execution-card-model";

describe("resolveExecutionCardViewModel", () => {
  it("resolves explicit team mode with stageLabel, non-main full worktree, and activeMemberAgentType icon", () => {
    const viewModel = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 101,
        projectId: 1,
        projectName: "fallback-proj",
        issueId: 12,
        issueNumber: 516,
        issueTitle: "实现执行工作台三行卡片对齐",
        issueStatus: "running",
        agentType: "claude",
        agentProfileName: "Claude Opus",
        startupModel: "claude-opus-4-6",
        sessionKind: "workflow_node",
        status: "running",
        isTurnRunning: true,
        workspaceMode: "worktree",
        workspaceBranch:
          "feat/very-long-worktree-branch-name-for-team-execution",
      }),
      projectName: "RedWhisk",
      executionMeta: {
        kind: "team",
        stageLabel: "评审中",
        teamName: "核心研发小队",
        activeMemberAgentType: "codex",
      },
    });

    expect(viewModel.kind).toBe("team");
    expect(viewModel.projectName).toBe("RedWhisk");
    expect(viewModel.title).toBe("实现执行工作台三行卡片对齐");
    expect(viewModel.statusTone).toBe("running");
    expect(viewModel.issueBadge).toBe("#516");
    expect(viewModel.agentType).toBe("codex");
    expect(viewModel.stageLabel).toBe("评审中");
    expect(viewModel.fullWorktreeBranch).toBe(
      "feat/very-long-worktree-branch-name-for-team-execution",
    );
    expect(viewModel.worktreeLabel).toBe(
      "feat/very-long-worktree-branch-name-for-team-execution",
    );
    expect(viewModel.metaText).toBe(
      "评审中 · feat/very-long-worktree-branch-name-for-team-execution",
    );
    expect(viewModel.metaText).not.toContain("claude-opus-4-6");
    expect(viewModel.metaText).not.toContain("Claude Opus");
  });

  it("suppresses main or empty branch in team mode and falls back to session.agentType when activeMemberAgentType is omitted", () => {
    const mainTeam = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 102,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "主分支小队任务",
        agentType: "claude",
        sessionKind: "standalone",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        workspaceMode: "current_branch",
        originBranch: "main",
        workspaceBranch: "main",
      }),
      executionMeta: {
        kind: "team",
        stageLabel: "已完工",
      },
    });

    expect(mainTeam.kind).toBe("team");
    expect(mainTeam.projectName).toBe("Demo Project");
    expect(mainTeam.agentType).toBe("claude");
    expect(mainTeam.statusTone).toBe("done");
    expect(mainTeam.worktreeLabel).toBeNull();
    expect(mainTeam.fullWorktreeBranch).toBeUndefined();
    expect(mainTeam.metaText).toBe("已完工");
    expect(mainTeam.issueBadge).toBeNull();

    const emptyTeam = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 103,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "无阶段无分支小队",
        agentType: "grok",
        status: "running",
        workspaceMode: "current_branch",
        originBranch: "",
        workspaceBranch: "",
      }),
      executionMeta: {
        kind: "team",
        activeNodeStatus: "waiting_approval",
      },
    });

    expect(emptyTeam.statusTone).toBe("confirm");
    expect(emptyTeam.stageLabel).toBeNull();
    expect(emptyTeam.worktreeLabel).toBeNull();
    expect(emptyTeam.metaText).toBe("");
  });

  it("infers agent kind when executionMeta is omitted for issueId, single_execution, or workflow_node", () => {
    const byIssue = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 201,
        issueId: 42,
        issueNumber: 42,
        issueTitle: "修复登录态",
        issueStatus: "running",
        agentType: "codex",
        sessionKind: "standalone",
        status: "running",
        workspaceMode: "worktree",
        workspaceBranch: "fix/auth-token-refresh",
      }),
      projectName: "RedWhisk",
    });

    const bySingleExec = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 202,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "独立执行任务",
        agentType: "opencode",
        sessionKind: "single_execution",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        workspaceMode: "current_branch",
        originBranch: "main",
        workspaceBranch: "main",
      }),
      projectName: "RedWhisk",
    });

    const byWorkflowNode = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 203,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "工作流节点",
        agentType: "claude",
        sessionKind: "workflow_node",
        status: "running",
        attention: "requested",
        workspaceMode: "current_branch",
        originBranch: null,
        workspaceBranch: null,
      }),
      projectName: "RedWhisk",
    });

    expect(byIssue.kind).toBe("agent");
    expect(byIssue.worktreeLabel).toBe("fix/auth-token-refresh");
    expect(byIssue.metaText).toBe("fix/auth-token-refresh");
    expect(byIssue.issueBadge).toBe("#42");

    expect(bySingleExec.kind).toBe("agent");
    expect(bySingleExec.statusTone).toBe("done");
    expect(bySingleExec.worktreeLabel).toBeNull();
    expect(bySingleExec.metaText).toBe("");
    expect(bySingleExec.issueBadge).toBeNull();

    expect(byWorkflowNode.kind).toBe("agent");
    expect(byWorkflowNode.statusTone).toBe("confirm");
  });

  it("infers chat kind for standalone sessions and respects explicit executionMeta kinds agent/chat", () => {
    const inferredChat = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 301,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "随便聊聊架构",
        agentType: "claude",
        sessionKind: "standalone",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        startupModel: "claude-sonnet-4-6",
        workspaceMode: "worktree",
        workspaceBranch: "feat/architecture-notes",
      }),
      projectName: "RedWhisk",
    });

    expect(inferredChat.kind).toBe("chat");
    expect(inferredChat.statusTone).toBe("done");
    expect(inferredChat.worktreeLabel).toBe("feat/architecture-notes");
    expect(inferredChat.metaText).toBe("feat/architecture-notes");
    expect(inferredChat.metaText).not.toContain("claude-sonnet-4-6");
    expect(inferredChat.issueBadge).toBeNull();

    const explicitAgent = resolveExecutionKind(
      makeAgentSession({ issueId: null, sessionKind: "standalone" }),
      { kind: "agent" },
    );
    const explicitChat = resolveExecutionKind(
      makeAgentSession({ issueId: 10, sessionKind: "single_execution" }),
      { kind: "chat" },
    );
    expect(explicitAgent).toBe("agent");
    expect(explicitChat).toBe("chat");
  });

  it("handles backlog/planning fallback tones and pendingPermissionSessionIds", () => {
    const backlogStopped = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 401,
        issueId: 9,
        issueStatus: "backlog",
        status: "stopped",
      }),
    });
    expect(backlogStopped.statusTone).toBe("done");

    const planningRunning = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 402,
        issueId: 10,
        issueStatus: "planning",
        status: "running",
        isTurnRunning: true,
      }),
    });
    expect(planningRunning.statusTone).toBe("running");

    const planningIdle = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 404,
        issueId: 10,
        issueStatus: "planning",
        status: "running",
        isTurnRunning: false,
      }),
    });
    expect(planningIdle.statusTone).toBe("in-progress");

    const planningWaitingPerm = resolveExecutionCardViewModel({
      session: makeAgentSession({
        sessionId: 403,
        issueId: 11,
        issueStatus: "planning",
        status: "running",
      }),
      attentionContext: {
        pendingPermissionSessionIds: new Set([403]),
      },
    });
    expect(planningWaitingPerm.statusTone).toBe("confirm");
  });

  describe("空闲 turn 返回 in-progress 蓝点与小队活跃节点覆盖规则", () => {
    it("关联 running Issue 且 isTurnRunning=false（如停在提问待答）返回 in-progress，isTurnRunning=true 返回 running", () => {
      const idleLinkedSession = makeAgentSession({
        sessionId: 1792,
        number: 136,
        projectId: 2,
        projectName: "itsm-risk",
        issueId: 1714,
        issueNumber: 129,
        issueTitle: "[系统风险] 风险领域与风险类型分类配置管理",
        issueStatus: "running",
        agentProfileId: 12,
        agentProfileName: "Antigravity",
        agentType: "antigravity",
        displayMode: "json",
        status: "running",
        attention: "none",
        isTurnRunning: false,
        sessionKind: "single_execution",
      });

      expect(
        resolveExecutionCardViewModel({ session: idleLinkedSession })
          .statusTone,
      ).toBe("in-progress");

      expect(
        resolveExecutionCardViewModel({
          session: { ...idleLinkedSession, isTurnRunning: true },
        }).statusTone,
      ).toBe("running");
    });

    it("独立会话仅在 isTurnRunning=true 时返回 running，false 或省略字段时返回 in-progress", () => {
      const standaloneBase = makeAgentSession({
        sessionId: 501,
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "独立对话",
        sessionKind: "standalone",
        status: "running",
        attention: "none",
        isTurnRunning: false,
      });

      expect(
        resolveExecutionCardViewModel({ session: standaloneBase }).statusTone,
      ).toBe("in-progress");
      expect(
        resolveExecutionCardViewModel({
          session: { ...standaloneBase, isTurnRunning: true },
        }).statusTone,
      ).toBe("running");

      const legacyStandalone = { ...standaloneBase };
      Reflect.deleteProperty(legacyStandalone, "isTurnRunning");
      expect(
        resolveExecutionCardViewModel({ session: legacyStandalone }).statusTone,
      ).toBe("in-progress");
    });

    it("关联 blocked Issue 且 status=running、isTurnRunning=false 时返回 in-progress", () => {
      const blockedIdle = makeAgentSession({
        sessionId: 502,
        issueId: 52,
        issueStatus: "blocked",
        status: "running",
        attention: "none",
        isTurnRunning: false,
      });

      expect(
        resolveExecutionCardViewModel({ session: blockedIdle }).statusTone,
      ).toBe("in-progress");
    });

    it("小队模式在宿主 session.isTurnRunning=false 时仅 activeNodeStatus 为 running 或 waiting_children 映射为 running", () => {
      const teamHostIdle = makeAgentSession({
        sessionId: 503,
        issueId: 53,
        issueStatus: "running",
        status: "running",
        attention: "none",
        isTurnRunning: false,
        sessionKind: "workflow_node",
      });

      expect(
        resolveExecutionCardViewModel({
          session: teamHostIdle,
          executionMeta: { kind: "team", activeNodeStatus: "running" },
        }).statusTone,
      ).toBe("running");

      expect(
        resolveExecutionCardViewModel({
          session: teamHostIdle,
          executionMeta: { kind: "team", activeNodeStatus: "waiting_children" },
        }).statusTone,
      ).toBe("running");

      expect(
        resolveExecutionCardViewModel({
          session: teamHostIdle,
          executionMeta: { kind: "team", activeNodeStatus: "succeeded" },
        }).statusTone,
      ).toBe("in-progress");

      expect(
        resolveExecutionCardViewModel({
          session: teamHostIdle,
          executionMeta: { kind: "team" },
        }).statusTone,
      ).toBe("in-progress");
    });
  });

  describe("review 会话恢复运行中状态点回归（session 1807）", () => {
    it("review 会话空闲时为 confirm，启动新 turn 恢复运行时切为 running，有未决权限或 attention 时仍为 confirm", () => {
      const reviewBase = makeAgentSession({
        sessionId: 1807,
        number: 139,
        projectId: 2,
        projectName: "itsm-risk",
        issueId: 1775,
        issueNumber: 139,
        issueTitle: "[变更管理] 设计变更管理 MySQL 表结构与服务底座",
        issueStatus: "review",
        status: "running",
        attention: "none",
        isTurnRunning: false,
        sessionKind: "single_execution",
      });

      expect(
        resolveExecutionCardViewModel({ session: reviewBase }).statusTone,
      ).toBe("confirm");

      const reviewTurnRunning = { ...reviewBase, isTurnRunning: true };
      expect(
        resolveExecutionCardViewModel({ session: reviewTurnRunning })
          .statusTone,
      ).toBe("running");

      expect(
        resolveExecutionCardViewModel({
          session: reviewTurnRunning,
          attentionContext: { pendingPermissionSessionIds: new Set([1807]) },
        }).statusTone,
      ).toBe("confirm");

      expect(
        resolveExecutionCardViewModel({
          session: { ...reviewTurnRunning, attention: "requested" },
        }).statusTone,
      ).toBe("confirm");
    });

    it("unreadSoftConfirmSessionIds 传空集时 review 空闲切回 in-progress 蓝点，含 ID 时普通空闲激活为 confirm 橘红点", () => {
      const reviewIdle = makeAgentSession({
        sessionId: 1808,
        projectId: 2,
        issueStatus: "review",
        status: "running",
        attention: "none",
        isTurnRunning: false,
      });
      const plainIdle = makeAgentSession({
        sessionId: 1809,
        projectId: 2,
        issueStatus: "running",
        status: "running",
        attention: "none",
        isTurnRunning: false,
      });

      expect(
        resolveExecutionCardViewModel({
          session: reviewIdle,
          attentionContext: {
            pendingPermissionSessionIds: new Set(),
            unreadSoftConfirmSessionIds: new Set(),
          },
        }).statusTone,
      ).toBe("in-progress");

      expect(
        resolveExecutionCardViewModel({
          session: plainIdle,
          attentionContext: {
            pendingPermissionSessionIds: new Set(),
            unreadSoftConfirmSessionIds: new Set([1809]),
          },
        }).statusTone,
      ).toBe("confirm");
    });
  });
});

describe("isExecutionCardConfirmStatus", () => {
  it("与 resolveExecutionCardViewModel().statusTone === 'confirm' 四态恒等并支持省略默认参数", () => {
    const confirmReview = makeAgentSession({
      sessionId: 1901,
      projectId: 2,
      issueStatus: "review",
      status: "running",
      attention: "none",
      isTurnRunning: false,
    });
    const runningSession = makeAgentSession({
      sessionId: 1902,
      projectId: 2,
      issueStatus: "running",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const inProgressSession = makeAgentSession({
      sessionId: 1903,
      projectId: 2,
      issueStatus: "running",
      status: "running",
      attention: "none",
      isTurnRunning: false,
    });
    const doneSession = makeAgentSession({
      sessionId: 1904,
      projectId: 2,
      issueStatus: null,
      status: "closed",
      attention: "none",
      isTurnRunning: false,
    });

    // 省略 attentionContext 与 executionMeta 默认值
    expect(isExecutionCardConfirmStatus(confirmReview)).toBe(true);
    expect(isExecutionCardConfirmStatus(runningSession)).toBe(false);
    expect(isExecutionCardConfirmStatus(inProgressSession)).toBe(false);
    expect(isExecutionCardConfirmStatus(doneSession)).toBe(false);

    // 显式 attentionContext 与 executionMeta（waiting_approval 覆盖 running 为 confirm）
    expect(
      isExecutionCardConfirmStatus(
        runningSession,
        { pendingPermissionSessionIds: new Set([1902]) },
        undefined,
      ),
    ).toBe(true);
    expect(
      isExecutionCardConfirmStatus(
        runningSession,
        { pendingPermissionSessionIds: new Set() },
        { kind: "team", activeNodeStatus: "waiting_approval" },
      ),
    ).toBe(true);
    expect(
      isExecutionCardConfirmStatus(
        confirmReview,
        {
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set(),
        },
        null,
      ),
    ).toBe(false);
  });
});
