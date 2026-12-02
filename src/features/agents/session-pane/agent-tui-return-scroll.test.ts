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

  it("有 Hook 智能体（codex / grok / antigravity）直接返回 isTurnRunning", () => {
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

      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "stopped",
          isTurnRunning: false,
        }),
      ).toBe(false);
    }
  });

  it("无 Hook 智能体（claude / claude_code / opencode）在 running 态返回 undefined 以回退序号增量判定", () => {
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
          isTurnRunning: false,
        }),
      ).toBeUndefined();

      expect(
        resolveTuiScrollToBottomOnReturn({
          agentType,
          sessionStatus: "running",
          isTurnRunning: true,
        }),
      ).toBeUndefined();
    }
  });

  it("无 Hook 智能体在非存活态（stopped / closed / crashed / undefined）返回 false", () => {
    for (const agentType of ["claude", "claude_code", "opencode"] as const) {
      for (const sessionStatus of [
        "stopped",
        "closed",
        "crashed",
        undefined,
      ] as const) {
        expect(
          resolveTuiScrollToBottomOnReturn({
            agentType,
            sessionStatus,
            isTurnRunning: true,
          }),
        ).toBe(false);
      }
    }
  });
});
