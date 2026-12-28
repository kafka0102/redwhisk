import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SkillUsageRankingResponse,
  SkillUsageScene,
  SkillUsageUpdatedEvent,
} from "./skill-usage-commands";
import { useSkillUsageRanking } from "./use-skill-usage-ranking";

const mockGetSkillUsageRanking = vi.fn();
const mockUnsubscribe = vi.fn();
let capturedUpdateHandler: ((event: SkillUsageUpdatedEvent) => void) | null =
  null;

vi.mock("./skill-usage-commands", () => ({
  getSkillUsageRanking: (...args: unknown[]) =>
    mockGetSkillUsageRanking(...args),
  subscribeSkillUsageUpdated: (
    handler: (event: SkillUsageUpdatedEvent) => void,
  ) => {
    capturedUpdateHandler = handler;
    return () => {
      mockUnsubscribe();
      if (capturedUpdateHandler === handler) {
        capturedUpdateHandler = null;
      }
    };
  },
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResponse(
  scene: SkillUsageScene,
  skillKey: string,
  usageCount = 1,
): SkillUsageRankingResponse {
  return {
    scene,
    recentUsage: [
      {
        skillKey,
        skillName: skillKey,
        usageCount,
        lastUsedAt: 1000,
      },
    ],
    teamRoleSkills: [
      {
        skillKey: `${skillKey}-team`,
        skillName: `${skillKey}-team`,
        memberCount: 2,
        requiredMemberCount: 1,
      },
    ],
  };
}

describe("useSkillUsageRanking", () => {
  beforeEach(() => {
    mockGetSkillUsageRanking.mockReset();
    mockUnsubscribe.mockReset();
    capturedUpdateHandler = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads ranking by default (enabled omitted) and returns only ranking data fields", async () => {
    const response = makeResponse("issue_launch", "tdd", 3);
    mockGetSkillUsageRanking.mockResolvedValueOnce(response);

    const { result } = renderHook(() =>
      useSkillUsageRanking({ scene: "issue_launch" }),
    );

    expect(result.current).toBeNull();
    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(1);
    expect(mockGetSkillUsageRanking).toHaveBeenCalledWith({
      scene: "issue_launch",
    });

    await waitFor(() => {
      expect(result.current).toEqual({
        recentUsage: response.recentUsage,
        teamRoleSkills: response.teamRoleSkills,
      });
    });
    expect(result.current).not.toHaveProperty("scene");
  });

  it("silently degrades to null on initial failure and keeps previous data on refresh failure", async () => {
    mockGetSkillUsageRanking.mockRejectedValueOnce(new Error("initial boom"));

    const { result } = renderHook(() =>
      useSkillUsageRanking({ scene: "issue_launch" }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBeNull();

    const firstGood = makeResponse("issue_launch", "review", 4);
    mockGetSkillUsageRanking.mockResolvedValueOnce(firstGood);
    await act(async () => {
      capturedUpdateHandler?.({ scene: "issue_launch" });
    });
    await waitFor(() => {
      expect(result.current).toEqual({
        recentUsage: firstGood.recentUsage,
        teamRoleSkills: firstGood.teamRoleSkills,
      });
    });

    mockGetSkillUsageRanking.mockRejectedValueOnce(new Error("refresh boom"));
    await act(async () => {
      capturedUpdateHandler?.({ scene: "issue_launch" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toEqual({
      recentUsage: firstGood.recentUsage,
      teamRoleSkills: firstGood.teamRoleSkills,
    });
  });

  it("refetches only when skill-usage-updated matches the active scene", async () => {
    const initial = makeResponse("issue_launch", "alpha", 1);
    const updated = makeResponse("issue_launch", "beta", 2);
    mockGetSkillUsageRanking.mockResolvedValueOnce(initial);

    const { result } = renderHook(() =>
      useSkillUsageRanking({ scene: "issue_launch" }),
    );

    await waitFor(() => {
      expect(result.current?.recentUsage[0]?.skillKey).toBe("alpha");
    });

    mockGetSkillUsageRanking.mockClear();

    await act(async () => {
      capturedUpdateHandler?.({ scene: "session_composer" });
    });
    expect(mockGetSkillUsageRanking).not.toHaveBeenCalled();

    mockGetSkillUsageRanking.mockResolvedValueOnce(updated);
    await act(async () => {
      capturedUpdateHandler?.({ scene: "issue_launch" });
    });

    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(1);
    expect(mockGetSkillUsageRanking).toHaveBeenCalledWith({
      scene: "issue_launch",
    });
    await waitFor(() => {
      expect(result.current?.recentUsage[0]?.skillKey).toBe("beta");
    });
  });

  it("does not request or subscribe when enabled is false, and clears subscription and pending request when toggled off", async () => {
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useSkillUsageRanking({ scene: "session_composer", enabled }),
      { initialProps: { enabled: false } },
    );

    expect(result.current).toBeNull();
    expect(mockGetSkillUsageRanking).not.toHaveBeenCalled();
    expect(capturedUpdateHandler).toBeNull();

    const firstPending = createDeferred<SkillUsageRankingResponse>();
    mockGetSkillUsageRanking.mockReturnValueOnce(firstPending.promise);
    rerender({ enabled: true });

    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(1);
    expect(capturedUpdateHandler).not.toBeNull();

    rerender({ enabled: false });
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(capturedUpdateHandler).toBeNull();
    expect(result.current).toBeNull();

    const stale = makeResponse("session_composer", "stale", 9);
    await act(async () => {
      firstPending.resolve(stale);
      await Promise.resolve();
    });
    expect(result.current).toBeNull();

    const secondPending = createDeferred<SkillUsageRankingResponse>();
    mockGetSkillUsageRanking.mockReturnValueOnce(secondPending.promise);
    rerender({ enabled: true });
    expect(result.current).toBeNull();
  });

  it("hides old scene data immediately on switch and drops stale responses across A -> B(pending) -> A race", async () => {
    const launchInitial = createDeferred<SkillUsageRankingResponse>();
    const composerPending = createDeferred<SkillUsageRankingResponse>();
    const launchReload = createDeferred<SkillUsageRankingResponse>();

    mockGetSkillUsageRanking
      .mockReturnValueOnce(launchInitial.promise)
      .mockReturnValueOnce(composerPending.promise)
      .mockReturnValueOnce(launchReload.promise);

    const { result, rerender } = renderHook(
      ({ scene }: { scene: SkillUsageScene }) =>
        useSkillUsageRanking({ scene }),
      { initialProps: { scene: "issue_launch" as SkillUsageScene } },
    );

    const initialData = makeResponse("issue_launch", "launch-v1", 1);
    await act(async () => {
      launchInitial.resolve(initialData);
      await Promise.resolve();
    });
    expect(result.current?.recentUsage[0]?.skillKey).toBe("launch-v1");

    rerender({ scene: "session_composer" });
    expect(result.current).toBeNull();

    rerender({ scene: "issue_launch" });

    const composerData = makeResponse("session_composer", "composer-stale", 7);
    await act(async () => {
      composerPending.resolve(composerData);
      await Promise.resolve();
    });
    expect(result.current?.recentUsage[0]?.skillKey).not.toBe("composer-stale");

    const reloadData = makeResponse("issue_launch", "launch-v2", 5);
    await act(async () => {
      launchReload.resolve(reloadData);
      await Promise.resolve();
    });
    expect(result.current?.recentUsage[0]?.skillKey).toBe("launch-v2");
  });

  it("drops stale response when an earlier request resolves after a newer request for the same scene", async () => {
    const initialPending = createDeferred<SkillUsageRankingResponse>();
    const refreshPending = createDeferred<SkillUsageRankingResponse>();

    mockGetSkillUsageRanking
      .mockReturnValueOnce(initialPending.promise)
      .mockReturnValueOnce(refreshPending.promise);

    const { result } = renderHook(() =>
      useSkillUsageRanking({ scene: "issue_launch" }),
    );

    await act(async () => {
      capturedUpdateHandler?.({ scene: "issue_launch" });
    });

    const newer = makeResponse("issue_launch", "newer", 6);
    await act(async () => {
      refreshPending.resolve(newer);
      await Promise.resolve();
    });
    expect(result.current?.recentUsage[0]?.skillKey).toBe("newer");

    const older = makeResponse("issue_launch", "older", 1);
    await act(async () => {
      initialPending.resolve(older);
      await Promise.resolve();
    });
    expect(result.current?.recentUsage[0]?.skillKey).toBe("newer");
  });

  it("unsubscribes and invalidates pending requests on unmount", async () => {
    const pending = createDeferred<SkillUsageRankingResponse>();
    mockGetSkillUsageRanking.mockReturnValueOnce(pending.promise);

    const { unmount } = renderHook(() =>
      useSkillUsageRanking({ scene: "issue_launch" }),
    );
    expect(capturedUpdateHandler).not.toBeNull();

    unmount();
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(capturedUpdateHandler).toBeNull();

    await act(async () => {
      pending.resolve(makeResponse("issue_launch", "after-unmount", 2));
      await Promise.resolve();
    });
  });

  it("hides previous data when toggling enabled off while keeping scene unchanged", async () => {
    const loaded = makeResponse("issue_launch", "loaded", 2);
    mockGetSkillUsageRanking.mockResolvedValueOnce(loaded);

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useSkillUsageRanking({ scene: "issue_launch", enabled }),
      { initialProps: { enabled: true } },
    );

    await waitFor(() => {
      expect(result.current?.recentUsage[0]?.skillKey).toBe("loaded");
    });

    rerender({ enabled: false });
    expect(result.current).toBeNull();
  });
});
