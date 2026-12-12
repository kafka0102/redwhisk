import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeCommand } from "../../shared/commands/command-client";
import { startAgentSession } from "./issue-commands";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("startAgentSession multi-session contract", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("passes multi-session optional fields in startAgentSession", async () => {
    invokeCommandMock.mockResolvedValue({ sessionId: 42, issueId: 10 });

    await startAgentSession({
      projectId: 1,
      issueId: 10,
      agentProfileId: 3,
      promptSnapshot: "run subagent",
      workspaceMode: "worktree",
      sessionKind: "subagent",
      parentSessionId: 11,
      workflowRunNodeId: "node-review",
      reuseExistingWorktree: true,
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("start_agent_session", {
      input: {
        projectId: 1,
        issueId: 10,
        agentProfileId: 3,
        promptSnapshot: "run subagent",
        workspaceMode: "worktree",
        sessionKind: "subagent",
        parentSessionId: 11,
        workflowRunNodeId: "node-review",
        reuseExistingWorktree: true,
      },
    });
  });
});
