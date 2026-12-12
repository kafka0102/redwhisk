import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import { listAgentProfileModels } from "./standalone-agent-session-commands";

describe("standalone-agent-session-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("listAgentProfileModels supports null or omitted projectId for global profiles", async () => {
    const mockResult = {
      models: [],
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: true,
      },
    };
    invokeCommandMock.mockResolvedValue(mockResult);

    await expect(
      listAgentProfileModels({
        projectId: null,
        agentProfileId: 12,
        forceRefresh: true,
      }),
    ).resolves.toEqual(mockResult);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "list_agent_profile_models",
      {
        input: {
          projectId: null,
          agentProfileId: 12,
          forceRefresh: true,
        },
      },
    );

    await expect(
      listAgentProfileModels({
        agentProfileId: 12,
      }),
    ).resolves.toEqual(mockResult);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "list_agent_profile_models",
      {
        input: {
          agentProfileId: 12,
        },
      },
    );
  });
});
