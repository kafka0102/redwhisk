import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { listAgentProfileModels } from "../agent-session-commands";
import { useSingleWindowDraftModels } from "./use-single-window-draft-models";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
  };
});

const listModelsMock = vi.mocked(listAgentProfileModels);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "en", children });
}

function makeCatalog(
  modelIds: string[],
  options: {
    defaultModelId?: string;
    isReadOnly?: boolean;
    isFallback?: boolean;
  } = {},
): ListAgentModelsResult {
  return {
    models: modelIds.map((modelId, index) => ({
      modelId,
      isDefault: options.defaultModelId
        ? modelId === options.defaultModelId
        : index === 0,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: options.isReadOnly ?? false,
    ...(options.isFallback ? { isFallback: true } : {}),
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  };
}

describe("useSingleWindowDraftModels SWR cache (AC-08)", () => {
  beforeEach(() => {
    listModelsMock.mockReset();
  });

  it("重启水合时 0ms 秒显缓存模型与记住命中项且 isLoading=false，并在后台常规刷新后更新", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["cached-a", "cached-b"], {
        defaultModelId: "cached-a",
        isReadOnly: true,
      }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveRefresh: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, {
        agentProfileId: 101,
        modelId: "cached-b",
      });
    });

    // 同步首帧即命中持久化缓存，不进入阻塞 loading
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(result.current.browsingModelsEntry.isReadOnly).toBe(true);
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["cached-a", "cached-b"]);
    expect(result.current.selectedModelId).toBe("cached-b");
    expect(result.current.shouldIncludeModel).toBe(true);

    expect(listModelsMock).toHaveBeenCalledTimes(1);
    expect(listModelsMock).toHaveBeenCalledWith({
      projectId: 42,
      agentProfileId: 101,
    });

    await act(async () => {
      resolveRefresh?.(
        makeCatalog(["fresh-1", "fresh-2"], {
          defaultModelId: "fresh-2",
          isReadOnly: false,
        }),
      );
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.loaded).toBe(true);
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.isReadOnly).toBe(false);
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["fresh-1", "fresh-2"]);
    // 旧记住模型 cached-b 已从新列表移除，自动回落新默认项
    expect(result.current.selectedModelId).toBe("fresh-2");
    expect(result.current.shouldIncludeModel).toBe(false);
  });

  it("切换 Agent 时命中持久化缓存立即展示且清记住标记，并在后台常规刷新", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["agent1-a", "agent1-b"], { defaultModelId: "agent1-a" }),
    );
    writeCachedProfileModels(
      102,
      makeCatalog(["agent2-cached"], { defaultModelId: "agent2-cached" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveAgent2: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === 101) {
        return Promise.resolve(
          makeCatalog(["agent1-a", "agent1-b"], { defaultModelId: "agent1-a" }),
        );
      }
      return new Promise((resolve) => {
        resolveAgent2 = resolve;
      });
    });

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, {
        agentProfileId: 101,
        modelId: "agent1-b",
      });
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });
    expect(result.current.shouldIncludeModel).toBe(true);

    act(() => {
      result.current.handleActiveAgentChange(102);
    });

    expect(result.current.selectedProfileId).toBe(102);
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["agent2-cached"]);
    expect(result.current.selectedModelId).toBe("agent2-cached");
    expect(result.current.shouldIncludeModel).toBe(false);

    expect(listModelsMock).toHaveBeenCalledWith({
      projectId: 42,
      agentProfileId: 102,
    });

    await act(async () => {
      resolveAgent2?.(
        makeCatalog(["agent2-fresh"], { defaultModelId: "agent2-fresh" }),
      );
      await Promise.resolve();
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["agent2-fresh"]);
    expect(result.current.selectedModelId).toBe("agent2-fresh");
  });

  it("后台刷新期间用户手动选模型若仍在新列表中则保留，不被刷新覆盖", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["model-a", "model-b"], { defaultModelId: "model-a" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveRefresh: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    act(() => {
      result.current.handleSelectAgentAndModel(101, "model-b");
    });

    expect(result.current.selectedModelId).toBe("model-b");
    expect(result.current.shouldIncludeModel).toBe(true);

    await act(async () => {
      resolveRefresh?.(
        makeCatalog(["model-a", "model-b", "model-c"], {
          defaultModelId: "model-c",
        }),
      );
      await Promise.resolve();
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["model-a", "model-b", "model-c"]);
    expect(result.current.selectedModelId).toBe("model-b");
    expect(result.current.shouldIncludeModel).toBe(true);
  });

  it("后台刷新期间用户手选模型被新列表移除时回落默认且 shouldIncludeModel=false", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["model-a", "model-b"], { defaultModelId: "model-a" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveRefresh: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    act(() => {
      result.current.handleSelectAgentAndModel(101, "model-b");
    });

    expect(result.current.selectedModelId).toBe("model-b");
    expect(result.current.shouldIncludeModel).toBe(true);

    await act(async () => {
      resolveRefresh?.(
        makeCatalog(["model-c", "model-d"], { defaultModelId: "model-d" }),
      );
      await Promise.resolve();
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["model-c", "model-d"]);
    expect(result.current.selectedModelId).toBe("model-d");
    expect(result.current.shouldIncludeModel).toBe(false);
  });

  it("卸载后在途请求 resolve 不写入全局缓存，reject 不抛异常且不污染缓存", async () => {
    writeCachedProfileModels(
      102,
      makeCatalog(["old-cached"], { defaultModelId: "old-cached" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveCold: ((value: ListAgentModelsResult) => void) | undefined;
    let resolveCached: ((value: ListAgentModelsResult) => void) | undefined;
    let rejectPending: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === 101) {
        return new Promise((resolve) => {
          resolveCold = resolve;
        });
      }
      if (agentProfileId === 102) {
        return new Promise((resolve) => {
          resolveCached = resolve;
        });
      }
      return new Promise((_resolve, reject) => {
        rejectPending = reject;
      });
    });

    const { result, unmount } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    act(() => {
      result.current.handleActiveAgentChange(102);
    });
    act(() => {
      result.current.handleActiveAgentChange(103);
    });

    expect(listModelsMock).toHaveBeenCalledTimes(3);
    unmount();

    await act(async () => {
      resolveCold?.(
        makeCatalog(["late-cold"], { defaultModelId: "late-cold" }),
      );
      resolveCached?.(
        makeCatalog(["late-fresh"], { defaultModelId: "late-fresh" }),
      );
      rejectPending?.(new Error("late unmount fail"));
      await Promise.resolve();
    });

    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(101)).toBeNull();
    expect(readCachedProfileModels(102)?.models.map((m) => m.modelId)).toEqual([
      "old-cached",
    ]);
    expect(readCachedProfileModels(103)).toBeNull();
  });

  it("有缓存后台刷新失败时静默保留旧列表、error=null 且不触发无限循环重试", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["cached-keep"], { defaultModelId: "cached-keep" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    listModelsMock.mockRejectedValueOnce(new Error("background boom"));

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["cached-keep"]);
    expect(listModelsMock).toHaveBeenCalledTimes(1);
  });

  it("冷启动无缓存时加载中保持 isLoading=true，自动加载失败静默且不触发死循环", async () => {
    let rejectLoad: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    expect(result.current.browsingModelsEntry.isLoading).toBe(true);
    expect(result.current.browsingModelsEntry.models).toEqual([]);
    expect(result.current.selectedModelId).toBeNull();

    await act(async () => {
      rejectLoad?.(new Error("cold start fail"));
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.loaded).toBe(true);
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(result.current.browsingModelsEntry.models).toEqual([]);
    expect(listModelsMock).toHaveBeenCalledTimes(1);
  });

  it("手动 handleRefreshModels 发 forceRefresh=true，失败时保留旧模型列表并写入 error", async () => {
    listModelsMock.mockResolvedValueOnce(
      makeCatalog(["initial-model"], { defaultModelId: "initial-model" }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    let rejectManual: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockReset();
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectManual = reject;
        }),
    );

    act(() => {
      result.current.handleRefreshModels(101);
    });

    // 手动刷新期间保留已有模型，置 loading
    expect(result.current.browsingModelsEntry.isLoading).toBe(true);
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["initial-model"]);
    expect(listModelsMock).toHaveBeenCalledWith({
      projectId: 42,
      agentProfileId: 101,
      forceRefresh: true,
    });

    await act(async () => {
      rejectManual?.(new Error("manual refresh fail"));
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(result.current.browsingModelsEntry.loaded).toBe(true);
    expect(result.current.browsingModelsEntry.error).toBe(
      "manual refresh fail",
    );
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["initial-model"]);
  });

  it("isFallback=true 不覆写已有非空缓存，无缓存时展示但不落盘 localStorage", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["real-model"], { defaultModelId: "real-model" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === 101) {
        return Promise.resolve(
          makeCatalog(["fallback-static"], { isFallback: true }),
        );
      }
      return Promise.resolve(
        makeCatalog(["cold-fallback"], { isFallback: true }),
      );
    });

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["real-model"]);
    expect(readCachedProfileModels(101)?.models.map((m) => m.modelId)).toEqual([
      "real-model",
    ]);

    act(() => {
      result.current.handleActiveAgentChange(202);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["cold-fallback"]);
    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(202)).toBeNull();
  });

  it("resetForProject 清空会话态并忽略旧项目过期响应，为新项目重新发起刷新", async () => {
    let rejectProject42: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectProject42 = reject;
        }),
    );

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useSingleWindowDraftModels({ projectId }),
      { initialProps: { projectId: 42 }, wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    expect(listModelsMock).toHaveBeenCalledTimes(1);

    // 切项目 43，先 resetForProject，再 applyInitialProfile(101)
    listModelsMock.mockResolvedValueOnce(
      makeCatalog(["proj-43-model"], { defaultModelId: "proj-43-model" }),
    );
    act(() => {
      result.current.resetForProject();
    });
    rerender({ projectId: 43 });
    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    expect(listModelsMock).toHaveBeenCalledTimes(2);
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["proj-43-model"]);

    // 旧项目 42 延迟 reject 必须被忽略
    await act(async () => {
      rejectProject42?.(new Error("stale project 42 err"));
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["proj-43-model"]);
  });

  it("切回本项目中已自动失败过的 Agent 不重复发起请求", async () => {
    listModelsMock
      .mockRejectedValueOnce(new Error("agent 101 auto fail"))
      .mockResolvedValueOnce(makeCatalog(["agent-102"]));

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    act(() => {
      result.current.handleActiveAgentChange(102);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    act(() => {
      result.current.handleActiveAgentChange(101);
    });

    expect(listModelsMock).toHaveBeenCalledTimes(2);
    expect(result.current.browsingModelsEntry.error).toBeNull();
  });

  it("覆盖 applyInitialProfile(null)、已存在实例条目时重入与切换回加载中 Agent 不重复请求", async () => {
    let resolveAgent2: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === 101) {
        return Promise.resolve(makeCatalog(["agent1-model"]));
      }
      return new Promise((resolve) => {
        resolveAgent2 = resolve;
      });
    });

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    // 1. applyInitialProfile(null) 清空选中
    act(() => {
      result.current.applyInitialProfile(null, null);
    });
    expect(result.current.selectedProfileId).toBeNull();
    expect(result.current.selectedModelId).toBeNull();

    // 2. 先加载 101 后再次 applyInitialProfile(101) 复用实例内已有 models
    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });
    act(() => {
      result.current.applyInitialProfile(101, {
        agentProfileId: 101,
        modelId: "agent1-model",
      });
    });
    expect(result.current.selectedModelId).toBe("agent1-model");
    expect(result.current.shouldIncludeModel).toBe(true);

    // 3. 切到 102（加载中未完成），切回 101，再切回 102：existing 存在且 loaded=false，不得重复发起请求
    act(() => {
      result.current.handleActiveAgentChange(102);
    });
    expect(result.current.browsingModelsEntry.isLoading).toBe(true);
    act(() => {
      result.current.handleActiveAgentChange(101);
    });
    act(() => {
      result.current.handleActiveAgentChange(102);
    });
    expect(listModelsMock).toHaveBeenCalledTimes(2);
    expect(result.current.selectedModelId).toBeNull();

    await act(async () => {
      resolveAgent2?.(makeCatalog(["agent2-done"]));
      await Promise.resolve();
    });
    expect(result.current.selectedModelId).toBe("agent2-done");
  });

  it("实例内已有缓存模型时切换回该 Agent 保留非阻塞加载态并优先使用实例列表", async () => {
    writeCachedProfileModels(101, makeCatalog(["agent1-storage"]));
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveAgent1: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAgent1 = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);

    // 覆盖 storage 为新值，但 101 已在实例内（loaded=false）；切走再切回仍须使用实例内旧列表
    writeCachedProfileModels(101, makeCatalog(["agent1-other-storage"]));
    listModelsMock.mockResolvedValueOnce(makeCatalog(["agent2-ok"]));
    act(() => {
      result.current.handleActiveAgentChange(102);
    });
    act(() => {
      result.current.handleActiveAgentChange(101);
    });

    expect(result.current.selectedModelId).toBe("agent1-storage");
    expect(result.current.browsingModelsEntry.isLoading).toBe(false);

    await act(async () => {
      resolveAgent1?.(makeCatalog(["agent1-fresh"]));
      await Promise.resolve();
    });
    expect(result.current.selectedModelId).toBe("agent1-fresh");
  });

  it("未通过 applyInitialProfile 直接 handleSelectAgentAndModel 时命中持久化缓存且不阻塞 loading", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["cached-x", "cached-y"], { defaultModelId: "cached-x" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveLoad: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.handleSelectAgentAndModel(101, "cached-y");
    });

    expect(result.current.browsingModelsEntry.isLoading).toBe(false);
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["cached-x", "cached-y"]);

    await act(async () => {
      resolveLoad?.(
        makeCatalog(["cached-x", "cached-y"], { defaultModelId: "cached-x" }),
      );
      await Promise.resolve();
    });
    expect(result.current.browsingModelsEntry.loaded).toBe(true);
  });

  it("未手选时后台刷新若默认模型变更且旧默认仍在新列表则跟随新默认", async () => {
    writeCachedProfileModels(
      101,
      makeCatalog(["model-a", "model-b"], { defaultModelId: "model-a" }),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    let resolveRefresh: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    expect(result.current.selectedModelId).toBe("model-a");
    expect(result.current.shouldIncludeModel).toBe(false);

    await act(async () => {
      resolveRefresh?.(
        makeCatalog(["model-a", "model-b"], { defaultModelId: "model-b" }),
      );
      await Promise.resolve();
    });

    expect(result.current.selectedModelId).toBe("model-b");
    expect(result.current.shouldIncludeModel).toBe(false);
  });

  it("仅 projectId 变更时忽略旧项目在途 resolve 与 reject", async () => {
    let resolveStale: ((value: ListAgentModelsResult) => void) | undefined;
    let rejectStale: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === 101) {
        return new Promise((resolve) => {
          resolveStale = resolve;
        });
      }
      return new Promise((_resolve, reject) => {
        rejectStale = reject;
      });
    });

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useSingleWindowDraftModels({ projectId }),
      { initialProps: { projectId: 42 }, wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    act(() => {
      result.current.handleActiveAgentChange(102);
    });

    rerender({ projectId: 99 });

    await act(async () => {
      resolveStale?.(
        makeCatalog(["stale-proj-42"], { defaultModelId: "stale-proj-42" }),
      );
      rejectStale?.(new Error("stale-proj-42-err"));
      await Promise.resolve();
    });

    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(101)).toBeNull();
    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(result.current.browsingModelsEntry.loaded).toBe(false);
    expect(result.current.browsingModelsEntry.isLoading).toBe(true);
  });

  it("同项目并发刷新时忽略过期 seq 的 resolve 与 reject", async () => {
    let resolveFirst: ((value: ListAgentModelsResult) => void) | undefined;
    let rejectSecond: ((reason?: unknown) => void) | undefined;
    let callCount = 0;
    listModelsMock.mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (callCount === 2) {
        return new Promise((_resolve, reject) => {
          rejectSecond = reject;
        });
      }
      return Promise.resolve(
        makeCatalog(["latest-ok"], { defaultModelId: "latest-ok" }),
      );
    });

    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    act(() => {
      result.current.handleRefreshModels(101);
    });
    act(() => {
      result.current.handleRefreshModels(101);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });
    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["latest-ok"]);

    await act(async () => {
      resolveFirst?.(
        makeCatalog(["stale-seq-1"], { defaultModelId: "stale-seq-1" }),
      );
      rejectSecond?.(new Error("stale-seq-2-err"));
      await Promise.resolve();
    });

    expect(
      result.current.browsingModelsEntry.models.map((m) => m.modelId),
    ).toEqual(["latest-ok"]);
    expect(result.current.browsingModelsEntry.error).toBeNull();
    resetAgentProfileModelsMemoryCacheForTests();
    expect(readCachedProfileModels(101)?.models.map((m) => m.modelId)).toEqual([
      "latest-ok",
    ]);
  });

  it("卸载后手动刷新在途 reject 直接早退，不触发错误消息读取", async () => {
    let rejectManual: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectManual = reject;
        }),
    );

    const { result, unmount } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );

    act(() => {
      result.current.handleRefreshModels(101);
    });
    unmount();

    const readMessageSpy = vi.fn(() => "late manual error");
    const lateError = new Error("late manual error");
    Object.defineProperty(lateError, "message", { get: readMessageSpy });

    await act(async () => {
      rejectManual?.(lateError);
      await Promise.resolve();
    });

    expect(readMessageSpy).not.toHaveBeenCalled();
  });

  it("异步加载期间手选不在当前目录的自定义模型时不被默认模型覆盖", async () => {
    let resolveLoad: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const { result } = renderHook(
      () => useSingleWindowDraftModels({ projectId: 42 }),
      { wrapper },
    );
    act(() => {
      result.current.applyInitialProfile(101, null);
    });
    act(() => {
      result.current.handleSelectAgentAndModel(101, "custom-manual-x");
    });
    await act(async () => {
      resolveLoad?.(
        makeCatalog(["free-default"], { defaultModelId: "free-default" }),
      );
      await Promise.resolve();
    });
    expect(result.current.selectedModelId).toBe("custom-manual-x");
    expect(result.current.shouldIncludeModel).toBe(true);
  });
});
