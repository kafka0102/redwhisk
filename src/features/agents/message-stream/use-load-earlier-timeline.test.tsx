import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type { TimelineHistoryItem } from "../agent-stream-types";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
} from "./message-stream-cache";
import type { MessageStreamState } from "./message-stream-types";
import { useAgentMessageStream } from "./use-agent-message-stream";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: vi.fn(() => Promise.resolve(() => {})),
}));

import { subscribeAgentSessionStream } from "./agent-stream-events";
const subscribeMock = vi.mocked(subscribeAgentSessionStream);

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="zh">{children}</I18nProvider>;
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

function msg(id: string, text: string, logOffset: number): TimelineHistoryItem {
  return {
    logOffset,
    turnId: "turn-1",
    item: { type: "assistant_message", messageId: id, text },
  };
}

describe("useLoadEarlierTimeline 与缓存容量对齐", () => {
  beforeEach(() => {
    readAgentTimelineMock.mockReset();
    subscribeMock.mockClear();
    clearAgentMessageStreamCacheForTest();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
  });

  it("支持多页向上加载直到 hasEarlier=false 并防重入", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m3", "page3", 500)],
      effort: null,
      model: null,
      windowEndOffset: 500,
      windowStartOffset: 500,
      hasEarlier: true,
    });

    const { result } = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 701 }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(result.current.state.hasEarlierHistory).toBe(true);
    expect(result.current.state.earliestLogOffset).toBe(500);

    const page2 =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(page2.promise);

    act(() => {
      result.current.loadEarlier();
      result.current.loadEarlier();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);
    expect(readAgentTimelineMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 701,
      beforeLogOffset: 500,
    });
    expect(result.current.state.isLoadingEarlier).toBe(true);

    await act(async () => {
      page2.resolve({
        items: [msg("m2", "page2", 250)],
        effort: null,
        model: null,
        windowEndOffset: 250,
        windowStartOffset: 250,
        hasEarlier: true,
      });
      await page2.promise;
    });

    expect(result.current.state.isLoadingEarlier).toBe(false);
    expect(result.current.state.hasEarlierHistory).toBe(true);
    expect(result.current.state.earliestLogOffset).toBe(250);
    expect(
      result.current.state.entries
        .filter((e) => e.kind === "assistant_message")
        .map((e) => e.id),
    ).toEqual(["m2", "m3"]);

    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m1", "page1", 50)],
      effort: null,
      model: null,
      windowEndOffset: 50,
      hasEarlier: false,
    });

    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(result.current.state.hasEarlierHistory).toBe(false);
    });
    expect(
      result.current.state.entries
        .filter((e) => e.kind === "assistant_message")
        .map((e) => e.id),
    ).toEqual(["m1", "m2", "m3"]);

    // 已经没有更早记录时再次调用不应发请求
    act(() => {
      result.current.loadEarlier();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(3);
  });

  it("切换会话丢弃在途过期响应", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("a2", "a-latest", 400)],
      effort: null,
      model: null,
      windowEndOffset: 400,
      windowStartOffset: 400,
      hasEarlier: true,
    });

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentMessageStream({ projectId: 1, sessionId }),
      { wrapper, initialProps: { sessionId: 710 } },
    );

    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(400);
    });

    const stale =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({
        items: [msg("b1", "b-latest", 100)],
        effort: null,
        model: null,
        windowEndOffset: 100,
        hasEarlier: false,
      });
    act(() => {
      result.current.loadEarlier();
    });

    rerender({ sessionId: 711 });
    await waitFor(() => {
      expect(
        result.current.state.entries.some((entry) => entry.id === "b1"),
      ).toBe(true);
    });

    await act(async () => {
      stale.resolve({
        items: [msg("a1", "stale-a", 100)],
        effort: null,
        model: null,
        windowEndOffset: 100,
        hasEarlier: false,
      });
      await stale.promise;
    });

    expect(
      result.current.state.entries.some((entry) => entry.id === "a1"),
    ).toBe(false);
    expect(
      result.current.state.entries.some((entry) => entry.id === "b1"),
    ).toBe(true);
  });

  it("游标失效（resetRequired）回退全量 HYDRATE 且非递减游标终止分页", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m2", "old-window", 400)],
      effort: null,
      model: null,
      windowEndOffset: 400,
      windowStartOffset: 400,
      hasEarlier: true,
    });

    const { result } = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 720 }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(400);
    });

    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        resetRequired: true,
      })
      .mockResolvedValueOnce({
        items: [msg("fresh", "rehydrated", 200)],
        effort: null,
        model: null,
        windowEndOffset: 200,
        windowStartOffset: 200,
        hasEarlier: true,
      });

    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(
        result.current.state.entries.some((entry) => entry.id === "fresh"),
      ).toBe(true);
    });
    expect(result.current.state.earliestLogOffset).toBe(200);

    // 非递减边界（windowStartOffset === beforeLogOffset）应强制终止分页防止死循环
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("dup", "same-boundary", 200)],
      effort: null,
      model: null,
      windowStartOffset: 200,
      hasEarlier: true,
    });
    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(result.current.state.hasEarlierHistory).toBe(false);
    });
    expect(result.current.state.earliestLogOffset).toBeNull();
  });

  it("失败时记录 loadEarlierError 并支持重试，缓存恢复保留分页状态", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m2", "latest", 300)],
      effort: null,
      model: null,
      windowEndOffset: 300,
      windowStartOffset: 300,
      hasEarlier: true,
    });

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentMessageStream({ projectId: 1, sessionId }),
      { wrapper, initialProps: { sessionId: 730 } },
    );
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(300);
    });

    readAgentTimelineMock.mockRejectedValueOnce(new Error("boom"));
    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(result.current.state.loadEarlierError).toBeTruthy();
    });
    expect(result.current.state.isLoadingEarlier).toBe(false);
    expect(result.current.state.hasEarlierHistory).toBe(true);

    // 切走再切回：保留 hasEarlierHistory 与 earliestLogOffset，并清空错误瞬态
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
    });
    rerender({ sessionId: 731 });
    await waitFor(() => {
      expect(result.current.state.entries).toHaveLength(0);
    });

    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 300,
    });
    rerender({ sessionId: 730 });
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(300);
    });
    expect(result.current.state.hasEarlierHistory).toBe(true);
    expect(result.current.state.loadEarlierError).toBeNull();
  });

  it("message-stream-cache 支持同时保留 8 个会话不提前淘汰", async () => {
    readAgentTimelineMock.mockImplementation(async ({ sessionId }) => ({
      items: [msg(`m-${sessionId}`, `text-${sessionId}`, 100)],
      effort: null,
      model: null,
      windowEndOffset: 100,
    }));
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentMessageStream({ projectId: 1, sessionId }),
      { wrapper, initialProps: { sessionId: 801 } },
    );
    await waitFor(() => {
      expect(result.current.state.entries.some((e) => e.id === "m-801")).toBe(
        true,
      );
    });
    for (let id = 802; id <= 808; id += 1) {
      rerender({ sessionId: id });
      await waitFor(() => {
        expect(
          result.current.state.entries.some((e) => e.id === `m-${id}`),
        ).toBe(true);
      });
    }
    expect(getCachedSessionState(1, 801)).toBeDefined();
    expect(getCachedSessionState(1, 808)).toBeDefined();
  });

  it("未初始化、无更早历史、游标为 null/0 时 loadEarlier 不发请求，且 hasEarlier/windowStartOffset 双条件终止分页", async () => {
    const initDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(initDeferred.promise);

    const { result } = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 820 }),
      { wrapper },
    );
    // 未初始化
    act(() => {
      result.current.loadEarlier();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      initDeferred.resolve({
        items: [msg("m1", "init", 500)],
        effort: null,
        model: null,
        windowEndOffset: 500,
        windowStartOffset: 500,
        hasEarlier: true,
      });
      await initDeferred.promise;
    });

    // hasEarlier: false 但带更小 windowStartOffset -> 强制终止
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m0", "old-a", 300)],
      effort: null,
      model: null,
      windowStartOffset: 300,
      hasEarlier: false,
    });
    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(result.current.state.hasEarlierHistory).toBe(false);
    });
    expect(result.current.state.earliestLogOffset).toBeNull();

    // hasEarlier: true 但 windowStartOffset 为 null -> 强制终止
    act(() => {
      result.current.dispatch({
        type: "HYDRATE",
        items: [msg("m2", "reset", 400)],
        hasEarlier: true,
        windowStartOffset: 400,
      });
    });
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m1-b", "old-b", 200)],
      effort: null,
      model: null,
      windowStartOffset: null,
      hasEarlier: true,
    });
    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(result.current.state.hasEarlierHistory).toBe(false);
    });

    // 校验 4 个独立早退条件：分别单独击穿每个分支（其余条件全满足）
    const { useLoadEarlierTimeline } =
      await import("./use-load-earlier-timeline");
    const stateRef: { current: MessageStreamState } = {
      current: {
        ...result.current.state,
        isInitialized: false,
        hasEarlierHistory: true,
        earliestLogOffset: 100,
      },
    };
    const dispatchSpy = vi.fn();
    const { result: direct } = renderHook(
      () =>
        useLoadEarlierTimeline({
          projectId: 1,
          sessionId: 821,
          stateRef,
          dispatch: dispatchSpy,
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );
    const baseCalls = readAgentTimelineMock.mock.calls.length;

    // 分支 1：仅 isInitialized=false
    direct.current();
    // 分支 2：仅 hasEarlierHistory=false
    stateRef.current = {
      ...stateRef.current,
      isInitialized: true,
      hasEarlierHistory: false,
      earliestLogOffset: 100,
    };
    direct.current();
    // 分支 3：仅 beforeLogOffset=null（必须单独校验不会调用 readAgentTimeline！）
    const beforeNullCalls = readAgentTimelineMock.mock.calls.length;
    stateRef.current = {
      ...stateRef.current,
      isInitialized: true,
      hasEarlierHistory: true,
      earliestLogOffset: null,
    };
    direct.current();
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(beforeNullCalls);
    // 分支 4：仅 beforeLogOffset=0
    stateRef.current = {
      ...stateRef.current,
      isInitialized: true,
      hasEarlierHistory: true,
      earliestLogOffset: 0,
    };
    direct.current();
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(beforeNullCalls);

    expect(readAgentTimelineMock).toHaveBeenCalledTimes(baseCalls);
    expect(dispatchSpy).not.toHaveBeenCalled();

    // 分支 5：result.hasEarlier=true 且 windowStartOffset=null -> null < 100 在 JS 中为 true，必须靠 nextStart != null 守卫！
    stateRef.current = {
      ...stateRef.current,
      isInitialized: true,
      hasEarlierHistory: true,
      earliestLogOffset: 100,
    };
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("m-null-start", "null-start", 50)],
      effort: null,
      model: null,
      windowStartOffset: null,
      hasEarlier: true,
    });
    act(() => {
      direct.current();
    });
    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "PREPEND_HISTORY",
          hasEarlier: false,
          windowStartOffset: null,
        }),
      );
    });
  });

  it("readOnly=true 首开以及首开在途卸载均不订阅实时事件流", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("ro-1", "readonly", 100)],
      effort: null,
      model: null,
      windowEndOffset: 100,
    });
    const ro = renderHook(
      () =>
        useAgentMessageStream({ projectId: 1, sessionId: 830, readOnly: true }),
      { wrapper },
    );
    await waitFor(() => {
      expect(ro.result.current.state.isInitialized).toBe(true);
    });
    expect(subscribeMock).not.toHaveBeenCalled();
    ro.unmount();

    const pending =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(pending.promise);
    const live = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 831,
          readOnly: false,
        }),
      { wrapper },
    );
    live.unmount();
    await act(async () => {
      pending.resolve({
        items: [msg("live-1", "late", 100)],
        effort: null,
        model: null,
        windowEndOffset: 100,
      });
      await pending.promise;
    });
    expect(subscribeMock).not.toHaveBeenCalled();
  });

  it("覆盖 resetRequired 二次请求过期丢弃、windowEndOffset 缺省回退、loadEarlier/首开在途卸载 reject 与 readOnly 缓存重入", async () => {
    // 1. resetRequired 触发的二次 full 请求在途切换会话应丢弃
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("r1", "init", 400)],
      effort: null,
      model: null,
      windowEndOffset: 400,
      windowStartOffset: 400,
      hasEarlier: true,
    });
    const { result, rerender, unmount } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentMessageStream({ projectId: 1, sessionId }),
      { wrapper, initialProps: { sessionId: 840 } },
    );
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(400);
    });

    const staleFull =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        resetRequired: true,
      })
      .mockReturnValueOnce(staleFull.promise)
      .mockResolvedValueOnce({
        items: [msg("b-fresh", "b-latest", 120)],
        effort: null,
        model: null,
        windowEndOffset: 120,
        hasEarlier: false,
      });

    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledTimes(3);
    });
    rerender({ sessionId: 841 });
    await waitFor(() => {
      expect(
        result.current.state.entries.some((entry) => entry.id === "b-fresh"),
      ).toBe(true);
    });
    await act(async () => {
      staleFull.resolve({
        items: [msg("stale-full", "stale", 100)],
        effort: null,
        model: null,
        windowEndOffset: 100,
        hasEarlier: false,
      });
      await staleFull.promise;
    });
    expect(
      result.current.state.entries.some((entry) => entry.id === "stale-full"),
    ).toBe(false);

    // 2. resetRequired 的 full 响应缺少 windowEndOffset 时回退到 getFallbackOffset()
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("fb-init", "init", 400)],
      effort: null,
      model: null,
      windowEndOffset: 400,
      windowStartOffset: 400,
      hasEarlier: true,
    });
    rerender({ sessionId: 842 });
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(400);
    });
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        resetRequired: true,
      })
      .mockResolvedValueOnce({
        items: [msg("fb-rehydrated", "rehydrated", 200)],
        effort: null,
        model: null,
        hasEarlier: false,
      });
    act(() => {
      result.current.loadEarlier();
    });
    await waitFor(() => {
      expect(
        result.current.state.entries.some(
          (entry) => entry.id === "fb-rehydrated",
        ),
      ).toBe(true);
    });
    expect(getCachedSessionState(1, 842)?.logOffset).toBe(400);

    // 3. loadEarlier 在途切换会话后 reject 应静默忽略
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("rej-init", "init", 300)],
      effort: null,
      model: null,
      windowEndOffset: 300,
      windowStartOffset: 300,
      hasEarlier: true,
    });
    rerender({ sessionId: 843 });
    await waitFor(() => {
      expect(result.current.state.earliestLogOffset).toBe(300);
    });
    const staleReject =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock
      .mockReturnValueOnce(staleReject.promise)
      .mockResolvedValueOnce({
        items: [msg("rej-other", "other", 150)],
        effort: null,
        model: null,
        windowEndOffset: 150,
        hasEarlier: false,
      });
    act(() => {
      result.current.loadEarlier();
    });
    rerender({ sessionId: 844 });
    await waitFor(() => {
      expect(
        result.current.state.entries.some((entry) => entry.id === "rej-other"),
      ).toBe(true);
    });
    await act(async () => {
      staleReject.reject(new Error("stale-load-earlier-error"));
      await staleReject.promise.catch(() => {});
    });
    expect(result.current.state.loadEarlierError).toBeNull();

    // 4. hydrateInitialAgentTimeline 在途卸载后 reject 应静默忽略
    const staleInitReject =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(staleInitReject.promise);
    const lateRejectHook = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 845 }),
      { wrapper },
    );
    lateRejectHook.unmount();
    await act(async () => {
      staleInitReject.reject(new Error("stale-init-error"));
      await staleInitReject.promise.catch(() => {});
    });

    // 5. readOnly=true 缓存重入（以 readOnly=true 缓存后再次以 readOnly=true 挂载）直接返回，不重读不订阅
    unmount();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [msg("ro-cached-1", "ro-cached", 100)],
      effort: null,
      model: null,
      windowEndOffset: 100,
    });
    const roFirst = renderHook(
      () =>
        useAgentMessageStream({ projectId: 1, sessionId: 846, readOnly: true }),
      { wrapper },
    );
    await waitFor(() => {
      expect(roFirst.result.current.state.isInitialized).toBe(true);
    });
    roFirst.unmount();

    readAgentTimelineMock.mockClear();
    subscribeMock.mockClear();
    const roCached = renderHook(
      () =>
        useAgentMessageStream({ projectId: 1, sessionId: 846, readOnly: true }),
      { wrapper },
    );
    await waitFor(() => {
      expect(roCached.result.current.state.isInitialized).toBe(true);
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();
    expect(subscribeMock).not.toHaveBeenCalled();
    roCached.unmount();
  });
});
