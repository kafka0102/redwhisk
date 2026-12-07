import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  completeStandaloneAgentSession,
  detectStandaloneAgentCommitCompletion,
} from "./standalone-session-complete-commands";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe("standalone-session-complete-commands", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("calls complete_standalone_agent_session with wrapped input", async () => {
    const expected = {
      action: "completed",
      sessionId: 42,
      message: "ok",
      mergeBlockReason: null,
      targetBranch: "main",
      workspaceBranch: null,
      workspacePath: null,
      actualPath: null,
      drifted: false,
      headBefore: null,
      archiveLogPath: "/tmp/archive.log",
      worktreeCleaned: false,
      ignoreDirty: true,
    };
    invokeMock.mockResolvedValue(expected);

    const input = {
      projectId: 1,
      sessionId: 42,
      dirtyDecision: "skip" as const,
      ignoreDirty: true,
    };
    await expect(completeStandaloneAgentSession(input)).resolves.toEqual(
      expected,
    );
    expect(invokeMock).toHaveBeenCalledWith(
      "complete_standalone_agent_session",
      { input },
    );
  });

  it("calls detect_standalone_agent_commit_completion with wrapped input", async () => {
    const expected = {
      outcome: "commit_detected",
      head: "abcdef123",
      message: "detected",
    };
    invokeMock.mockResolvedValue(expected);

    const input = {
      projectId: 1,
      sessionId: 42,
      headBefore: "111111",
      actualPath: "/tmp/wt",
    };
    await expect(detectStandaloneAgentCommitCompletion(input)).resolves.toEqual(
      expected,
    );
    expect(invokeMock).toHaveBeenCalledWith(
      "detect_standalone_agent_commit_completion",
      { input },
    );
  });
});
