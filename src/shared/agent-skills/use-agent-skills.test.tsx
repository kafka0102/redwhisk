import { act, renderHook, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentSkillListResponse,
  AgentSkillRecord,
  AgentSkillsUpdatedEvent,
} from "./agent-skill-commands";
import {
  clearAgentSkillsCacheForTesting,
  useAgentSkills,
  type UseAgentSkillsOptions,
} from "./use-agent-skills";

const mockListAgentSkills = vi.fn();
const mockRefreshAgentSkills = vi.fn();
const mockUnlisten = vi.fn();
let capturedUpdateHandler: ((event: AgentSkillsUpdatedEvent) => void) | null =
  null;
const mockSubscribeAgentSkillsUpdated = vi.fn(
  (handler: (event: AgentSkillsUpdatedEvent) => void) => {
    capturedUpdateHandler = handler;
    return () => {
      capturedUpdateHandler = null;
      mockUnlisten();
    };
  },
);

vi.mock("./agent-skill-commands", () => ({
  listAgentSkills: (...args: unknown[]) => mockListAgentSkills(...args),
  refreshAgentSkills: (...args: unknown[]) => mockRefreshAgentSkills(...args),
  subscribeAgentSkillsUpdated: (
    handler: (event: AgentSkillsUpdatedEvent) => void,
  ) => mockSubscribeAgentSkillsUpdated(handler),
}));

