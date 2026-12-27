import { act, renderHook, waitFor } from "@testing-library/react";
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
let capturedUpdateHandler: ((event: AgentSkillsUpdatedEvent) => void) | null =
  null;

vi.mock("./agent-skill-commands", () => ({
  listAgentSkills: (...args: unknown[]) => mockListAgentSkills(...args),
  refreshAgentSkills: (...args: unknown[]) => mockRefreshAgentSkills(...args),
  subscribeAgentSkillsUpdated: (
    handler: (event: AgentSkillsUpdatedEvent) => void,
  ) => {
    capturedUpdateHandler = handler;
    return () => {
      capturedUpdateHandler = null;
    };
  },
}));

function makeSkill(name: string): AgentSkillRecord {
  return {
    name,
    path: `/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "project",
    projectId: 1,
    sourceRoot: "/skills",
    description: `${name} description`,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
  };
}

function makeResponse(name: string): AgentSkillListResponse {
  return {
    skills: [makeSkill(name)],
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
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

function skillOptions(projectId: number): UseAgentSkillsOptions {
  return {
    agentType: "codex",
    projectId,
    workspacePath: `/repo-${projectId}`,
  };
}

async function populateAndUnmount(projectId: number): Promise<void> {
  const deferred = createDeferred<AgentSkillListResponse>();
  mockListAgentSkills.mockReturnValueOnce(deferred.promise);
  const hook = renderHook(() => useAgentSkills(skillOptions(projectId)));
  await act(async () => {
    deferred.resolve(makeResponse(`skill-${projectId}`));
  });
  expect(hook.result.current.isLoading).toBe(false);
  expect(hook.result.current.skills[0]?.name).toBe(`skill-${projectId}`);
  hook.unmount();
}

function inspectCachedSync(projectId: number) {
  const deferred = createDeferred<AgentSkillListResponse>();
  mockListAgentSkills.mockReturnValueOnce(deferred.promise);
  const hook = renderHook(() => useAgentSkills(skillOptions(projectId)));
  const snapshot = {
    isLoading: hook.result.current.isLoading,
    skillName: hook.result.current.skills[0]?.name ?? null,
    error: hook.result.current.error,
  };
  return { hook, deferred, snapshot };
}

describe("useAgentSkills cache governance", () => {
  beforeEach(() => {
    mockListAgentSkills.mockReset();
    mockRefreshAgentSkills.mockReset();
    capturedUpdateHandler = null;
    clearAgentSkillsCacheForTesting();
  });

  afterEach(() => {
    clearAgentSkillsCacheForTesting();
  });

  it("caps skillCache at 64 and evicts oldest unprotected entry", async () => {
    for (let id = 1; id <= 65; id += 1) {
      await populateAndUnmount(id);
    }

    const evictedCheck = inspectCachedSync(1);
    const keptCheck = inspectCachedSync(2);
    expect(evictedCheck.snapshot.isLoading).toBe(true);
    expect(evictedCheck.snapshot.skillName).toBeNull();
    expect(keptCheck.snapshot.isLoading).toBe(false);
    expect(keptCheck.snapshot.skillName).toBe("skill-2");
    evictedCheck.hook.unmount();
    keptCheck.hook.unmount();
    await act(async () => {
      evictedCheck.deferred.resolve(makeResponse("skill-1-refetched"));
      keptCheck.deferred.resolve(makeResponse("skill-2"));
    });
  });

  it("refreshes LRU order on cache write hit and keeps re-fetched key", async () => {
    for (let id = 1; id <= 64; id += 1) {
      await populateAndUnmount(id);
    }
    await populateAndUnmount(1);
    await populateAndUnmount(65);

    const keptCheck = inspectCachedSync(1);
    expect(keptCheck.snapshot.isLoading).toBe(false);
    expect(keptCheck.snapshot.skillName).toBe("skill-1");
    keptCheck.hook.unmount();
    await act(async () => {
      keptCheck.deferred.resolve(makeResponse("skill-1"));
    });

    const evictedCheck = inspectCachedSync(2);
    expect(evictedCheck.snapshot.isLoading).toBe(true);
    evictedCheck.hook.unmount();
    await act(async () => {
      evictedCheck.deferred.resolve(makeResponse("skill-2"));
    });
  });

  it("protects settled active subscriber entries from eviction", async () => {
    mockListAgentSkills.mockResolvedValueOnce(makeResponse("skill-1"));
    const activeHook = renderHook(() => useAgentSkills(skillOptions(1)));
    await waitFor(() => {
      expect(activeHook.result.current.isLoading).toBe(false);
      expect(activeHook.result.current.skills[0]?.name).toBe("skill-1");
    });

    for (let id = 2; id <= 65; id += 1) {
      await populateAndUnmount(id);
    }

    expect(activeHook.result.current.isLoading).toBe(false);
    expect(activeHook.result.current.skills[0]?.name).toBe("skill-1");
    activeHook.unmount();

    const keptCheck = inspectCachedSync(1);
    expect(keptCheck.snapshot.isLoading).toBe(false);
    expect(keptCheck.snapshot.skillName).toBe("skill-1");
    keptCheck.hook.unmount();
    await act(async () => {
      keptCheck.deferred.resolve(makeResponse("skill-1"));
    });

    const evictedCheck = inspectCachedSync(2);
    expect(evictedCheck.snapshot.isLoading).toBe(true);
    evictedCheck.hook.unmount();
    await act(async () => {
      evictedCheck.deferred.resolve(makeResponse("skill-2"));
    });
  });

  it("protects unmounted in-flight entries from eviction and allows clean refetch after eviction", async () => {
    mockListAgentSkills.mockResolvedValueOnce(makeResponse("skill-1"));
    const firstHook = renderHook(() => useAgentSkills(skillOptions(1)));
    await waitFor(() => {
      expect(firstHook.result.current.skills[0]?.name).toBe("skill-1");
    });

    const inFlightRefresh = createDeferred<AgentSkillListResponse>();
    mockListAgentSkills.mockReturnValueOnce(inFlightRefresh.promise);
    await act(async () => {
      capturedUpdateHandler?.({
        scope: "global",
        projectId: null,
        workspacePath: null,
      });
    });
    // Unmount so only inFlightRequests protects key 1 (no active subscriber)
    firstHook.unmount();

    for (let id = 2; id <= 65; id += 1) {
      await populateAndUnmount(id);
    }

    // Key 1 already has an in-flight refresh, so remounting reuses it without calling listAgentSkills
    const protectedHook = renderHook(() => useAgentSkills(skillOptions(1)));
    expect(protectedHook.result.current.isLoading).toBe(false);
    expect(protectedHook.result.current.skills[0]?.name).toBe("skill-1");
    protectedHook.unmount();

    const evictedCheck = inspectCachedSync(2);
    expect(evictedCheck.snapshot.isLoading).toBe(true);
    evictedCheck.hook.unmount();
    await act(async () => {
      evictedCheck.deferred.resolve(makeResponse("skill-2"));
      inFlightRefresh.resolve(makeResponse("skill-1-fresh"));
    });

    // After key 1 settles and is evicted, remount fetches cleanly again
    for (let id = 66; id <= 130; id += 1) {
      await populateAndUnmount(id);
    }
    const postEvictCheck = inspectCachedSync(1);
    expect(postEvictCheck.snapshot.isLoading).toBe(true);
    await act(async () => {
      postEvictCheck.deferred.resolve(makeResponse("skill-1-reborn"));
    });
    await waitFor(() => {
      expect(postEvictCheck.hook.result.current.skills[0]?.name).toBe(
        "skill-1-reborn",
      );
    });
    postEvictCheck.hook.unmount();
  });

  it("evicts oldest entry when writing error state beyond 64 entries", async () => {
    for (let id = 1; id <= 64; id += 1) {
      await populateAndUnmount(id);
    }

    mockListAgentSkills.mockRejectedValueOnce(new Error("boom-65"));
    const failingHook = renderHook(() => useAgentSkills(skillOptions(65)));
    await waitFor(() => {
      expect(failingHook.result.current.error).toBe("boom-65");
    });
    failingHook.unmount();

    const evictedCheck = inspectCachedSync(1);
    expect(evictedCheck.snapshot.isLoading).toBe(true);
    evictedCheck.hook.unmount();
    await act(async () => {
      evictedCheck.deferred.resolve(makeResponse("skill-1"));
    });

    const keptErrorCheck = inspectCachedSync(65);
    expect(keptErrorCheck.snapshot.isLoading).toBe(false);
    expect(keptErrorCheck.snapshot.error).toBe("boom-65");
    keptErrorCheck.hook.unmount();
    await act(async () => {
      keptErrorCheck.deferred.resolve(makeResponse("skill-65"));
    });
  });
});
