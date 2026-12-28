import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import type { LastUsedAgentLaunchPreference } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { useRunAgentModel } from "./use-run-agent-model";

const { listModelsMock } = vi.hoisted(() => ({
  listModelsMock: vi.fn(),
}));

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentProfileModels: listModelsMock,
}));

function makeWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
  };
}

function makeModelsResult(
  models: Array<{ modelId: string; isDefault?: boolean }>,
  options?: { isReadOnly?: boolean; isFallback?: boolean },
) {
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
      supportsReasoningEffort: true,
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

describe("useRunAgentModel", () => {
  beforeEach(() => {
    listModelsMock.mockReset();
    listModelsMock.mockImplementation(
      async ({ agentProfileId }: { agentProfileId: number }) => {
        if (agentProfileId === 102) {
          return makeModelsResult([
            { modelId: "opencode-default", isDefault: true },
            { modelId: "opencode-paid", isDefault: false },
          ]);
        }
        return makeModelsResult([
          { modelId: "codex-default", isDefault: true },
          { modelId: "codex-alt", isDefault: false },
        ]);
      },
    );
  });

  it("omitting optional rememberedLaunch preserves baseline default selection and sets shouldSubmitModel=false", async () => {
    const { result } = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.selectedModelId).toBe("opencode-default");
    });

    expect(result.current.isTouched).toBe(false);
    expect(result.current.shouldSubmitModel).toBe(false);

    act(() => {
      result.current.selectModel("opencode-paid");
    });

    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.isTouched).toBe(true);
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("selects remembered model and marks shouldSubmitModel=true when rememberedLaunch matches", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.models).toHaveLength(2);
    });

    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.isTouched).toBe(false);
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("silently falls back to default model with shouldSubmitModel=false when remembered model is missing", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "deleted-model",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.models).toHaveLength(2);
    });

    expect(result.current.selectedModelId).toBe("opencode-default");
    expect(result.current.error).toBeNull();
    expect(result.current.shouldSubmitModel).toBe(false);
  });

  it("clears shouldSubmitModel and selects new agent default model when switching to another agent", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result, rerender } = renderHook(
      ({ agentProfileId }: { agentProfileId: number | null }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId,
          rememberedLaunch,
        }),
      {
        initialProps: { agentProfileId: 102 },
        wrapper: makeWrapper(),
      },
    );

    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-paid");
      expect(result.current.shouldSubmitModel).toBe(true);
    });

    rerender({ agentProfileId: 101 });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.selectedModelId).toBe("codex-default");
    });

    expect(result.current.shouldSubmitModel).toBe(false);

    act(() => {
      result.current.selectModel("codex-alt");
    });

    expect(result.current.selectedModelId).toBe("codex-alt");
    expect(result.current.shouldSubmitModel).toBe(true);
  });

  it("keeps remembered model when still present on refresh, and resets shouldSubmitModel when removed on refresh", async () => {
    const rememberedLaunch: LastUsedAgentLaunchPreference = {
      agentProfileId: 102,
      modelId: "opencode-paid",
    };

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-paid");
      expect(result.current.shouldSubmitModel).toBe(true);
    });

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([
        { modelId: "opencode-default", isDefault: true },
        { modelId: "opencode-paid", isDefault: false },
      ]),
    );
    act(() => {
      result.current.refreshModels();
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.selectedModelId).toBe("opencode-paid");
    expect(result.current.shouldSubmitModel).toBe(true);

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([{ modelId: "opencode-default", isDefault: true }]),
    );
    act(() => {
      result.current.refreshModels();
    });
    await waitFor(() => {
      expect(result.current.selectedModelId).toBe("opencode-default");
    });
    expect(result.current.shouldSubmitModel).toBe(false);
  });

  it("handles null agentProfileId and silences initial auto-load errors", async () => {
    const { result, rerender } = renderHook(
      ({ agentProfileId }: { agentProfileId: number | null }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId,
          rememberedLaunch: { agentProfileId: 102, modelId: "opencode-paid" },
        }),
      {
        initialProps: { agentProfileId: null as number | null },
        wrapper: makeWrapper(),
      },
    );

    expect(result.current.isLoading).toBe(false);
    expect(result.current.selectedModelId).toBeNull();
    expect(result.current.shouldSubmitModel).toBe(false);
    expect(listModelsMock).not.toHaveBeenCalled();

    const failReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(failReq.promise);
    rerender({ agentProfileId: 102 });

    await act(async () => {
      failReq.reject(new Error("catalog failed"));
      await failReq.promise.catch(() => undefined);
    });
    expect(result.current.isLoading).toBe(false);
    expect(listModelsMock).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    expect(result.current.models).toEqual([]);
    expect(result.current.shouldSubmitModel).toBe(false);
  });

  it("hydrates synchronously from persisted cache on first frame and refreshes in background without forceRefresh", async () => {
    const persisted = makeModelsResult([
      { modelId: "cached-default", isDefault: true },
      { modelId: "cached-paid", isDefault: false },
    ]);
    writeCachedProfileModels(102, persisted);
    resetAgentProfileModelsMemoryCacheForTests();

    const bgRequest = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(bgRequest.promise);

    const { result } = renderHook(
      () =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch: { agentProfileId: 102, modelId: "cached-paid" },
        }),
      { wrapper: makeWrapper() },
    );

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.models.map((item) => item.modelId)).toEqual([
      "cached-default",
      "cached-paid",
    ]);
    expect(result.current.selectedModelId).toBe("cached-paid");
    expect(result.current.shouldSubmitModel).toBe(true);
    expect(listModelsMock).toHaveBeenCalledWith({
      projectId: 1,
      agentProfileId: 102,
    });

    await act(async () => {
      bgRequest.resolve(
        makeModelsResult([
          { modelId: "cached-default", isDefault: true },
          { modelId: "cached-paid", isDefault: false },
          { modelId: "fresh-new", isDefault: false },
        ]),
      );
      await bgRequest.promise;
    });

    await waitFor(() => {
      expect(result.current.models.map((item) => item.modelId)).toEqual([
        "cached-default",
        "cached-paid",
        "fresh-new",
      ]);
    });
    expect(result.current.selectedModelId).toBe("cached-paid");
    expect(result.current.shouldSubmitModel).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("preserves user manual selection across background refresh if still present, and falls back if removed", async () => {
    writeCachedProfileModels(
      102,
      makeModelsResult([
        { modelId: "m-default", isDefault: true },
        { modelId: "m-keep", isDefault: false },
        { modelId: "m-drop", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const firstBg = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(firstBg.promise);

    const { result, unmount } = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    expect(result.current.selectedModelId).toBe("m-default");
    act(() => {
      result.current.selectModel("m-keep");
    });

    await act(async () => {
      firstBg.resolve(
        makeModelsResult([
          { modelId: "m-default", isDefault: true },
          { modelId: "m-keep", isDefault: false },
        ]),
      );
      await firstBg.promise;
    });

    expect(result.current.selectedModelId).toBe("m-keep");
    expect(result.current.isTouched).toBe(true);
    expect(result.current.shouldSubmitModel).toBe(true);
    unmount();

    const secondBg = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(secondBg.promise);

    const secondHook = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    act(() => {
      secondHook.result.current.selectModel("m-keep");
    });

    await act(async () => {
      secondBg.resolve(
        makeModelsResult([
          { modelId: "m-default", isDefault: true },
          { modelId: "m-brand-new", isDefault: false },
        ]),
      );
      await secondBg.promise;
    });

    expect(secondHook.result.current.selectedModelId).toBe("m-default");
    expect(secondHook.result.current.isTouched).toBe(false);
    expect(secondHook.result.current.shouldSubmitModel).toBe(false);
    secondHook.unmount();

    // 未手选时后台刷新变更默认项（旧默认仍在新列表）→ 选中项跟随新默认
    const thirdBg = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(thirdBg.promise);
    const thirdHook = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    expect(thirdHook.result.current.selectedModelId).toBe("m-default");
    await act(async () => {
      thirdBg.resolve(
        makeModelsResult([
          { modelId: "m-default", isDefault: false },
          { modelId: "m-brand-new", isDefault: true },
        ]),
      );
      await thirdBg.promise;
    });

    expect(thirdHook.result.current.selectedModelId).toBe("m-brand-new");
    expect(thirdHook.result.current.isTouched).toBe(false);
  });

  it("ignores fallback result when non-empty persisted cache exists and silences background refresh failure", async () => {
    writeCachedProfileModels(
      102,
      makeModelsResult([
        { modelId: "real-a", isDefault: true },
        { modelId: "real-b", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const fallbackReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(fallbackReq.promise);

    const first = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    await act(async () => {
      fallbackReq.resolve(
        makeModelsResult([{ modelId: "static-fallback", isDefault: true }], {
          isFallback: true,
        }),
      );
      await fallbackReq.promise;
    });
    expect(listModelsMock).toHaveBeenCalledTimes(1);
    expect(first.result.current.models.map((item) => item.modelId)).toEqual([
      "real-a",
      "real-b",
    ]);
    expect(
      readCachedProfileModels(102)?.models.map((item) => item.modelId),
    ).toEqual(["real-a", "real-b"]);
    first.unmount();

    const failBgReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(failBgReq.promise);
    const second = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    await act(async () => {
      failBgReq.reject(new Error("bg refresh boom"));
      await failBgReq.promise.catch(() => undefined);
    });
    expect(listModelsMock).toHaveBeenCalledTimes(2);
    expect(second.result.current.isLoading).toBe(false);
    expect(second.result.current.error).toBeNull();
    expect(second.result.current.models.map((item) => item.modelId)).toEqual([
      "real-a",
      "real-b",
    ]);
    expect(second.result.current.selectedModelId).toBe("real-a");
  });

  it("keeps existing models during manual refreshModels(forceRefresh:true) and exposes error on failure", async () => {
    writeCachedProfileModels(
      102,
      makeModelsResult([
        { modelId: "keep-a", isDefault: true },
        { modelId: "keep-b", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const initialBg = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(initialBg.promise);

    const { result } = renderHook(
      () => useRunAgentModel({ projectId: 1, agentProfileId: 102 }),
      { wrapper: makeWrapper() },
    );

    await act(async () => {
      initialBg.resolve(
        makeModelsResult([
          { modelId: "keep-a", isDefault: true },
          { modelId: "keep-b", isDefault: false },
        ]),
      );
      await initialBg.promise;
    });
    expect(listModelsMock).toHaveBeenCalledTimes(1);

    const manualRequest = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(manualRequest.promise);

    act(() => {
      result.current.refreshModels();
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.models.map((item) => item.modelId)).toEqual([
      "keep-a",
      "keep-b",
    ]);
    expect(listModelsMock).toHaveBeenLastCalledWith({
      projectId: 1,
      agentProfileId: 102,
      forceRefresh: true,
    });

    await act(async () => {
      manualRequest.reject(new Error("manual refresh failed"));
      await manualRequest.promise.catch(() => undefined);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toContain("manual refresh failed");
    expect(result.current.models.map((item) => item.modelId)).toEqual([
      "keep-a",
      "keep-b",
    ]);
    expect(result.current.selectedModelId).toBe("keep-a");
  });

  it("switches immediately to cached models for target profile and clears stale data when uncached", async () => {
    writeCachedProfileModels(
      102,
      makeModelsResult([
        { modelId: "p102-default", isDefault: true },
        { modelId: "p102-alt", isDefault: false },
      ]),
    );
    writeCachedProfileModels(
      103,
      makeModelsResult([
        { modelId: "p103-default", isDefault: true },
        { modelId: "p103-alt", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const p102Req = createDeferred<ReturnType<typeof makeModelsResult>>();
    const p103Req = createDeferred<ReturnType<typeof makeModelsResult>>();
    const p104Req = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockImplementation(
      ({ agentProfileId }: { agentProfileId: number }) => {
        if (agentProfileId === 102) return p102Req.promise;
        if (agentProfileId === 103) return p103Req.promise;
        return p104Req.promise;
      },
    );

    const { result, rerender } = renderHook(
      ({ agentProfileId }: { agentProfileId: number | null }) =>
        useRunAgentModel({ projectId: 1, agentProfileId }),
      {
        initialProps: { agentProfileId: 102 as number | null },
        wrapper: makeWrapper(),
      },
    );

    act(() => {
      result.current.selectModel("p102-alt");
    });
    expect(result.current.isTouched).toBe(true);

    rerender({ agentProfileId: 103 });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isTouched).toBe(false);
    expect(result.current.selectedModelId).toBe("p103-default");
    expect(result.current.models.map((item) => item.modelId)).toEqual([
      "p103-default",
      "p103-alt",
    ]);

    rerender({ agentProfileId: 104 });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isTouched).toBe(false);
    expect(result.current.selectedModelId).toBeNull();
    expect(result.current.models).toEqual([]);

    await act(async () => {
      p102Req.resolve(
        makeModelsResult([{ modelId: "stale-102", isDefault: true }]),
      );
      p103Req.resolve(
        makeModelsResult([{ modelId: "stale-103", isDefault: true }]),
      );
      p104Req.resolve(
        makeModelsResult([{ modelId: "fresh-104", isDefault: true }]),
      );
      await Promise.all([p102Req.promise, p103Req.promise, p104Req.promise]);
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.models.map((item) => item.modelId)).toEqual([
      "fresh-104",
    ]);
    expect(result.current.selectedModelId).toBe("fresh-104");
  });

  it("applies delayed rememberedLaunch without clearing user selection or refetching", async () => {
    writeCachedProfileModels(
      102,
      makeModelsResult([
        { modelId: "m-default", isDefault: true },
        { modelId: "m-remembered", isDefault: false },
        { modelId: "m-manual", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const bgReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(bgReq.promise);

    const { result, rerender } = renderHook(
      ({
        rememberedLaunch,
      }: {
        rememberedLaunch: LastUsedAgentLaunchPreference | null;
      }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 102,
          rememberedLaunch,
        }),
      {
        initialProps: {
          rememberedLaunch: null as LastUsedAgentLaunchPreference | null,
        },
        wrapper: makeWrapper(),
      },
    );

    expect(result.current.selectedModelId).toBe("m-default");
    expect(result.current.shouldSubmitModel).toBe(false);

    rerender({
      rememberedLaunch: { agentProfileId: 102, modelId: "m-remembered" },
    });
    expect(result.current.selectedModelId).toBe("m-remembered");
    expect(result.current.shouldSubmitModel).toBe(true);
    expect(listModelsMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.selectModel("m-manual");
    });

    rerender({
      rememberedLaunch: { agentProfileId: 102, modelId: "m-default" },
    });
    expect(result.current.selectedModelId).toBe("m-manual");
    expect(result.current.isTouched).toBe(true);
    expect(listModelsMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      bgReq.resolve(
        makeModelsResult([
          { modelId: "m-default", isDefault: true },
          { modelId: "m-remembered", isDefault: false },
          { modelId: "m-manual", isDefault: false },
        ]),
      );
      await bgReq.promise;
    });
    expect(result.current.selectedModelId).toBe("m-manual");
  });

  it("resets touched selection and error when switching projectId for the same agentProfileId", async () => {
    writeCachedProfileModels(
      105,
      makeModelsResult([
        { modelId: "p105-default", isDefault: true },
        { modelId: "p105-alt", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const p1BgReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    const p1RefreshReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    const p2BgReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    const p2RefreshReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockImplementation(
      ({
        projectId,
        forceRefresh,
      }: {
        projectId: number;
        forceRefresh?: boolean;
      }) => {
        if (projectId === 1) {
          return forceRefresh ? p1RefreshReq.promise : p1BgReq.promise;
        }
        return forceRefresh ? p2RefreshReq.promise : p2BgReq.promise;
      },
    );

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useRunAgentModel({ projectId, agentProfileId: 105 }),
      {
        initialProps: { projectId: 1 },
        wrapper: makeWrapper(),
      },
    );

    act(() => {
      result.current.selectModel("p105-alt");
    });
    expect(result.current.selectedModelId).toBe("p105-alt");
    expect(result.current.isTouched).toBe(true);

    act(() => {
      result.current.refreshModels();
    });
    await act(async () => {
      p1RefreshReq.reject(new Error("p1 manual refresh failed"));
      await p1RefreshReq.promise.catch(() => undefined);
    });
    expect(result.current.error).toBeTruthy();

    rerender({ projectId: 2 });
    expect(result.current.selectedModelId).toBe("p105-default");
    expect(result.current.isTouched).toBe(false);
    expect(result.current.error).toBeNull();

    act(() => {
      result.current.selectModel("p105-alt");
    });
    expect(result.current.selectedModelId).toBe("p105-alt");
    expect(result.current.isTouched).toBe(true);

    act(() => {
      result.current.refreshModels();
    });
    await act(async () => {
      p2RefreshReq.reject(new Error("p2 manual refresh failed"));
      await p2RefreshReq.promise.catch(() => undefined);
    });
    expect(result.current.error).toBeTruthy();

    await act(async () => {
      p1BgReq.resolve(
        makeModelsResult([{ modelId: "p105-stale-p1", isDefault: true }]),
      );
      p2BgReq.resolve(
        makeModelsResult([{ modelId: "p105-stale-p2", isDefault: true }]),
      );
      await Promise.all([p1BgReq.promise, p2BgReq.promise]);
    });
  });

  it("updates selection when rememberedLaunch switches between valid models or matches default", async () => {
    writeCachedProfileModels(
      106,
      makeModelsResult([
        { modelId: "m-default", isDefault: true },
        { modelId: "m-a", isDefault: false },
        { modelId: "m-b", isDefault: false },
      ]),
    );
    resetAgentProfileModelsMemoryCacheForTests();

    const bgReq = createDeferred<ReturnType<typeof makeModelsResult>>();
    listModelsMock.mockReturnValueOnce(bgReq.promise);

    const { result, rerender } = renderHook(
      ({
        rememberedLaunch,
      }: {
        rememberedLaunch: LastUsedAgentLaunchPreference | null;
      }) =>
        useRunAgentModel({
          projectId: 1,
          agentProfileId: 106,
          rememberedLaunch,
        }),
      {
        initialProps: {
          rememberedLaunch: null as LastUsedAgentLaunchPreference | null,
        },
        wrapper: makeWrapper(),
      },
    );

    expect(result.current.selectedModelId).toBe("m-default");
    expect(result.current.shouldSubmitModel).toBe(false);

    // 延迟到达的 rememberedLaunch 恰好等于默认模型时，shouldSubmitModel 由 false 变为 true
    rerender({
      rememberedLaunch: { agentProfileId: 106, modelId: "m-default" },
    });
    expect(result.current.selectedModelId).toBe("m-default");
    expect(result.current.shouldSubmitModel).toBe(true);

    // 从有效记住模型切换到另一有效模型时，selectedModelId 正确更新且 shouldSubmitModel 保持 true
    rerender({
      rememberedLaunch: { agentProfileId: 106, modelId: "m-a" },
    });
    expect(result.current.selectedModelId).toBe("m-a");
    expect(result.current.shouldSubmitModel).toBe(true);

    rerender({
      rememberedLaunch: { agentProfileId: 106, modelId: "m-b" },
    });
    expect(result.current.selectedModelId).toBe("m-b");
    expect(result.current.shouldSubmitModel).toBe(true);

    await act(async () => {
      bgReq.resolve(
        makeModelsResult([
          { modelId: "m-default", isDefault: true },
          { modelId: "m-a", isDefault: false },
          { modelId: "m-b", isDefault: false },
        ]),
      );
      await bgReq.promise;
    });
    expect(result.current.selectedModelId).toBe("m-b");
    expect(result.current.shouldSubmitModel).toBe(true);
  });
});
