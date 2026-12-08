import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeCommandMock, getLastUsedAgentLaunchMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  getLastUsedAgentLaunchMock: vi.fn(),
}));

vi.mock("../commands/command-client", () => ({
  invokeCommand: invokeCommandMock,
}));

vi.mock("../commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: getLastUsedAgentLaunchMock,
}));

import { launchStandaloneSessionWithLastUsedAgent } from "./auto-launch-standalone-session";

function makeProfile(
  overrides: Partial<{
    id: number;
    name: string;
    agentType: "codex" | "claude" | "opencode" | "deepseek";
    scope: "project" | "global";
    projectId: number | null;
    displayMode: "json" | "tui";
    enabled: boolean;
    displayOrder: number;
  }> = {},
) {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex" as const,
    scope: "global" as const,
    projectId: null,
    displayMode: "json" as const,
    enabled: true,
    displayOrder: 1,
    ...overrides,
  };
}

describe("launchStandaloneSessionWithLastUsedAgent", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    getLastUsedAgentLaunchMock.mockReset();
  });

  it("launches JSON session with remembered agent and model, defaults workspaceMode to current_branch, then sends initialPrompt", async () => {
    getLastUsedAgentLaunchMock.mockResolvedValue({
      agentProfileId: 10,
      modelId: "gpt-5.4",
    });

    invokeCommandMock.mockImplementation(
      async (command: string, args: unknown) => {
        if (command === "list_agent_profiles") {
          const input = (args as { input: { scope: string } }).input;
          if (input.scope === "project") {
            return {
              profiles: [
                makeProfile({
                  id: 10,
                  scope: "project",
                  projectId: 7,
                  displayOrder: 2,
                }),
              ],
            };
          }
          return {
            profiles: [
              makeProfile({ id: 11, scope: "global", displayOrder: 1 }),
            ],
          };
        }
        if (command === "list_agent_profile_models") {
          return {
            models: [
              { modelId: "gpt-5.3", isDefault: true },
              { modelId: "gpt-5.4", isDefault: false },
            ],
          };
        }
        if (command === "start_standalone_agent_session") {
          return { sessionId: 99 };
        }
        if (command === "send_agent_message") {
          return undefined;
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );

    const result = await launchStandaloneSessionWithLastUsedAgent({
      projectId: 7,
      initialPrompt: "resolve conflict",
    });

    expect(result).toEqual({ status: "launched", sessionId: 99 });
    expect(invokeCommandMock).toHaveBeenCalledWith("list_agent_profiles", {
      input: { scope: "project", projectId: 7 },
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("list_agent_profiles", {
      input: { scope: "global", projectId: null },
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_profile_models",
      {
        input: { projectId: 7, agentProfileId: 10 },
      },
    );
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "start_standalone_agent_session",
      {
        input: {
          projectId: 7,
          agentProfileId: 10,
          workspaceMode: "current_branch",
          model: "gpt-5.4",
        },
      },
    );
    expect(invokeCommandMock).toHaveBeenCalledWith("send_agent_message", {
      input: {
        projectId: 7,
        sessionId: 99,
        message: "resolve conflict",
      },
    });
  });

  it("launches TUI session in single call with initialPrompt and model without calling send_agent_message", async () => {
    getLastUsedAgentLaunchMock.mockResolvedValue({
      agentProfileId: 20,
      modelId: "claude-sonnet-4",
    });

    invokeCommandMock.mockImplementation(
      async (command: string, args: unknown) => {
        if (command === "list_agent_profiles") {
          const input = (args as { input: { scope: string } }).input;
          return {
            profiles:
              input.scope === "global"
                ? [
                    makeProfile({
                      id: 20,
                      agentType: "claude",
                      displayMode: "tui",
                    }),
                  ]
                : [],
          };
        }
        if (command === "list_agent_profile_models") {
          return {
            models: [{ modelId: "claude-sonnet-4", isDefault: true }],
          };
        }
        if (command === "start_standalone_agent_session") {
          return { sessionId: 108 };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );

    const result = await launchStandaloneSessionWithLastUsedAgent({
      projectId: 9,
      initialPrompt: "resolve tui conflict",
      workspaceMode: "worktree",
    });

    expect(result).toEqual({ status: "launched", sessionId: 108 });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "start_standalone_agent_session",
      {
        input: {
          projectId: 9,
          agentProfileId: 20,
          workspaceMode: "worktree",
          model: "claude-sonnet-4",
          initialPrompt: "resolve tui conflict",
        },
      },
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "send_agent_message",
      expect.anything(),
    );
  });

  it("falls back to smallest displayOrder visible enabled profile when remembered is disabled, hidden, or missing", async () => {
    // 验证排序按 displayOrder 升序（displayOrder 更小的故意设更大的 id），且过滤 disabled 和 hidden(deepseek)
    for (const rememberedProfileId of [1, 2, 999]) {
      invokeCommandMock.mockReset();
      getLastUsedAgentLaunchMock.mockResolvedValue({
        agentProfileId: rememberedProfileId,
        modelId: "stale-model",
      });

      invokeCommandMock.mockImplementation(
        async (command: string, args: unknown) => {
          if (command === "list_agent_profiles") {
            const input = (args as { input: { scope: string } }).input;
            if (input.scope === "project") {
              return {
                profiles: [
                  makeProfile({ id: 1, enabled: false, displayOrder: 0 }),
                  makeProfile({ id: 3, enabled: true, displayOrder: 10 }),
                ],
              };
            }
            return {
              profiles: [
                makeProfile({
                  id: 2,
                  agentType: "deepseek",
                  enabled: true,
                  displayOrder: 0,
                }),
                makeProfile({ id: 500, enabled: true, displayOrder: 2 }),
              ],
            };
          }
          if (command === "start_standalone_agent_session") {
            return { sessionId: 55 };
          }
          if (command === "send_agent_message") {
            return undefined;
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      );

      const result = await launchStandaloneSessionWithLastUsedAgent({
        projectId: 7,
        initialPrompt: "fallback prompt",
      });

      expect(result).toEqual({ status: "launched", sessionId: 55 });
      expect(invokeCommandMock).not.toHaveBeenCalledWith(
        "list_agent_profile_models",
        expect.anything(),
      );
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "start_standalone_agent_session",
        {
          input: {
            projectId: 7,
            agentProfileId: 500,
            workspaceMode: "current_branch",
          },
        },
      );
    }
  });

  it("falls back cleanly when getLastUsedAgentLaunch rejects or returns null preference", async () => {
    for (const setupPreference of [
      () =>
        getLastUsedAgentLaunchMock.mockRejectedValue(new Error("read failed")),
      () =>
        getLastUsedAgentLaunchMock.mockResolvedValue({
          agentProfileId: null,
          modelId: null,
        }),
    ]) {
      invokeCommandMock.mockReset();
      getLastUsedAgentLaunchMock.mockReset();
      setupPreference();

      invokeCommandMock.mockImplementation(
        async (command: string, args: unknown) => {
          if (command === "list_agent_profiles") {
            const input = (args as { input: { scope: string } }).input;
            return {
              profiles:
                input.scope === "global"
                  ? [makeProfile({ id: 30, displayOrder: 1 })]
                  : [],
            };
          }
          if (command === "start_standalone_agent_session") {
            return { sessionId: 66 };
          }
          if (command === "send_agent_message") {
            return undefined;
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      );

      const result = await launchStandaloneSessionWithLastUsedAgent({
        projectId: 7,
        initialPrompt: "prompt",
      });

      expect(result).toEqual({ status: "launched", sessionId: 66 });
      expect(invokeCommandMock).not.toHaveBeenCalledWith(
        "list_agent_profile_models",
        expect.anything(),
      );
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "start_standalone_agent_session",
        {
          input: {
            projectId: 7,
            agentProfileId: 30,
            workspaceMode: "current_branch",
          },
        },
      );
    }
  });

  it("keeps remembered profile without model when modelId is blank, null, missing from catalog, or catalog fails", async () => {
    // 子例 1 & 2: modelId 为 null 或空白字符串时跳过 list_agent_profile_models
    for (const modelId of [null, "   "]) {
      invokeCommandMock.mockReset();
      getLastUsedAgentLaunchMock.mockResolvedValue({
        agentProfileId: 10,
        modelId,
      });
      invokeCommandMock.mockImplementation(
        async (command: string, args: unknown) => {
          if (command === "list_agent_profiles") {
            const input = (args as { input: { scope: string } }).input;
            return {
              profiles:
                input.scope === "global" ? [makeProfile({ id: 10 })] : [],
            };
          }
          if (command === "start_standalone_agent_session") {
            return { sessionId: 71 };
          }
          if (command === "send_agent_message") {
            return undefined;
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      );

      await launchStandaloneSessionWithLastUsedAgent({
        projectId: 7,
        initialPrompt: "prompt",
      });

      expect(invokeCommandMock).not.toHaveBeenCalledWith(
        "list_agent_profile_models",
        expect.anything(),
      );
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "start_standalone_agent_session",
        {
          input: {
            projectId: 7,
            agentProfileId: 10,
            workspaceMode: "current_branch",
          },
        },
      );
    }

    // 子例 3 & 4: 目录查不到记住模型（即使目录有 isDefault 模型），或目录请求抛错，均不传 model
    for (const catalogMode of ["stale", "reject"] as const) {
      invokeCommandMock.mockReset();
      getLastUsedAgentLaunchMock.mockResolvedValue({
        agentProfileId: 10,
        modelId: "removed-model",
      });
      invokeCommandMock.mockImplementation(
        async (command: string, args: unknown) => {
          if (command === "list_agent_profiles") {
            const input = (args as { input: { scope: string } }).input;
            return {
              profiles:
                input.scope === "global" ? [makeProfile({ id: 10 })] : [],
            };
          }
          if (command === "list_agent_profile_models") {
            if (catalogMode === "reject") {
              throw new Error("catalog unavailable");
            }
            return { models: [{ modelId: "other-default", isDefault: true }] };
          }
          if (command === "start_standalone_agent_session") {
            return { sessionId: 72 };
          }
          if (command === "send_agent_message") {
            return undefined;
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      );

      const result = await launchStandaloneSessionWithLastUsedAgent({
        projectId: 7,
        initialPrompt: "prompt",
      });

      expect(result).toEqual({ status: "launched", sessionId: 72 });
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        { input: { projectId: 7, agentProfileId: 10 } },
      );
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "start_standalone_agent_session",
        {
          input: {
            projectId: 7,
            agentProfileId: 10,
            workspaceMode: "current_branch",
          },
        },
      );
    }
  });

  it("returns no_enabled_agent when no visible enabled profile exists", async () => {
    getLastUsedAgentLaunchMock.mockResolvedValue({
      agentProfileId: 1,
      modelId: "gpt-5.4",
    });
    invokeCommandMock.mockImplementation(
      async (command: string, args: unknown) => {
        if (command === "list_agent_profiles") {
          const input = (args as { input: { scope: string } }).input;
          return {
            profiles:
              input.scope === "project"
                ? [makeProfile({ id: 1, enabled: false })]
                : [
                    makeProfile({
                      id: 2,
                      agentType: "deepseek",
                      enabled: true,
                    }),
                  ],
          };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );

    const result = await launchStandaloneSessionWithLastUsedAgent({
      projectId: 7,
      initialPrompt: "resolve conflict",
    });

    expect(result).toEqual({ status: "no_enabled_agent" });
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "start_standalone_agent_session",
      expect.anything(),
    );
  });

  it("rolls back created JSON session on send_agent_message failure (default deleteWorktree=false, worktree=true) and rethrows original error even if delete fails", async () => {
    for (const scenario of [
      {
        workspaceMode: undefined,
        expectedDeleteWorktree: false,
        deleteRejects: false,
      },
      {
        workspaceMode: "worktree" as const,
        expectedDeleteWorktree: true,
        deleteRejects: true,
      },
    ]) {
      invokeCommandMock.mockReset();
      getLastUsedAgentLaunchMock.mockResolvedValue({
        agentProfileId: null,
        modelId: null,
      });

      const sendError = new Error("send_agent_message failed");
      invokeCommandMock.mockImplementation(
        async (command: string, args: unknown) => {
          if (command === "list_agent_profiles") {
            const input = (args as { input: { scope: string } }).input;
            return {
              profiles:
                input.scope === "global" ? [makeProfile({ id: 10 })] : [],
            };
          }
          if (command === "start_standalone_agent_session") {
            return { sessionId: 88 };
          }
          if (command === "send_agent_message") {
            throw sendError;
          }
          if (command === "delete_agent_session") {
            if (scenario.deleteRejects) {
              throw new Error("delete cleanup failed");
            }
            return { sessionId: 88 };
          }
          throw new Error(`Unexpected command: ${command}`);
        },
      );

      await expect(
        launchStandaloneSessionWithLastUsedAgent({
          projectId: 7,
          initialPrompt: "prompt",
          ...(scenario.workspaceMode
            ? { workspaceMode: scenario.workspaceMode }
            : {}),
        }),
      ).rejects.toBe(sendError);

      expect(invokeCommandMock).toHaveBeenCalledWith("delete_agent_session", {
        input: {
          projectId: 7,
          sessionId: 88,
          deleteWorktree: scenario.expectedDeleteWorktree,
        },
      });
    }
  });
});
