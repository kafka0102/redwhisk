import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../shared/commands/command-client";
import {
  closeProjectTerminals,
  startProjectTerminal,
} from "./project-terminal-commands";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("project-terminal-commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls close_project_terminals with { input: { projectId } }", async () => {
    invokeCommandMock.mockResolvedValueOnce({ closedConfigIds: [11, 22] });

    const result = await closeProjectTerminals({ projectId: 7 });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("close_project_terminals", {
      input: { projectId: 7 },
    });
    expect(result).toEqual({ closedConfigIds: [11, 22] });
  });

  it("calls start_project_terminal with { input: { projectId, configId } }", async () => {
    const terminal = {
      configId: 11,
      sessionId: -5,
      name: "terminal-1",
      workingDir: "/tmp/redwhisk",
      launchCommand: "/bin/zsh",
    };
    invokeCommandMock.mockResolvedValueOnce({ terminal });

    const result = await startProjectTerminal({ projectId: 7, configId: 11 });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("start_project_terminal", {
      input: { projectId: 7, configId: 11 },
    });
    expect(result).toEqual({ terminal });
  });
});
