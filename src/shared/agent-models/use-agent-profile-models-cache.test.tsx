import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listAgentProfileModelsMock } = vi.hoisted(() => ({
  listAgentProfileModelsMock: vi.fn(),
}));

vi.mock("../commands/standalone-agent-session-commands", () => ({
  listAgentProfileModels: listAgentProfileModelsMock,
}));

import type {
  AgentUiCapabilities,
  ListAgentModelsResult,
} from "../commands/standalone-agent-session-commands";
import { I18nProvider } from "../i18n/i18n";
import {
  clearAgentProfileModelsCache,
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "./agent-profile-models-cache-store";
import { useAgentProfileModelsCache } from "./use-agent-profile-models-cache";

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

const DEFAULT_CAPABILITIES: AgentUiCapabilities = {
  modelTypeLabel: "Model",
  canShowModel: true,
  supportsModelSwitching: true,
  supportsReasoningEffort: false,
  supportsModes: false,
  supportsTuiResume: false,
};

function makeResult(
  modelId: string,
  overrides: Partial<ListAgentModelsResult> = {},
): ListAgentModelsResult {
  return {
    models: [
      {
        modelId,
        wireModel: modelId,
        displayName: `Model ${modelId}`,
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: DEFAULT_CAPABILITIES,
    ...overrides,
  };
}

const READY_RESULT = makeResult("claude-sonnet-4-6");

describe("useAgentProfileModelsCache", () => {
  beforeEach(() => {
    listAgentProfileModelsMock.mockReset();
    clearAgentProfileModelsCache();
  });

  it("并发复用同一 profileId 的在途请求并缓存 ready 结果，同实例二次非强制调用不重发，forceRefresh 可穿透缓存", async () => {
    let resolveFirst!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    expect(result.current.getCachedEntry(null)).toBeUndefined();
    expect(result.current.getCachedEntry(10)).toBeUndefined();

    let p1!: Promise<ListAgentModelsResult | null>;
    let p2!: Promise<ListAgentModelsResult | null>;
    act(() => {
      p1 = result.current.ensureProfileModels(10);
      p2 = result.current.ensureProfileModels(10);
    });

    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
      projectId: null,
      agentProfileId: 10,
      forceRefresh: false,
    });
    expect(result.current.getCachedEntry(10)?.status).toBe("loading");

    await act(async () => {
      resolveFirst(READY_RESULT);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual(READY_RESULT);
      expect(r2).toEqual(READY_RESULT);
    });

    expect(result.current.getCachedEntry(10)?.status).toBe("ready");

    await act(async () => {
      const cached = await result.current.ensureProfileModels(10);
      expect(cached).toEqual(READY_RESULT);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);

    const refreshedResult = makeResult("claude-opus-4-6", { isReadOnly: true });
    let resolveForced!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveForced = resolve;
        }),
    );

    let forcePromise!: Promise<ListAgentModelsResult | null>;
    act(() => {
      forcePromise = result.current.ensureProfileModels(10, true);
    });
    // 手动刷新期间保持 loading 且保留旧列表
    expect(result.current.getCachedEntry(10)?.status).toBe("loading");
    expect(result.current.getCachedEntry(10)?.result?.models[0]?.modelId).toBe(
      "claude-sonnet-4-6",
    );

    await act(async () => {
      resolveForced(refreshedResult);
      const refreshed = await forcePromise;
      expect(refreshed).toEqual(refreshedResult);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(2);
    expect(listAgentProfileModelsMock).toHaveBeenLastCalledWith({
      projectId: null,
      agentProfileId: 10,
      forceRefresh: true,
    });
    expect(result.current.getCachedEntry(10)?.result).toEqual(refreshedResult);
  });

  it("跨挂载与模拟应用重启时 0ms 同步返回持久化缓存并在后台发一次常规刷新", async () => {
    const oldResult = makeResult("cached-model-v1");
    const nextResult = makeResult("fresh-model-v2");
    writeCachedProfileModels(20, oldResult);
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveBg!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBg = resolve;
        }),
    );

    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    // 同步首帧即可读回持久化缓存，无需等待 IPC
    expect(result.current.getCachedEntry(20)).toEqual({
      status: "ready",
      result: oldResult,
      errorMessage: null,
    });

    let bgPromise!: Promise<ListAgentModelsResult | null>;
    act(() => {
      bgPromise = result.current.ensureProfileModels(20, false);
    });

    // 后台刷新期间保持 ready 且展示旧列表（不切回 loading 占位）
    expect(result.current.modelsByProfileId[20]).toEqual({
      status: "ready",
      result: oldResult,
      errorMessage: null,
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
      projectId: null,
      agentProfileId: 20,
      forceRefresh: false,
    });

    await act(async () => {
      resolveBg(nextResult);
      const resolved = await bgPromise;
      expect(resolved).toEqual(nextResult);
    });

    expect(result.current.modelsByProfileId[20]).toEqual({
      status: "ready",
      result: nextResult,
      errorMessage: null,
    });

    // 本实例已成功刷新过一次后，再次非强制调用不重发请求
    await act(async () => {
      const again = await result.current.ensureProfileModels(20, false);
      expect(again).toEqual(nextResult);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
  });

  it("自动加载/后台刷新失败静默不报错：无缓存置 ready+null，有缓存保旧，且允许后续再次尝试", async () => {
    // 1. 冷启动无缓存自动失败 -> 静默，errorMessage=null
    listAgentProfileModelsMock.mockRejectedValueOnce(new Error("probe failed"));
    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    await act(async () => {
      const failed = await result.current.ensureProfileModels(30, false);
      expect(failed).toBeNull();
    });
    expect(result.current.getCachedEntry(30)).toEqual({
      status: "ready",
      result: null,
      errorMessage: null,
    });

    // 自动失败不标记 refreshedInSession，后续再次调用可重试并成功
    listAgentProfileModelsMock.mockResolvedValueOnce(READY_RESULT);
    await act(async () => {
      const recovered = await result.current.ensureProfileModels(30, false);
      expect(recovered).toEqual(READY_RESULT);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(2);

    // 2. 已有持久化缓存时新实例后台刷新失败 -> 保旧且 errorMessage=null
    listAgentProfileModelsMock.mockRejectedValueOnce(new Error("bg timeout"));
    const secondMount = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });
    await act(async () => {
      const bgFailed = await secondMount.result.current.ensureProfileModels(
        30,
        false,
      );
      expect(bgFailed).toBeNull();
    });
    expect(secondMount.result.current.getCachedEntry(30)).toEqual({
      status: "ready",
      result: READY_RESULT,
      errorMessage: null,
    });
  });

  it("手动 forceRefresh=true 失败时保留旧结果并写入 errorMessage（无缓存时 result=null 且写 errorMessage）", async () => {
    const cached = makeResult("persisted-model");
    writeCachedProfileModels(40, cached);

    listAgentProfileModelsMock.mockRejectedValueOnce(
      new Error("manual refresh failed"),
    );
    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    await act(async () => {
      const failed = await result.current.ensureProfileModels(40, true);
      expect(failed).toBeNull();
    });

    expect(result.current.getCachedEntry(40)?.status).toBe("error");
    expect(result.current.getCachedEntry(40)?.result).toEqual(cached);
    expect(result.current.getCachedEntry(40)?.errorMessage).toContain(
      "manual refresh failed",
    );

    // 无缓存时手动刷新失败 -> result 为 null 且写入 errorMessage
    listAgentProfileModelsMock.mockRejectedValueOnce(new Error("cold err"));
    await act(async () => {
      const coldFailed = await result.current.ensureProfileModels(41, true);
      expect(coldFailed).toBeNull();
    });
    expect(result.current.getCachedEntry(41)?.status).toBe("error");
    expect(result.current.getCachedEntry(41)?.result).toBeNull();
    expect(result.current.getCachedEntry(41)?.errorMessage).toContain(
      "cold err",
    );

    // 本实例曾成功刷新过，但后续手动刷新失败进入 error 态时，非强制调用应重发并恢复 ready
    const initial = makeResult("initial-ok");
    const recovered = makeResult("recovered-after-error");
    listAgentProfileModelsMock
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error("manual err"))
      .mockResolvedValueOnce(recovered);
    await act(async () => {
      await result.current.ensureProfileModels(42, false);
      await result.current.ensureProfileModels(42, true);
    });
    expect(result.current.getCachedEntry(42)?.status).toBe("error");
    await act(async () => {
      const next = await result.current.ensureProfileModels(42, false);
      expect(next).toEqual(recovered);
    });
    expect(result.current.getCachedEntry(42)).toEqual({
      status: "ready",
      result: recovered,
      errorMessage: null,
    });
  });

  it("后台刷新返回 isFallback=true 时不覆写已有持久化缓存，冷启动无缓存时返回回退列表但不落盘", async () => {
    const real = makeResult("real-pro");
    const fallback = makeResult("static-fallback", { isFallback: true });
    writeCachedProfileModels(50, real);

    listAgentProfileModelsMock.mockResolvedValueOnce(fallback);
    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    await act(async () => {
      const resolved = await result.current.ensureProfileModels(50, false);
      expect(resolved).toEqual(real);
    });
    expect(result.current.getCachedEntry(50)?.result).toEqual(real);
    expect(readCachedProfileModels(50)).toEqual(real);

    // 冷启动无缓存返回 fallback：UI 展示 fallback 但不写入持久化缓存
    listAgentProfileModelsMock.mockResolvedValueOnce(fallback);
    await act(async () => {
      const cold = await result.current.ensureProfileModels(51, false);
      expect(cold).toEqual(fallback);
    });
    expect(result.current.getCachedEntry(51)?.result).toEqual(fallback);
    expect(readCachedProfileModels(51)).toBeNull();
  });

  it("卸载后 resolve/reject 静默不更新状态，且 forceRefresh 覆盖旧请求时忽略过期响应", async () => {
    let resolveLate!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    );
    const lateHook = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });
    let latePromise!: Promise<ListAgentModelsResult | null>;
    act(() => {
      latePromise = lateHook.result.current.ensureProfileModels(60);
    });
    lateHook.unmount();

    await act(async () => {
      resolveLate(READY_RESULT);
      const val = await latePromise;
      expect(val).toEqual(READY_RESULT);
    });

    let rejectLate!: (err: Error) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLate = reject;
        }),
    );
    const lateRejectHook = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });
    let lateRejectPromise!: Promise<ListAgentModelsResult | null>;
    act(() => {
      lateRejectPromise = lateRejectHook.result.current.ensureProfileModels(
        60,
        true,
      );
    });
    lateRejectHook.unmount();
    await act(async () => {
      rejectLate(new Error("late reject"));
      expect(await lateRejectPromise).toBeNull();
    });

    // forceRefresh 覆盖在途自动请求时，旧请求后回来（resolve 或 reject）不得覆盖新结果或污染持久化缓存
    let resolveStale!: (val: ListAgentModelsResult) => void;
    let resolveFresh!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve;
          }),
      );

    const raceHook = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });
    let staleP!: Promise<ListAgentModelsResult | null>;
    let freshP!: Promise<ListAgentModelsResult | null>;
    act(() => {
      staleP = raceHook.result.current.ensureProfileModels(61, false);
      freshP = raceHook.result.current.ensureProfileModels(61, true);
    });

    const staleData = makeResult("stale-model");
    const freshData = makeResult("fresh-model");
    await act(async () => {
      resolveFresh(freshData);
      await freshP;
      resolveStale(staleData);
      await staleP;
    });

    expect(raceHook.result.current.getCachedEntry(61)?.result).toEqual(
      freshData,
    );
    expect(readCachedProfileModels(61)).toEqual(freshData);

    // 旧请求后 reject 时也不覆盖新请求的 ready 状态
    let rejectStale!: (err: Error) => void;
    let resolveFresh2!: (val: ListAgentModelsResult) => void;
    listAgentProfileModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectStale = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFresh2 = resolve;
          }),
      );
    let staleRejP!: Promise<ListAgentModelsResult | null>;
    let freshP2!: Promise<ListAgentModelsResult | null>;
    act(() => {
      staleRejP = raceHook.result.current.ensureProfileModels(62, false);
      freshP2 = raceHook.result.current.ensureProfileModels(62, true);
    });
    await act(async () => {
      resolveFresh2(freshData);
      await freshP2;
      rejectStale(new Error("stale fail"));
      expect(await staleRejP).toBeNull();
    });
    expect(raceHook.result.current.getCachedEntry(62)).toEqual({
      status: "ready",
      result: freshData,
      errorMessage: null,
    });
  });
});
