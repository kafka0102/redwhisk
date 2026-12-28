import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import { useLaunchProfileModelsCache } from "./use-launch-profile-models-cache";

function makeModelsResult(
  models: Array<{ modelId: string; isDefault?: boolean }>,
  options?: { isReadOnly?: boolean; isFallback?: boolean },
): ListAgentModelsResult {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      isDefault: item.isDefault ?? false,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: options?.isReadOnly ?? false,
    ...(options?.isFallback ? { isFallback: true } : {}),
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: true,
      supportsTuiResume: true,
    },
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

describe("useLaunchProfileModelsCache", () => {
  it("displays persisted cache immediately and refreshes once per session", async () => {
    writeCachedProfileModels(
      10,
      makeModelsResult([
        { modelId: "cached-a", isDefault: true },
        { modelId: "cached-b" },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const bgReq = createDeferred<ListAgentModelsResult>();
    const listProfileModels = vi.fn(() => bgReq.promise);

    const { result } = renderHook(() =>
      useLaunchProfileModelsCache({ projectId: 1, listProfileModels }),
    );

    act(() => {
      result.current.ensureProfileModels(10);
    });

    expect(result.current.modelsByProfileId[10]).toEqual({
      isLoading: false,
      isReadOnly: false,
      models: [
        expect.objectContaining({ modelId: "cached-a" }),
        expect.objectContaining({ modelId: "cached-b" }),
      ],
      error: null,
    });
    expect(listProfileModels).toHaveBeenCalledTimes(1);
    expect(listProfileModels).toHaveBeenCalledWith({
      projectId: 1,
      agentProfileId: 10,
    });

    // in-flight 期间重复调用不重复发请求
    act(() => {
      result.current.ensureProfileModels(10);
    });
    expect(listProfileModels).toHaveBeenCalledTimes(1);

    await act(async () => {
      bgReq.resolve(
        makeModelsResult([{ modelId: "fresh-a", isDefault: true }], {
          isReadOnly: true,
        }),
      );
      await bgReq.promise;
    });

    expect(result.current.modelsByProfileId[10]).toEqual({
      isLoading: false,
      isReadOnly: true,
      models: [expect.objectContaining({ modelId: "fresh-a" })],
      error: null,
    });

    // 同一项目会话内成功刷新后再次调用不重复请求
    act(() => {
      result.current.ensureProfileModels(10);
    });
    expect(listProfileModels).toHaveBeenCalledTimes(1);
  });

  it("silences background refresh failure while keeping cached list and allows retry", async () => {
    writeCachedProfileModels(
      11,
      makeModelsResult([{ modelId: "keep-a", isDefault: true }]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const listProfileModels = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(
        makeModelsResult([{ modelId: "recovered-a", isDefault: true }]),
      );

    const { result } = renderHook(() =>
      useLaunchProfileModelsCache({ projectId: 1, listProfileModels }),
    );

    await act(async () => {
      result.current.ensureProfileModels(11);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.modelsByProfileId[11]).toEqual({
      isLoading: false,
      isReadOnly: false,
      models: [expect.objectContaining({ modelId: "keep-a" })],
      error: null,
    });

    await act(async () => {
      result.current.ensureProfileModels(11);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listProfileModels).toHaveBeenCalledTimes(2);
    expect(result.current.modelsByProfileId[11]?.models[0]?.modelId).toBe(
      "recovered-a",
    );
  });

  it("handles cold-start failure silently with empty models and retries cleanly", async () => {
    const listProfileModels = vi
      .fn()
      .mockRejectedValueOnce(new Error("cold fail"))
      .mockResolvedValueOnce(
        makeModelsResult([{ modelId: "ok-a", isDefault: true }]),
      );

    const { result } = renderHook(() =>
      useLaunchProfileModelsCache({ projectId: 1, listProfileModels }),
    );

    await act(async () => {
      result.current.ensureProfileModels(20);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.modelsByProfileId[20]).toEqual({
      isLoading: false,
      isReadOnly: false,
      models: [],
      error: null,
    });

    // 若其他入口此时写入了持久化缓存，再次触发应直接秒显新缓存而非沿用之前的空 entry
    writeCachedProfileModels(
      20,
      makeModelsResult([{ modelId: "from-other-view", isDefault: true }]),
    );
    const retryDeferred = createDeferred<ListAgentModelsResult>();
    listProfileModels.mockReturnValueOnce(retryDeferred.promise);

    act(() => {
      result.current.ensureProfileModels(20);
    });

    expect(listProfileModels).toHaveBeenCalledTimes(2);
    expect(result.current.modelsByProfileId[20]?.models[0]?.modelId).toBe(
      "from-other-view",
    );

    await act(async () => {
      retryDeferred.resolve(
        makeModelsResult([{ modelId: "ok-a", isDefault: true }]),
      );
      await retryDeferred.promise;
    });

    expect(result.current.modelsByProfileId[20]?.models[0]?.modelId).toBe(
      "ok-a",
    );
  });

  it("does not overwrite existing non-empty cache with fallback result", async () => {
    writeCachedProfileModels(
      30,
      makeModelsResult([{ modelId: "real-a", isDefault: true }]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const listProfileModels = vi.fn().mockResolvedValueOnce(
      makeModelsResult([{ modelId: "fallback-static", isDefault: true }], {
        isFallback: true,
      }),
    );

    const { result } = renderHook(() =>
      useLaunchProfileModelsCache({ projectId: 1, listProfileModels }),
    );

    await act(async () => {
      result.current.ensureProfileModels(30);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.modelsByProfileId[30]?.models[0]?.modelId).toBe(
      "real-a",
    );
    expect(readCachedProfileModels(30)?.models[0]?.modelId).toBe("real-a");
  });

  it("clears session state on projectId change and ignores stale responses from previous project or after unmount", async () => {
    const p1Req = createDeferred<ListAgentModelsResult>();
    const p1Reject = createDeferred<ListAgentModelsResult>();
    const p2Req = createDeferred<ListAgentModelsResult>();
    const p1RetryReq = createDeferred<ListAgentModelsResult>();
    let p1CallCount = 0;

    const listProfileModels = vi.fn(
      ({
        projectId,
        agentProfileId,
      }: {
        projectId?: number | null;
        agentProfileId: number;
      }) => {
        if (projectId === 1 && agentProfileId === 40) {
          p1CallCount += 1;
          return p1CallCount === 1 ? p1Req.promise : p1RetryReq.promise;
        }
        if (projectId === 1 && agentProfileId === 41) return p1Reject.promise;
        return p2Req.promise;
      },
    );

    const { result, rerender, unmount } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useLaunchProfileModelsCache({ projectId, listProfileModels }),
      { initialProps: { projectId: 1 } },
    );

    act(() => {
      result.current.ensureProfileModels(40);
      result.current.ensureProfileModels(41);
    });

    rerender({ projectId: 2 });
    expect(result.current.modelsByProfileId).toEqual({});

    act(() => {
      result.current.ensureProfileModels(40);
    });

    await act(async () => {
      p2Req.resolve(makeModelsResult([{ modelId: "fresh-p2" }]));
      await p2Req.promise;
    });

    // 切回 projectId 1 发起新请求（token 替代旧 p1Req），旧 p1Req/p1Reject 晚到均须忽略
    rerender({ projectId: 1 });
    act(() => {
      result.current.ensureProfileModels(40);
    });
    expect(listProfileModels).toHaveBeenCalledTimes(4);

    await act(async () => {
      p1RetryReq.resolve(makeModelsResult([{ modelId: "fresh-p1-retry" }]));
      await p1RetryReq.promise;
      p1Req.resolve(makeModelsResult([{ modelId: "stale-p1" }]));
      p1Reject.reject(new Error("stale p1 err"));
      await Promise.all([
        p1Req.promise,
        p1Reject.promise.catch(() => undefined),
      ]);
    });

    expect(result.current.modelsByProfileId[40]?.models[0]?.modelId).toBe(
      "fresh-p1-retry",
    );
    expect(result.current.modelsByProfileId[41]).toBeUndefined();

    // 已成功刷新过的 projectId=1 切到 2 再切回 1 应重新拉取（refreshedInSession 已清理）
    rerender({ projectId: 2 });
    rerender({ projectId: 1 });
    const afterRevisitReq = createDeferred<ListAgentModelsResult>();
    listProfileModels.mockReturnValueOnce(afterRevisitReq.promise);
    act(() => {
      result.current.ensureProfileModels(40);
    });
    expect(listProfileModels).toHaveBeenCalledTimes(5);

    // 卸载后过期响应静默忽略，不覆写已有缓存也不写入未缓存 profile
    expect(readCachedProfileModels(40)?.models[0]?.modelId).toBe(
      "fresh-p1-retry",
    );
    const afterUnmountReq = createDeferred<ListAgentModelsResult>();
    listProfileModels.mockReturnValueOnce(afterUnmountReq.promise);
    expect(readCachedProfileModels(42)).toBeNull();
    act(() => {
      result.current.ensureProfileModels(42);
    });
    unmount();
    await act(async () => {
      afterRevisitReq.resolve(makeModelsResult([{ modelId: "after-unmount" }]));
      afterUnmountReq.resolve(
        makeModelsResult([{ modelId: "after-unmount-new" }]),
      );
      await Promise.all([afterRevisitReq.promise, afterUnmountReq.promise]);
    });
    expect(readCachedProfileModels(40)?.models[0]?.modelId).toBe(
      "fresh-p1-retry",
    );
    expect(readCachedProfileModels(42)).toBeNull();
  });
});
