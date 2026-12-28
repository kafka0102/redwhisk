import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  readCachedProfileModels,
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import {
  listAgentProfileModels,
  type ListAgentModelsResult,
} from "../../../shared/commands/standalone-agent-session-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioAgentModelsCard } from "./studio-agent-models-card";
import { useStudioAgentModels } from "./use-studio-agent-models";

vi.mock(
  "../../../shared/commands/standalone-agent-session-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/commands/standalone-agent-session-commands")
      >();
    return {
      ...actual,
      listAgentProfileModels: vi.fn(),
    };
  },
);

const listModelsMock = vi.mocked(listAgentProfileModels);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

function makeCatalog(
  modelIds: string[],
  options: {
    supportsModelSwitching?: boolean;
    displayNames?: Record<string, string>;
    isFallback?: boolean;
  } = {},
): ListAgentModelsResult {
  return {
    models: modelIds.map((modelId) => ({
      modelId,
      ...(options.displayNames?.[modelId]
        ? { displayName: options.displayNames[modelId] }
        : {}),
      supportedReasoningEfforts: [],
    })),
    ...(options.isFallback ? { isFallback: true } : {}),
    capabilities: {
      modelTypeLabel: "Antigravity",
      canShowModel: true,
      supportsModelSwitching: options.supportsModelSwitching ?? true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  };
}

describe("useStudioAgentModels and StudioAgentModelsCard SWR cache (AC-09)", () => {
  beforeEach(() => {
    listModelsMock.mockReset();
  });

  it("重启后切到已有缓存的 profile 同步首帧返回 ready 与缓存结果，并在后台常规刷新", async () => {
    writeCachedProfileModels(
      10,
      makeCatalog(["gemini-cached"], {
        displayNames: { "gemini-cached": "Gemini Cached" },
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
      ({ id }: { id: number | null }) => useStudioAgentModels(id),
      { initialProps: { id: 10 as number | null }, wrapper },
    );

    expect(result.current.modelsState.status).toBe("ready");
    expect(result.current.modelsState.errorMessage).toBeNull();
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["gemini-cached"]);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={10}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("Gemini Cached")).toBeInTheDocument();
    expect(screen.queryByText("正在探测可用模型...")).not.toBeInTheDocument();

    expect(listModelsMock).toHaveBeenCalledWith({
      projectId: null,
      agentProfileId: 10,
      forceRefresh: false,
    });

    await act(async () => {
      resolveRefresh?.(
        makeCatalog(["gemini-fresh"], {
          displayNames: { "gemini-fresh": "Gemini Fresh" },
        }),
      );
      await Promise.resolve();
    });

    expect(result.current.modelsState.status).toBe("ready");
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["gemini-fresh"]);

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={10}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("Gemini Fresh")).toBeInTheDocument();
  });

  it("冷启动无缓存加载中渲染 modelsLoading，自动加载失败静默显示 modelsEmpty 且非 role=alert", async () => {
    let rejectLoad: ((reason?: unknown) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );

    const { result } = renderHook(() => useStudioAgentModels(20), { wrapper });

    expect(result.current.modelsState.status).toBe("loading");
    expect(result.current.modelsState.result).toBeNull();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={20}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("正在探测可用模型...")).toBeInTheDocument();

    await act(async () => {
      rejectLoad?.(new Error("auto probe boom"));
      await Promise.resolve();
    });

    expect(result.current.modelsState.status).toBe("ready");
    expect(result.current.modelsState.result).toBeNull();
    expect(result.current.modelsState.errorMessage).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={20}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("暂无可用模型列表")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("有缓存自动刷新失败时静默保持 ready 与旧缓存结果", async () => {
    writeCachedProfileModels(30, makeCatalog(["keep-model"]));
    resetAgentProfileModelsMemoryCacheForTests();
    listModelsMock.mockRejectedValueOnce(new Error("bg fail"));

    const { result } = renderHook(() => useStudioAgentModels(30), { wrapper });

    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.modelsState.status).toBe("ready");
    expect(result.current.modelsState.errorMessage).toBeNull();
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["keep-model"]);
  });

  it("手动 reprobeModels 期间与失败时均保留模型徽章并在下方展示 role=alert", async () => {
    writeCachedProfileModels(40, makeCatalog(["cached-badge"]));
    resetAgentProfileModelsMemoryCacheForTests();

    let rejectReprobe: ((reason?: unknown) => void) | undefined;
    listModelsMock
      .mockResolvedValueOnce(makeCatalog(["cached-badge"]))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectReprobe = reject;
          }),
      );

    const { result } = renderHook(() => useStudioAgentModels(40), { wrapper });
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      void result.current.reprobeModels(40);
    });

    expect(result.current.modelsState.status).toBe("loading");
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["cached-badge"]);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={40}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("cached-badge")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      rejectReprobe?.(new Error("manual reprobe error"));
      await Promise.resolve();
    });

    expect(result.current.modelsState.status).toBe("error");
    expect(result.current.modelsState.errorMessage).toBe(
      "manual reprobe error",
    );
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["cached-badge"]);

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={40}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    const badge = screen.getByText("cached-badge");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("manual reprobe error");
    expect(
      badge.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("无缓存手动 reprobeModels 失败时卡片展示 role=alert 错误文案", async () => {
    listModelsMock
      .mockRejectedValueOnce(new Error("auto silent"))
      .mockRejectedValueOnce(new Error("manual cold fail"));

    const { result } = renderHook(() => useStudioAgentModels(50), { wrapper });
    await waitFor(() => {
      expect(result.current.modelsState.status).toBe("ready");
      expect(result.current.modelsState.result).toBeNull();
    });

    await act(async () => {
      await result.current.reprobeModels(50);
    });

    expect(result.current.modelsState.status).toBe("error");
    expect(result.current.modelsState.result).toBeNull();
    expect(result.current.modelsState.errorMessage).toBe("manual cold fail");

    render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={50}
          modelsState={result.current.modelsState}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("manual cold fail");
  });

  it("reprobeModels 切到非当前且无缓存的 profile 时不会泄漏上一个 profile 的模型结果", async () => {
    let rejectReprobe: ((reason?: unknown) => void) | undefined;
    listModelsMock
      .mockResolvedValueOnce(makeCatalog(["active-model"]))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectReprobe = reject;
          }),
      );

    const { result, rerender } = renderHook(
      ({ id }: { id: number | null }) => useStudioAgentModels(id),
      { initialProps: { id: 60 as number | null }, wrapper },
    );
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      void result.current.reprobeModels(61);
    });

    await act(async () => {
      rejectReprobe?.(new Error("other fail"));
      await Promise.resolve();
    });

    // activeProfileId 仍为 60，modelsEntry 已切为 61，因此 modelsState 会从 60 的持久化缓存读取
    expect(result.current.modelsState.status).toBe("ready");
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["active-model"]);

    // 切到 61 后应看到 61 自身的错误状态且 result 为 null，不得串入 60 的 active-model
    listModelsMock.mockImplementationOnce(() => new Promise(() => {}));
    rerender({ id: 61 });
    expect(result.current.modelsState.status).toBe("error");
    expect(result.current.modelsState.result).toBeNull();
    expect(result.current.modelsState.errorMessage).toBe("other fail");
  });

  it("isFallback=true 不覆写旧缓存，卸载后晚到的 reprobe 响应不更新缓存", async () => {
    writeCachedProfileModels(70, makeCatalog(["real-model"]));
    resetAgentProfileModelsMemoryCacheForTests();

    listModelsMock.mockResolvedValueOnce(
      makeCatalog(["fallback-model"], { isFallback: true }),
    );

    const { result, unmount } = renderHook(() => useStudioAgentModels(70), {
      wrapper,
    });
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["real-model"]);
    expect(readCachedProfileModels(70)?.models.map((m) => m.modelId)).toEqual([
      "real-model",
    ]);

    let resolveLate: ((value: ListAgentModelsResult) => void) | undefined;
    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    );

    act(() => {
      void result.current.reprobeModels(70);
    });
    unmount();

    await act(async () => {
      resolveLate?.(makeCatalog(["late-after-unmount"]));
      await Promise.resolve();
    });

    expect(readCachedProfileModels(70)?.models.map((m) => m.modelId)).toEqual([
      "real-model",
    ]);
  });

  it("activeProfileId 为 null 时返回 idle 且不发起探测", () => {
    const { result } = renderHook(() => useStudioAgentModels(null), {
      wrapper,
    });

    expect(result.current.modelsState).toEqual({
      status: "idle",
      result: null,
      errorMessage: null,
    });
    expect(listModelsMock).not.toHaveBeenCalled();
  });

  it("reprobeModels 失败前卸载不会抛出异常或覆写缓存", async () => {
    writeCachedProfileModels(80, makeCatalog(["stable-model"]));
    resetAgentProfileModelsMemoryCacheForTests();

    let rejectLate: ((reason?: unknown) => void) | undefined;
    listModelsMock
      .mockResolvedValueOnce(makeCatalog(["stable-model"]))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
      );

    const { result, unmount } = renderHook(() => useStudioAgentModels(80), {
      wrapper,
    });
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      void result.current.reprobeModels(80);
    });
    unmount();

    await act(async () => {
      rejectLate?.(new Error("late fail"));
      await Promise.resolve();
    });

    expect(readCachedProfileModels(80)?.models.map((m) => m.modelId)).toEqual([
      "stable-model",
    ]);
  });

  it("自动加载失败时优先保留同 profile 的内存结果，且忽略同组件内过期 reprobe 成功响应", async () => {
    let resolvePending91: ((value: ListAgentModelsResult) => void) | undefined;
    let rejectRetry90: ((reason?: unknown) => void) | undefined;
    let resolveStaleReprobe:
      | ((value: ListAgentModelsResult) => void)
      | undefined;

    listModelsMock
      .mockResolvedValueOnce(
        makeCatalog(["fallback-mem"], { isFallback: true }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending91 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRetry90 = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleReprobe = resolve;
          }),
      )
      .mockResolvedValueOnce(makeCatalog(["latest-reprobe"]));

    const { result, rerender } = renderHook(
      ({ id }: { id: number | null }) => useStudioAgentModels(id),
      { initialProps: { id: 90 as number | null }, wrapper },
    );

    // 90 首次成功但为 fallback（未写持久化缓存，仅保存在 modelsEntryRef）
    await waitFor(() => {
      expect(
        result.current.modelsState.result?.models.map((m) => m.modelId),
      ).toEqual(["fallback-mem"]);
    });

    // 切到 91（挂起不更新 modelsEntryRef），立刻切回 90 并让自动加载失败：应保留 modelsEntryRef 中的 fallback-mem
    rerender({ id: 91 });
    rerender({ id: 90 });

    await act(async () => {
      rejectRetry90?.(new Error("retry 90 boom"));
      await Promise.resolve();
    });

    expect(result.current.modelsState.status).toBe("ready");
    expect(result.current.modelsState.errorMessage).toBeNull();
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["fallback-mem"]);

    // 连续触发两次 reprobe：先完成第二次，再 resolve 第一次，第一次必须被忽略
    act(() => {
      void result.current.reprobeModels(90);
    });
    await act(async () => {
      await result.current.reprobeModels(90);
    });
    await act(async () => {
      resolveStaleReprobe?.(makeCatalog(["stale-reprobe"]));
      resolvePending91?.(makeCatalog(["unused-91"]));
      await Promise.resolve();
    });

    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["latest-reprobe"]);
    expect(readCachedProfileModels(90)?.models.map((m) => m.modelId)).toEqual([
      "latest-reprobe",
    ]);
  });

  it("覆盖同 profile result=null 回退持久化缓存、过期 reprobe reject 忽略与卡片错误边界组合", async () => {
    let rejectStaleReprobe: ((reason?: unknown) => void) | undefined;
    listModelsMock
      .mockRejectedValueOnce(new Error("cold auto fail"))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectStaleReprobe = reject;
          }),
      )
      .mockResolvedValueOnce(makeCatalog(["fresh-after-stale-reject"]));

    const { result } = renderHook(() => useStudioAgentModels(95), { wrapper });
    await waitFor(() => {
      expect(result.current.modelsState.status).toBe("ready");
      expect(result.current.modelsState.result).toBeNull();
    });

    // 外部写入持久化缓存，此时 modelsEntryRef 中 95 的 result 为 null，reprobe 应回退读取持久化缓存
    writeCachedProfileModels(95, makeCatalog(["external-cached"]));
    act(() => {
      void result.current.reprobeModels(95);
    });
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["external-cached"]);

    // 再发一次 reprobe 并成功，随后让前一次 reject，不得覆写为 error
    await act(async () => {
      await result.current.reprobeModels(95);
    });
    await act(async () => {
      rejectStaleReprobe?.(new Error("stale reject must be ignored"));
      await Promise.resolve();
    });
    expect(result.current.modelsState.status).toBe("ready");
    expect(result.current.modelsState.errorMessage).toBeNull();
    expect(
      result.current.modelsState.result?.models.map((m) => m.modelId),
    ).toEqual(["fresh-after-stale-reject"]);

    // 卡片：status=ready 但带 errorMessage 时不显示 role=alert；status=error 但 errorMessage=null 时也不显示 role=alert
    const catalog = makeCatalog(["badge-only"]);
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={95}
          modelsState={{
            status: "ready",
            result: catalog,
            errorMessage: "ignored-when-ready",
          }}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("badge-only")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioAgentModelsCard
          profileId={95}
          modelsState={{
            status: "error",
            result: catalog,
            errorMessage: null,
          }}
          onReprobeModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("badge-only")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
