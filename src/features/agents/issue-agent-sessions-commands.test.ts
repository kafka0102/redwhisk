import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeCommand } from "../../shared/commands/command-client";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  listAgentSessions,
  listIssueAgentSessions,
  type ListIssueAgentSessionsResponse,
} from "./agent-session-commands";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("issue agent session commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls list_issue_agent_sessions with required fields and optional flags", async () => {
    const mockResponse: ListIssueAgentSessionsResponse = {
      sessions: [
        makeAgentSession({
          sessionId: 11,
          sessionKind: "workflow_node",
          parentSessionId: null,
          workflowRunNodeId: "node-build",
        }),
        makeAgentSession({
          sessionId: 12,
          sessionKind: "subagent",
          parentSessionId: 11,
          workflowRunNodeId: null,
        }),
      ],
      sharedWorktree: {
        workspacePath: "/tmp/wt-10",
        workspaceBranch: "issue-10",
        targetBranch: "main",
        worktreeOwner: "redwhisk",
        refCount: 2,
        status: "active",
        activeSessionIds: [11, 12],
      },
    };
    invokeCommandMock.mockResolvedValue(mockResponse);

    const defaultResult = await listIssueAgentSessions({
      projectId: 1,
      issueId: 10,
    });
    expect(defaultResult).toEqual(mockResponse);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "list_issue_agent_sessions",
      {
        input: {
          projectId: 1,
          issueId: 10,
        },
      },
    );

    await listIssueAgentSessions({
      projectId: 1,
      issueId: 10,
      includeClosed: false,
      includeDeleted: true,
    });
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "list_issue_agent_sessions",
      {
        input: {
          projectId: 1,
          issueId: 10,
          includeClosed: false,
          includeDeleted: true,
        },
      },
    );
  });

  it("preserves list_agent_sessions invocation with multi-session item fields", async () => {
    const legacyResponse = {
      sessions: [
        makeAgentSession({
          sessionId: 21,
          sessionKind: "subagent",
          parentSessionId: 20,
          workflowRunNodeId: null,
        }),
      ],
    };
    invokeCommandMock.mockResolvedValue(legacyResponse);

    const result = await listAgentSessions(1, { status: "running" });
    expect(result).toEqual(legacyResponse);
    expect(invokeCommandMock).toHaveBeenCalledWith("list_agent_sessions", {
      projectId: 1,
      status: "running",
    });
  });
});
