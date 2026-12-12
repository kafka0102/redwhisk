import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  discoverLocalAgentClis,
  getAgentProfileDeleteImpact,
} from "./studio-agent-commands";

describe("studio-agent-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls discover_local_agent_clis and returns probe statuses and unconfigured CLIs", async () => {
    const payload = {
      profileStatuses: [
        {
          profileId: 1,
          available: true,
          version: "codex-cli 0.2.0",
          errorMessage: null,
        },
      ],
      unconfiguredClis: [
        {
          agentType: "claude",
          displayName: "Claude Code",
          command: "/usr/local/bin/claude",
          version: "2.1.0 (Claude Code)",
        },
      ],
    };
    invokeCommandMock.mockResolvedValueOnce(payload);

    const result = await discoverLocalAgentClis();

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("discover_local_agent_clis");
    expect(result).toEqual(payload);
  });

  it("calls get_agent_profile_delete_impact with input and propagates errors", async () => {
    const impact = {
      profileId: 7,
      isLastProfile: false,
      activeSessionCount: 2,
      teamMemberRefs: [],
    };
    invokeCommandMock.mockResolvedValueOnce(impact);

    const result = await getAgentProfileDeleteImpact({ id: 7 });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_agent_profile_delete_impact",
      { input: { id: 7 } },
    );
    expect(result).toEqual(impact);

    invokeCommandMock.mockRejectedValueOnce({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      message: "Agent profile was not found.",
      reason: "profileNotFound",
    });

    await expect(
      getAgentProfileDeleteImpact({ id: 999 }),
    ).rejects.toMatchObject({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      reason: "profileNotFound",
    });
  });
});
