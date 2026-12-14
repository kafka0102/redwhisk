import { describe, expect, it } from "vitest";

import { buildSessionTopbarMenuItems } from "./session-topbar-menu-model";

const labels = {
  completeStandalone: "完成",
  renameSession: "修改会话名称",
  deleteSession: "删除",
};

describe("buildSessionTopbarMenuItems", () => {
  it("关联 Issue running 态含流转选项时，按 switchModeLabel 有无插入分隔线", () => {
    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "running",
        transitionMenuOptions: [
          { action: "review", label: "待验收" },
          { action: "done", label: "已完成" },
        ],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "transition", action: "review", label: "待验收" },
      { kind: "transition", action: "done", label: "已完成" },
      { kind: "separator", id: "sep-switch" },
      { kind: "switch-display-mode", label: "切换到 TUI" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "running",
        transitionMenuOptions: [{ action: "done", label: "已完成" }],
        switchModeLabel: null,
        labels,
      }),
    ).toEqual([
      { kind: "transition", action: "done", label: "已完成" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);
  });

  it("关联 Issue running 态但 transitionMenuOptions 为空时，不生成前置冗余分隔线", () => {
    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "running",
        transitionMenuOptions: [],
        switchModeLabel: "切换到消息",
        labels,
      }),
    ).toEqual([
      { kind: "switch-display-mode", label: "切换到消息" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "running",
        transitionMenuOptions: [],
        switchModeLabel: null,
        labels,
      }),
    ).toEqual([{ kind: "delete", label: "删除" }]);
  });

  it("关联 Issue review / completed / null 态输出精确匹配规范", () => {
    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "running",
        transitionMenuOptions: [
          { action: "backlog", label: "待办" },
          { action: "review", label: "待验收" },
          { action: "done", label: "已完成" },
        ],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "transition", action: "backlog", label: "待办" },
      { kind: "transition", action: "review", label: "待验收" },
      { kind: "transition", action: "done", label: "已完成" },
      { kind: "separator", id: "sep-switch" },
      { kind: "switch-display-mode", label: "切换到 TUI" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "review",
        transitionMenuOptions: [{ action: "backlog", label: "待办" }],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "transition", action: "backlog", label: "待办" },
      { kind: "separator", id: "sep-switch" },
      { kind: "switch-display-mode", label: "切换到 TUI" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "review",
        transitionMenuOptions: [{ action: "backlog", label: "待办" }],
        switchModeLabel: null,
        labels,
      }),
    ).toEqual([
      { kind: "transition", action: "backlog", label: "待办" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "review",
        transitionMenuOptions: [],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "switch-display-mode", label: "切换到 TUI" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "review",
        transitionMenuOptions: [],
        switchModeLabel: null,
        labels,
      }),
    ).toEqual([{ kind: "delete", label: "删除" }]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: "completed",
        transitionMenuOptions: [],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([{ kind: "delete", label: "删除" }]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([]);
  });

  it("独立 Session 进行中与已完成归档态覆盖 switchModeLabel true/false", () => {
    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: true,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "complete-standalone", label: "完成" },
      { kind: "rename-standalone", label: "修改会话名称" },
      { kind: "separator", id: "sep-switch" },
      { kind: "switch-display-mode", label: "切换到 TUI" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: true,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: null,
        labels,
      }),
    ).toEqual([
      { kind: "complete-standalone", label: "完成" },
      { kind: "rename-standalone", label: "修改会话名称" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: true,
        isCompletedStandalone: true,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: "切换到 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "rename-standalone", label: "修改会话名称" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);
  });

  it("canPromoteToWorkflow=true 时生成 promote-to-workflow，false 或省略或 team 形态时不生成", () => {
    const agentWithoutPromote = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [{ action: "review", label: "待验收" }],
      switchModeLabel: null,
      executionKind: "agent",
      canPromoteToWorkflow: false,
      labels,
    });
    expect(
      agentWithoutPromote.some((item) => item.kind === "promote-to-workflow"),
    ).toBe(false);

    const agentWithPromote = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [{ action: "review", label: "待验收" }],
      switchModeLabel: null,
      executionKind: "agent",
      canPromoteToWorkflow: true,
      labels: {
        ...labels,
        promoteToWorkflow: "升级为小队工作流…",
      },
    });
    expect(agentWithPromote).toContainEqual({
      kind: "promote-to-workflow",
      label: "升级为小队工作流…",
    });

    const teamWithPromoteFlag = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [{ action: "review", label: "待验收" }],
      switchModeLabel: null,
      executionKind: "team",
      canPromoteToWorkflow: true,
      labels,
    });
    expect(
      teamWithPromoteFlag.some((item) => item.kind === "promote-to-workflow"),
    ).toBe(false);

    const standaloneCompletedPromote = buildSessionTopbarMenuItems({
      isStandaloneSession: true,
      isCompletedStandalone: true,
      transitionPhase: null,
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "chat",
      canPromoteToWorkflow: true,
      labels: {
        ...labels,
        promoteToWorkflow: "转为工作流…",
      },
    });
    expect(standaloneCompletedPromote[0]).toEqual({
      kind: "promote-to-workflow",
      label: "转为工作流…",
    });
  });

  it("hasViewIssue=true、team 门禁等待态与 activeMemberTabSwitchLabel 条件项按预期生效", () => {
    const teamWaitingItems = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [{ action: "review", label: "移至待验收" }],
      switchModeLabel: null,
      executionKind: "team",
      hasWaitingApprovalGate: true,
      hasViewIssue: true,
      activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
      labels: {
        ...labels,
        viewIssue: "查看 Issue 详情",
        rerunUpstream: "退回上游…",
      },
    });

    expect(teamWaitingItems).toEqual([
      { kind: "toggle-active-tab-display-mode", label: "当前 Tab 切换 TUI" },
      { kind: "separator", id: "sep-active-tab" },
      { kind: "rerun-upstream", label: "退回上游…" },
      { kind: "transition", action: "review", label: "移至待验收" },
      { kind: "separator", id: "sep-view-issue" },
      { kind: "view-issue", label: "查看 Issue 详情" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    const teamWithoutGate = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [{ action: "review", label: "移至待验收" }],
      switchModeLabel: null,
      executionKind: "team",
      hasWaitingApprovalGate: false,
      canRerunUpstream: true,
      hasViewIssue: false,
      labels,
    });
    expect(
      teamWithoutGate.some(
        (item) => item.kind === "rerun-upstream" || item.kind === "view-issue",
      ),
    ).toBe(false);

    const teamRerunDisabled = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "team",
      hasWaitingApprovalGate: true,
      canRerunUpstream: false,
      labels,
    });
    expect(
      teamRerunDisabled.some((item) => item.kind === "rerun-upstream"),
    ).toBe(false);

    const completedWithIssue = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "completed",
      transitionMenuOptions: [],
      switchModeLabel: null,
      hasViewIssue: true,
      labels: {
        ...labels,
        viewIssue: "查看 Issue 详情",
      },
    });
    expect(completedWithIssue).toEqual([
      { kind: "view-issue", label: "查看 Issue 详情" },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: "删除" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: null,
        executionKind: "team",
        hasWaitingApprovalGate: true,
        canRerunUpstream: true,
        hasViewIssue: true,
        activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
        labels: {
          ...labels,
          viewIssue: "查看 Issue 详情",
          rerunUpstream: "退回上游…",
        },
      }),
    ).toEqual([
      { kind: "toggle-active-tab-display-mode", label: "当前 Tab 切换 TUI" },
      { kind: "separator", id: "sep-active-tab" },
      { kind: "rerun-upstream", label: "退回上游…" },
      { kind: "view-issue", label: "查看 Issue 详情" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: null,
        executionKind: "agent",
        hasWaitingApprovalGate: false,
        canPromoteToWorkflow: true,
        activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
        labels: {
          ...labels,
          promoteToWorkflow: "升级为小队工作流…",
        },
      }),
    ).toEqual([
      { kind: "toggle-active-tab-display-mode", label: "当前 Tab 切换 TUI" },
      { kind: "separator", id: "sep-active-tab" },
      { kind: "promote-to-workflow", label: "升级为小队工作流…" },
    ]);

    expect(
      buildSessionTopbarMenuItems({
        isStandaloneSession: false,
        isCompletedStandalone: false,
        transitionPhase: null,
        transitionMenuOptions: [],
        switchModeLabel: null,
        activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
        labels,
      }),
    ).toEqual([
      { kind: "toggle-active-tab-display-mode", label: "当前 Tab 切换 TUI" },
    ]);
  });

  it("省略可选 labels.promoteToWorkflow / viewIssue / rerunUpstream 时回退默认中文文案", () => {
    const agentDefaults = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "agent",
      canPromoteToWorkflow: true,
      hasViewIssue: true,
      labels,
    });
    expect(agentDefaults).toContainEqual({
      kind: "promote-to-workflow",
      label: "升级为小队工作流…",
    });
    expect(agentDefaults).toContainEqual({
      kind: "view-issue",
      label: "查看 Issue 详情",
    });

    const chatDefaults = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "chat",
      canPromoteToWorkflow: true,
      labels,
    });
    expect(chatDefaults).toContainEqual({
      kind: "promote-to-workflow",
      label: "转为工作流…",
    });

    const standaloneDefaults = buildSessionTopbarMenuItems({
      isStandaloneSession: true,
      isCompletedStandalone: false,
      transitionPhase: null,
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "agent",
      canPromoteToWorkflow: true,
      labels,
    });
    expect(standaloneDefaults).toContainEqual({
      kind: "promote-to-workflow",
      label: "转为工作流…",
    });

    const teamGateDefaults = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "team",
      hasWaitingApprovalGate: true,
      canRerunUpstream: true,
      hasViewIssue: true,
      labels,
    });
    expect(teamGateDefaults).toContainEqual({
      kind: "rerun-upstream",
      label: "退回上游…",
    });
    expect(teamGateDefaults).toContainEqual({
      kind: "view-issue",
      label: "查看 Issue 详情",
    });

    const reviewRerun = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "review",
      transitionMenuOptions: [],
      switchModeLabel: null,
      canRerunReviewWorkflow: true,
      labels,
    });
    expect(reviewRerun).toContainEqual({
      kind: "rerun-review-workflow",
      label: "退回节点重跑…",
    });
    const completedNoRerun = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "completed",
      transitionMenuOptions: [],
      switchModeLabel: null,
      canRerunReviewWorkflow: true,
      labels,
    });
    expect(
      completedNoRerun.some((i) => i.kind === "rerun-review-workflow"),
    ).toBe(false);
    const defaultNoRerun = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "review",
      transitionMenuOptions: [],
      switchModeLabel: null,
      labels,
    });
    expect(defaultNoRerun.some((i) => i.kind === "rerun-review-workflow")).toBe(
      false,
    );
  });
});
