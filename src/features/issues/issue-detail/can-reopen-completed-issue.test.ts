import { describe, expect, it } from "vitest";

import { canReopenCompletedIssue } from "./can-reopen-completed-issue";

describe("canReopenCompletedIssue", () => {
  it.each([
    ["antigravity", "json"],
    ["antigravity", "tui"],
    ["codex", "json"],
    ["codex", "tui"],
    ["claude", "tui"],
    ["opencode", "tui"],
    ["grok", "tui"],
    ["deepseek", "json"],
  ] as const)(
    "allows reopening completed %s %s sessions with provider session id",
    (agentType, displayMode) => {
      expect(
        canReopenCompletedIssue({
          status: "completed",
          linkedSessionId: 42,
          linkedSessionDisplayMode: displayMode,
          linkedSessionProviderSessionId: "session-uuid-1",
          linkedSessionAgentType: agentType,
        }),
      ).toBe(true);
    },
  );

  it("rejects reopening completed deepseek tui sessions", () => {
    expect(
      canReopenCompletedIssue({
        status: "completed",
        linkedSessionId: 42,
        linkedSessionDisplayMode: "tui",
        linkedSessionProviderSessionId: "session-uuid-1",
        linkedSessionAgentType: "deepseek",
      }),
    ).toBe(false);
  });

  it("rejects reopening when provider session id, linked session, or completed status is missing", () => {
    expect(
      canReopenCompletedIssue({
        status: "completed",
        linkedSessionId: 42,
        linkedSessionDisplayMode: "json",
        linkedSessionProviderSessionId: "   ",
        linkedSessionAgentType: "antigravity",
      }),
    ).toBe(false);

    expect(
      canReopenCompletedIssue({
        status: "completed",
        linkedSessionId: null,
        linkedSessionDisplayMode: "json",
        linkedSessionProviderSessionId: "session-uuid-1",
        linkedSessionAgentType: "antigravity",
      }),
    ).toBe(false);

    expect(
      canReopenCompletedIssue({
        status: "review",
        linkedSessionId: 42,
        linkedSessionDisplayMode: "json",
        linkedSessionProviderSessionId: "session-uuid-1",
        linkedSessionAgentType: "antigravity",
      }),
    ).toBe(false);
  });
});
