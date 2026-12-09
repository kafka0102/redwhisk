import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();
const listenMock = vi.fn();

vi.mock("../commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

import {
  AGENT_SKILLS_UPDATED_EVENT,
  listAgentSkills,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  subscribeAgentSkillsUpdated,
  type AgentSkillsUpdatedEvent,
} from "./agent-skill-commands";

describe("agent-skill-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    listenMock.mockReset();
  });

  it("listAgentSkills invokes list_agent_skills with agentType, projectId, and workspacePath", async () => {
    const response = {
      skills: [],
      globalStatus: "ready" as const,
      projectStatus: "ready" as const,
      lastError: null,
    };
    invokeCommandMock.mockResolvedValueOnce(response);

    const result = await listAgentSkills({
      agentType: "codex",
      projectId: 7,
      workspacePath: "/repo/.worktrees/wt-1",
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("list_agent_skills", {
      input: {
        agentType: "codex",
        projectId: 7,
        workspacePath: "/repo/.worktrees/wt-1",
      },
    });
    expect(result).toBe(response);
  });

  it("listAgentSkills omits optional fields when not provided", async () => {
    const response = {
      skills: [],
      globalStatus: "idle" as const,
      projectStatus: "idle" as const,
      lastError: null,
    };
    invokeCommandMock
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(response);

    await expect(listAgentSkills({ projectId: 7 })).resolves.toBe(response);
    await expect(
      listAgentSkills({ agentType: "antigravity", projectId: 7 }),
    ).resolves.toBe(response);
    await expect(listAgentSkills({})).resolves.toBe(response);

    expect(invokeCommandMock).toHaveBeenNthCalledWith(1, "list_agent_skills", {
      input: { projectId: 7 },
    });
    expect(invokeCommandMock).toHaveBeenNthCalledWith(2, "list_agent_skills", {
      input: { agentType: "antigravity", projectId: 7 },
    });
    expect(invokeCommandMock).toHaveBeenNthCalledWith(3, "list_agent_skills", {
      input: {},
    });
  });

  it("refreshAgentSkills supports both project-level and worktree-scoped inputs", async () => {
    invokeCommandMock
      .mockResolvedValueOnce({ changedCount: 1 })
      .mockResolvedValueOnce({ changedCount: 2 });

    await expect(refreshAgentSkills({ projectId: 7 })).resolves.toEqual({
      changedCount: 1,
    });
    await expect(
      refreshAgentSkills({
        projectId: 7,
        workspacePath: "/repo/.worktrees/wt-1",
      }),
    ).resolves.toEqual({ changedCount: 2 });

    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "refresh_agent_skills",
      { input: { projectId: 7 } },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "refresh_agent_skills",
      {
        input: {
          projectId: 7,
          workspacePath: "/repo/.worktrees/wt-1",
        },
      },
    );
  });

  it("reconcileSavedAgentSkills forwards scope and projectId", async () => {
    invokeCommandMock.mockResolvedValueOnce({ changedCount: 0 });

    await expect(
      reconcileSavedAgentSkills({ scope: "project", projectId: 9 }),
    ).resolves.toEqual({ changedCount: 0 });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "reconcile_saved_agent_skills",
      { input: { scope: "project", projectId: 9 } },
    );
  });

  it("subscribeAgentSkillsUpdated delivers payloads and tears down unlisten safely", async () => {
    const unlisten = vi.fn();
    let capturedCallback:
      | ((event: { payload: AgentSkillsUpdatedEvent }) => void)
      | undefined;

    listenMock.mockImplementationOnce(
      (
        _eventName: string,
        cb: (event: { payload: AgentSkillsUpdatedEvent }) => void,
      ) => {
        capturedCallback = cb;
        return Promise.resolve(unlisten);
      },
    );

    const handler = vi.fn();
    const teardown = subscribeAgentSkillsUpdated(handler);
    await Promise.resolve();

    expect(listenMock).toHaveBeenCalledWith(
      AGENT_SKILLS_UPDATED_EVENT,
      expect.any(Function),
    );

    const payload: AgentSkillsUpdatedEvent = {
      scope: "project",
      projectId: 7,
      workspacePath: "/repo/.worktrees/wt-1",
    };
    capturedCallback?.({ payload });
    expect(handler).toHaveBeenCalledWith(payload);

    teardown();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("subscribeAgentSkillsUpdated unlistens immediately if teardown runs before listen resolves", async () => {
    let resolveListen!: (fn: () => void) => void;
    listenMock.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve;
        }),
    );

    const handler = vi.fn();
    const teardown = subscribeAgentSkillsUpdated(handler);
    teardown();

    const lateUnlisten = vi.fn();
    resolveListen(lateUnlisten);
    await Promise.resolve();

    expect(lateUnlisten).toHaveBeenCalledTimes(1);
  });
});
