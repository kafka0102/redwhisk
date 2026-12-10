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
});
