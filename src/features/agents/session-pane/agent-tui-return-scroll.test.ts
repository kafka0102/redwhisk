import { describe, expect, it } from "vitest";

import { resolveTuiScrollToBottomOnReturn } from "./agent-tui-return-scroll";

describe("agent-tui-return-scroll", () => {
  it("非只读、无待确认 attention、进程未退出且 isTurnRunning=true 时返回 true（含省略可选默认值）", () => {
    expect(resolveTuiScrollToBottomOnReturn({ isTurnRunning: true })).toBe(
      true,
    );
    expect(
      resolveTuiScrollToBottomOnReturn({
        sessionStatus: "running",
        isTurnRunning: true,
        attention: "none",
        isReadOnly: false,
      }),
    ).toBe(true);
  });

  it("isTurnRunning=false 时一律返回 false（即使处于 running 且无待确认）", () => {
    expect(
      resolveTuiScrollToBottomOnReturn({
        sessionStatus: "running",
        isTurnRunning: false,
        attention: "none",
        isReadOnly: false,
      }),
    ).toBe(false);
  });

  it("attention='requested' 时即使 isTurnRunning=true 仍返回 false", () => {
    expect(
      resolveTuiScrollToBottomOnReturn({
        sessionStatus: "running",
        isTurnRunning: true,
        attention: "requested",
        isReadOnly: false,
      }),
    ).toBe(false);
  });

  it("isReadOnly=true 时即使 isTurnRunning=true 仍返回 false", () => {
    expect(
      resolveTuiScrollToBottomOnReturn({
        sessionStatus: "running",
        isTurnRunning: true,
        attention: "none",
        isReadOnly: true,
      }),
    ).toBe(false);
  });

  it("sessionStatus 为 stopped / closed / crashed 时即使 isTurnRunning=true 仍返回 false", () => {
    for (const sessionStatus of ["stopped", "closed", "crashed"] as const) {
      expect(
        resolveTuiScrollToBottomOnReturn({
          sessionStatus,
          isTurnRunning: true,
          attention: "none",
          isReadOnly: false,
        }),
      ).toBe(false);
    }
  });
});
