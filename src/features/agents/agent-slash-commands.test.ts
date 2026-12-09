import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  listAgentSlashCommands,
  type ListAgentSlashCommandsResponse,
} from "./agent-slash-commands";

describe("agent-slash-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("listAgentSlashCommands invokes list_agent_slash_commands with session context", async () => {
    const response: ListAgentSlashCommandsResponse = {
      commands: [
        {
          name: "compact",
          description: "Compact conversation context",
          inputHint: null,
          source: "built_in",
        },
        {
          name: "review",
          description: "Review uncommitted changes or custom target",
          inputHint: "[instructions]",
          source: "built_in",
        },
      ],
      availability: "ready",
    };
    invokeCommandMock.mockResolvedValueOnce(response);

    const result = await listAgentSlashCommands({
      projectId: 3,
      sessionId: 42,
      workspacePath: "/repo/.worktrees/wt-1",
    });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_slash_commands",
      {
        input: {
          projectId: 3,
          sessionId: 42,
          workspacePath: "/repo/.worktrees/wt-1",
        },
      },
    );
    expect(result).toEqual(response);
  });

  it("listAgentSlashCommands forwards draft agentProfileId and pending availability", async () => {
    const response: ListAgentSlashCommandsResponse = {
      commands: [],
      availability: "pending_connection",
    };
    invokeCommandMock.mockResolvedValueOnce(response);

    const result = await listAgentSlashCommands({
      projectId: 5,
      agentProfileId: 9,
    });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_slash_commands",
      {
        input: {
          projectId: 5,
          agentProfileId: 9,
        },
      },
    );
    expect(result).toEqual(response);
  });
});
