import { describe, expect, it } from "vitest";

import {
  resolveTuiScrollToBottomOnReturn,
  supportsTuiTurnRunningHook,
  TUI_TURN_HOOK_AGENT_TYPES,
} from "./agent-tui-return-scroll";

describe("agent-tui-return-scroll", () => {
  it("supportsTuiTurnRunningHook 仅对 codex / grok / antigravity 返回 true", () => {
    expect(Array.from(TUI_TURN_HOOK_AGENT_TYPES)).toEqual([
      "codex",
      "grok",
      "antigravity",
    ]);

    expect(supportsTuiTurnRunningHook("codex")).toBe(true);
    expect(supportsTuiTurnRunningHook("grok")).toBe(true);
    expect(supportsTuiTurnRunningHook("antigravity")).toBe(true);

    expect(supportsTuiTurnRunningHook("claude")).toBe(false);
    expect(supportsTuiTurnRunningHook("claude_code")).toBe(false);
    expect(supportsTuiTurnRunningHook("opencode")).toBe(false);
    expect(supportsTuiTurnRunningHook("deepseek")).toBe(false);
  });

  it("非只读、无待确认 attention、进程未退出且有 Hook 或省略 agentType 时按 isTurnRunning 返回（含省略默认值与 review 活跃 turn）", () => {
    expect(resolveTuiScrollToBottomOnReturn({ isTurnRunning: true })).toBe(
      true,
    );
    expect(
      resolveTuiScrollToBottomOnReturn({
        agentType: "codex",
        sessionStatus: "running",
        issueStatus: "review",
        isTurnRunning: true,
        attention: "none",
        isReadOnly: false,
      }),
    ).toBe(true);
    for (const agentType of ["codex", "grok", "antigravity"] as const) {
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          isTurnRunning: true,
        }),
      ).toBe(true);
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          isTurnRunning: false,
        }),
      ).toBe(false);
    }
  });

  it("无 Hook 智能体（claude / claude_code / opencode）running 且非待确认时返回 undefined 以回退序号增量判定", () => {
    for (const agentType of [
      "claude",
      "claude_code",
      "opencode",
      "deepseek",
    ] as const) {
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          issueStatus: "running",
          isTurnRunning: false,
        }),
      ).toBeUndefined();
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          issueStatus: null,
          isTurnRunning: false,
        }),
      ).toBeUndefined();
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          isTurnRunning: false,
        }),
      ).toBeUndefined();
    }
  });

  it("无 Hook 智能体在 issueStatus='review' 或省略 sessionStatus 时返回 false（即使 PTY 输出序号前进也保持视口）", () => {
    for (const agentType of ["claude", "claude_code", "opencode"] as const) {
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          issueStatus: "review",
          isTurnRunning: false,
          attention: "none",
          isReadOnly: false,
        }),
      ).toBe(false);
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          issueStatus: "running",
          isTurnRunning: false,
          attention: "none",
          isReadOnly: false,
        }),
      ).toBe(false);
    }
  });

  it("attention='requested' 时无论有无 Hook 且即使 isTurnRunning=true 仍返回 false", () => {
    expect(
      resolveTuiScrollToBottomOnReturn({
        agentType: "codex",
        sessionStatus: "running",
        isTurnRunning: true,
        attention: "requested",
        isReadOnly: false,
      }),
    ).toBe(false);
    expect(
      resolveTuiScrollToBottomOnReturn({
        agentType: "claude",
        sessionStatus: "running",
        issueStatus: "running",
        isTurnRunning: false,
        attention: "requested",
        isReadOnly: false,
      }),
    ).toBe(false);
  });

  it("isReadOnly=true 时无论有无 Hook 且即使 isTurnRunning=true 仍返回 false", () => {
    expect(
      resolveTuiScrollToBottomOnReturn({
        agentType: "codex",
        sessionStatus: "running",
        isTurnRunning: true,
        attention: "none",
        isReadOnly: true,
      }),
    ).toBe(false);
    expect(
      resolveTuiScrollToBottomOnReturn({
        agentType: "claude",
        sessionStatus: "running",
        issueStatus: "running",
        isTurnRunning: false,
        attention: "none",
        isReadOnly: true,
      }),
    ).toBe(false);
  });

  it("sessionStatus 为 stopped / closed / crashed 时即使 isTurnRunning=true 仍返回 false", () => {
    for (const sessionStatus of ["stopped", "closed", "crashed"] as const) {
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType: "codex",
          sessionStatus,
          isTurnRunning: true,
          attention: "none",
          isReadOnly: false,
        }),
      ).toBe(false);
      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType: "claude",
          sessionStatus,
          issueStatus: "running",
          isTurnRunning: false,
          attention: "none",
          isReadOnly: false,
        }),
      ).toBe(false);
    }
  });
});
