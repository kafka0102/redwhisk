import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import { getLastUsedAgentLaunch } from "./agent-launch-preference-commands";

describe("agent-launch-preference-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls get_last_used_agent_launch and returns remembered preference", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      agentProfileId: 12,
      modelId: "gpt-5.5",
    });

    const result = await getLastUsedAgentLaunch();

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_last_used_agent_launch",
    );
    expect(result).toEqual({
      agentProfileId: 12,
      modelId: "gpt-5.5",
    });
  });

  it("returns null fields when backend has no remembered launch preference", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      agentProfileId: null,
      modelId: null,
    });

    const result = await getLastUsedAgentLaunch();

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_last_used_agent_launch",
    );
    expect(result).toEqual({
      agentProfileId: null,
      modelId: null,
    });
  });
});