function makeSkill(
  name: string,
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name,
    path: `/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "global",
    projectId: null,
    sourceRoot: "/skills",
    description: `${name} description`,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

function makeResponse(
  skills: AgentSkillRecord[],
  overrides: Partial<AgentSkillListResponse> = {},
): AgentSkillListResponse {
  return {
    skills,
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function skillResponse(
  name: string,
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillListResponse {
  return makeResponse([makeSkill(name, overrides)]);
}

async function emitUpdate(event: AgentSkillsUpdatedEvent) {
  await act(async () => {
    capturedUpdateHandler?.(event);
  });
}

function mountSkills(options: UseAgentSkillsOptions) {
  return renderHook(() => useAgentSkills(options));
}

function skillNames(hook: ReturnType<typeof mountSkills>): string[] {
  return hook.result.current.skills.map((skill) => skill.name);
}

describe("useAgentSkills", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedUpdateHandler = null;
    clearAgentSkillsCacheForTesting();
  });

  afterEach(() => {
    clearAgentSkillsCacheForTesting();
  });

  it("loads and subscribes by default when enabled is omitted, and skips all calls when enabled is false", async () => {
    mockListAgentSkills.mockResolvedValueOnce(makeResponse([makeSkill("tdd")]));

    const disabledHook = mountSkills({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/repo",
      enabled: false,
    });

    expect(mockListAgentSkills).not.toHaveBeenCalled();
    expect(mockSubscribeAgentSkillsUpdated).not.toHaveBeenCalled();
    expect(disabledHook.result.current.skills).toEqual([]);
    expect(disabledHook.result.current.isLoading).toBe(false);
    await expect(disabledHook.result.current.refresh()).resolves.toEqual([]);
    expect(mockRefreshAgentSkills).not.toHaveBeenCalled();

    const defaultEnabledHook = mountSkills({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/repo",
    });

    expect(mockListAgentSkills).toHaveBeenCalledWith({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/repo",
    });
    expect(mockSubscribeAgentSkillsUpdated).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(defaultEnabledHook.result.current.skills).toHaveLength(1),
    );
  });

  it("isolates cache keys by agentType, projectId, and workspacePath and deduplicates concurrent mounts", async () => {
    const deferredCodex = createDeferred<AgentSkillListResponse>();
    mockListAgentSkills.mockReturnValueOnce(deferredCodex.promise);

    const opts = {
      agentType: "codex",
      projectId: 1,
      workspacePath: "/wt-a",
    } as const;
    const mountA = mountSkills(opts);
    const mountB = mountSkills(opts);

    expect(mockListAgentSkills).toHaveBeenCalledTimes(1);
    expect(mountA.result.current.isLoading).toBe(true);

    await act(async () => {
      deferredCodex.resolve(makeResponse([makeSkill("codex-skill")]));
    });
    await waitFor(() => {
      expect(skillNames(mountA)).toEqual(["codex-skill"]);
      expect(skillNames(mountB)).toEqual(["codex-skill"]);
    });

    mockListAgentSkills.mockResolvedValue(
      makeResponse([makeSkill("other-skill")]),
    );
    const diffAgent = mountSkills({ ...opts, agentType: "claude" });
    const diffWorktree = mountSkills({ ...opts, workspacePath: "/wt-b" });
    const diffProject = mountSkills({
      agentType: "codex",
      projectId: 2,
      workspacePath: null,
    });
    expect(diffAgent.result.current.skills).toEqual([]);
    expect(diffWorktree.result.current.skills).toEqual([]);
    expect(diffProject.result.current.skills).toEqual([]);

    const remountA = mountSkills(opts);
    expect(remountA.result.current.isLoading).toBe(false);
    expect(skillNames(remountA)).toEqual(["codex-skill"]);
  });

  it("ref-counts singleton subscription, matches update scopes precisely, and keeps array reference when signature is unchanged", async () => {
    const v1 = makeSkill("tdd", { description: "v1", overridesGlobal: false });
    mockListAgentSkills
      .mockResolvedValueOnce(makeResponse([v1]))
      .mockResolvedValueOnce(skillResponse("main-skill"))
      .mockResolvedValueOnce(skillResponse("other-wt-skill"))
      .mockResolvedValueOnce(skillResponse("other-proj-skill"));

    const wtAHook = mountSkills({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/wt-a",
    });
    const mainHook = mountSkills({
      agentType: "codex",
      projectId: 1,
      workspacePath: null,
    });
    const wtBHook = mountSkills({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/wt-b",
    });
    const proj2Hook = mountSkills({
      agentType: "codex",
      projectId: 2,
      workspacePath: null,
    });
    expect(mockSubscribeAgentSkillsUpdated).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(wtAHook.result.current.skills).toHaveLength(1);
      expect(mainHook.result.current.skills).toHaveLength(1);
      expect(wtBHook.result.current.skills).toHaveLength(1);
      expect(proj2Hook.result.current.skills).toHaveLength(1);
    });

    const prevWtARef = wtAHook.result.current.skills;
    mockListAgentSkills.mockClear();

    // 1. Worktree-specific event only reloads matching (projectId=1, "/wt-a") and keeps reference
    mockListAgentSkills.mockResolvedValueOnce(
      skillResponse("tdd", { description: "v1", overridesGlobal: false }),
    );
    await emitUpdate({
      scope: "project",
      projectId: 1,
      workspacePath: "/wt-a",
    });
    await waitFor(() => expect(mockListAgentSkills).toHaveBeenCalledTimes(1));
    expect(mockListAgentSkills).toHaveBeenCalledWith({
      agentType: "codex",
      projectId: 1,
      workspacePath: "/wt-a",
    });
    expect(wtAHook.result.current.skills).toBe(prevWtARef);

    // 2. Project-wide event reloads all hooks for projectId=1, ignoring projectId=2
    mockListAgentSkills.mockClear();
    mockListAgentSkills
      .mockResolvedValueOnce(
        skillResponse("tdd", { description: "v2", overridesGlobal: true }),
      )
      .mockResolvedValueOnce(skillResponse("main-v2"))
      .mockResolvedValueOnce(skillResponse("wtB-v2"));

    await emitUpdate({ scope: "project", projectId: 1, workspacePath: null });
    await waitFor(() => expect(mockListAgentSkills).toHaveBeenCalledTimes(3));
    expect(wtAHook.result.current.skills).not.toBe(prevWtARef);
    expect(wtAHook.result.current.skills[0].description).toBe("v2");

    // 3. Global event reloads all 4 hooks
    mockListAgentSkills.mockClear();
    mockListAgentSkills.mockResolvedValue(skillResponse("global-v3"));
    await emitUpdate({ scope: "global", projectId: null, workspacePath: null });
    await waitFor(() => expect(mockListAgentSkills).toHaveBeenCalledTimes(4));

    wtAHook.unmount();
    mainHook.unmount();
    wtBHook.unmount();
    expect(mockUnlisten).not.toHaveBeenCalled();
    proj2Hook.unmount();
    expect(mockUnlisten).toHaveBeenCalledTimes(1);
  });

  it("handles refresh() loading state and propagates failures, and prevents stale state writes after unmount", async () => {
    mockListAgentSkills
      .mockResolvedValueOnce(makeResponse([makeSkill("initial")]))
      .mockResolvedValueOnce(makeResponse([makeSkill("refreshed")]));
    const deferredRefresh = createDeferred<{ changedCount: number }>();
    mockRefreshAgentSkills.mockReturnValueOnce(deferredRefresh.promise);

    const hook = mountSkills({
      agentType: "codex",
      projectId: 7,
      workspacePath: "/repo-7",
    });
    await waitFor(() => expect(skillNames(hook)).toEqual(["initial"]));

    let refreshPromise!: Promise<AgentSkillRecord[]>;
    act(() => {
      refreshPromise = hook.result.current.refresh();
    });
    expect(hook.result.current.isRefreshing).toBe(true);

    await act(async () => {
      deferredRefresh.resolve({ changedCount: 1 });
      const latest = await refreshPromise;
      expect(latest.map((s) => s.name)).toEqual(["refreshed"]);
    });
    expect(mockRefreshAgentSkills).toHaveBeenCalledWith({
      projectId: 7,
      workspacePath: "/repo-7",
    });
    expect(hook.result.current.isRefreshing).toBe(false);
    expect(skillNames(hook)).toEqual(["refreshed"]);

    mockRefreshAgentSkills.mockRejectedValueOnce(new Error("refresh boom"));
    await act(async () => {
      await expect(hook.result.current.refresh()).rejects.toThrow(
        "refresh boom",
      );
    });
    expect(hook.result.current.isRefreshing).toBe(false);
    expect(hook.result.current.error).toBe("refresh boom");

    const lateList = createDeferred<AgentSkillListResponse>();
    mockListAgentSkills.mockReturnValueOnce(lateList.promise);
    const unmountingHook = mountSkills({
      agentType: "claude",
      projectId: 99,
      workspacePath: null,
    });
    unmountingHook.unmount();
    await act(async () => {
      lateList.resolve(
        makeResponse([makeSkill("late")], { lastError: "late err" }),
      );
    });
    expect(unmountingHook.result.current.skills).toEqual([]);
  });

  it("propagates initial rejection, ignores project events when projectId is null, and unsubscribes on enabled=false", async () => {
    mockListAgentSkills.mockRejectedValueOnce(new Error("ipc failed"));
    const failedHook = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAgentSkills({
          agentType: "codex",
          projectId: null,
          workspacePath: null,
          enabled,
        }),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => {
      expect(failedHook.result.current.isLoading).toBe(false);
      expect(failedHook.result.current.error).toBe("ipc failed");
    });

    mockListAgentSkills.mockClear();
    await emitUpdate({ scope: "project", projectId: 5, workspacePath: null });
    expect(mockListAgentSkills).not.toHaveBeenCalled();

    failedHook.rerender({ enabled: false });
    expect(mockUnlisten).toHaveBeenCalledTimes(1);
    expect(failedHook.result.current.skills).toEqual([]);
    expect(failedHook.result.current.error).toBeNull();
  });

  it("supports omitted options, deduplicates same-key updates, preserves skills on background error, and guards refresh/sequence races", async () => {
    mockListAgentSkills.mockResolvedValueOnce(
      makeResponse([makeSkill("all-skill")]),
    );
    const defaultHook = mountSkills({});
    expect(mockListAgentSkills).toHaveBeenCalledWith({
      agentType: undefined,
      projectId: null,
      workspacePath: null,
    });
    await waitFor(() => expect(skillNames(defaultHook)).toEqual(["all-skill"]));

    mockListAgentSkills.mockResolvedValueOnce(
      makeResponse([makeSkill("all-skill")]),
    );
    const secondHook = mountSkills({});
    await waitFor(() =>
      expect(secondHook.result.current.isLoading).toBe(false),
    );

    mockListAgentSkills.mockClear();
    mockListAgentSkills.mockRejectedValueOnce(new Error("bg reload failed"));
    await emitUpdate({ scope: "global", projectId: null, workspacePath: null });
    await waitFor(() =>
      expect(defaultHook.result.current.error).toBe("bg reload failed"),
    );
    expect(mockListAgentSkills).toHaveBeenCalledTimes(1);
    expect(skillNames(defaultHook)).toEqual(["all-skill"]);

    // Stale initial resolve & reject after refresh() started do not overwrite fresh state
    clearAgentSkillsCacheForTesting();
    const slowInitial = createDeferred<AgentSkillListResponse>();
    const fastRefreshed = createDeferred<AgentSkillListResponse>();
    mockListAgentSkills
      .mockReturnValueOnce(slowInitial.promise)
      .mockReturnValueOnce(fastRefreshed.promise);
    mockRefreshAgentSkills.mockResolvedValueOnce({ changedCount: 1 });

    const raceHook = mountSkills({ agentType: "codex", projectId: 12 });
    let refreshP!: Promise<AgentSkillRecord[]>;
    act(() => {
      refreshP = raceHook.result.current.refresh();
    });
    await act(async () => {
      fastRefreshed.resolve(makeResponse([makeSkill("fresh-skill")]));
      await refreshP;
    });
    await act(async () => {
      slowInitial.resolve(makeResponse([makeSkill("stale-skill")]));
    });
    expect(skillNames(raceHook)).toEqual(["fresh-skill"]);

    clearAgentSkillsCacheForTesting();
    const slowReject = createDeferred<AgentSkillListResponse>();
    const fastOk = createDeferred<AgentSkillListResponse>();
    mockListAgentSkills
      .mockReturnValueOnce(slowReject.promise)
      .mockReturnValueOnce(fastOk.promise);
    mockRefreshAgentSkills.mockResolvedValueOnce({ changedCount: 1 });

    const raceHook2 = mountSkills({ agentType: "codex", projectId: 13 });
    let refreshP2!: Promise<AgentSkillRecord[]>;
    act(() => {
      refreshP2 = raceHook2.result.current.refresh();
    });
    await act(async () => {
      fastOk.resolve(makeResponse([makeSkill("fresh-2")]));
      await refreshP2;
    });
    await act(async () => {
      slowReject.reject(new Error("stale err"));
    });
    expect(raceHook2.result.current.error).toBeNull();

    // Unmount during refresh() resolve & reject does not write state
    const unmountedOk = createDeferred<{ changedCount: number }>();
    mockRefreshAgentSkills.mockReturnValueOnce(unmountedOk.promise);
    mockListAgentSkills.mockResolvedValueOnce(
      makeResponse([makeSkill("after-unmount")]),
    );
    let pOk!: Promise<AgentSkillRecord[]>;
    act(() => {
      pOk = raceHook2.result.current.refresh();
    });
    raceHook2.unmount();
    await act(async () => {
      unmountedOk.resolve({ changedCount: 1 });
      await pOk;
    });

    const unmountedErr = createDeferred<{ changedCount: number }>();
    mockRefreshAgentSkills.mockReturnValueOnce(unmountedErr.promise);
    mockListAgentSkills.mockResolvedValueOnce(makeResponse([]));
    const raceHook3 = mountSkills({ agentType: "claude", projectId: 14 });
    await waitFor(() => expect(raceHook3.result.current.isLoading).toBe(false));
    let pErr!: Promise<AgentSkillRecord[]>;
    act(() => {
      pErr = raceHook3.result.current.refresh();
    });
    raceHook3.unmount();
    await act(async () => {
      unmountedErr.reject(new Error("unmounted fail"));
      await expect(pErr).rejects.toThrow("unmounted fail");
    });

    // Param switch during pending refresh() scopes isRefreshing to previous key
    const slowRefresh = createDeferred<{ changedCount: number }>();
    mockRefreshAgentSkills.mockReturnValueOnce(slowRefresh.promise);
    mockListAgentSkills.mockResolvedValue(
      makeResponse([makeSkill("switched")]),
    );
    const paramSwitchHook = renderHook(
      ({ agentType }: { agentType: "codex" | "claude" }) =>
        useAgentSkills({ agentType, projectId: 15 }),
      { initialProps: { agentType: "codex" as "codex" | "claude" } },
    );
    await waitFor(() =>
      expect(paramSwitchHook.result.current.isLoading).toBe(false),
    );
    let slowP!: Promise<AgentSkillRecord[]>;
    act(() => {
      slowP = paramSwitchHook.result.current.refresh();
    });
    expect(paramSwitchHook.result.current.isRefreshing).toBe(true);
    paramSwitchHook.rerender({ agentType: "claude" });
    expect(paramSwitchHook.result.current.isRefreshing).toBe(false);
    await act(async () => {
      slowRefresh.resolve({ changedCount: 0 });
      await slowP;
    });
  });

  it("supports server-side renderToStaticMarkup via getServerSnapshot", () => {
    function SsrProbe({ enabled }: { enabled: boolean }) {
      const state = useAgentSkills({
        agentType: "codex",
        projectId: 99,
        enabled,
      });
      return <span>{state.skills.length}</span>;
    }

    expect(renderToStaticMarkup(<SsrProbe enabled />)).toBe("<span>0</span>");
    expect(renderToStaticMarkup(<SsrProbe enabled={false} />)).toBe(
      "<span>0</span>",
    );
  });
});
