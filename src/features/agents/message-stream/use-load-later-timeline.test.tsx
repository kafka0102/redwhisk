import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type { ReadAgentTimelineResult } from "../agent-stream-types";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
  updateCachedSessionState,
} from "./message-stream-cache";
import { createInitialState } from "./message-stream-reducer";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";
import { useLoadLaterTimeline } from "./use-load-later-timeline";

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

function makeReadyState(
  overrides: Partial<MessageStreamState> = {},
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    hasLaterHistory: true,
    latestLogOffset: 200,
    ...overrides,
  };
}

describe("useLoadLaterTimeline", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    readAgentTimelineMock.mockReset();
  });

  it("loadLater 按 afterLogOffset 与 viewScope/subagentId 拉取并派发 APPEND_HISTORY", async () => {
    const dispatched: MessageStreamAction[] = [];
    const advanceLogOffset = vi.fn();
    const stateRef = {
      current: makeReadyState({
        viewScope: "subagent",
        subagentId: "sub-1",
      }),
    };
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          logOffset: 300,
          turnId: "t1",
          item: {
            type: "assistant_message",
            messageId: "m-300",
            subagentId: "sub-1",
            text: "newer",
          },
        },
      ],
      effort: null,
      model: null,
      hasEarlier: true,
      hasLater: true,
      windowStartOffset: 200,
      windowEndOffset: 350,
      logSizeBytes: 500,
      reasoningOmitted: true,
      subagentSummaries: [
        {
          subagentId: "sub-1",
          status: "running",
          latestSummary: "rg foo",
          startedAtMs: 10,
          endedAtMs: null,
          lastActivityOrder: 3,
        },
      ],
    });

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          viewScope: "subagent",
          subagentId: "sub-1",
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset,
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });

    expect(readAgentTimelineMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      afterLogOffset: 200,
      viewScope: "subagent",
      subagentId: "sub-1",
    });
    expect(dispatched[0]).toEqual({ type: "LOAD_LATER_START" });
    expect(dispatched[1]).toEqual({
      type: "APPEND_HISTORY",
      items: expect.any(Array),
      hasEarlier: true,
      windowStartOffset: 200,
      hasLater: true,
      windowEndOffset: 350,
      logSizeBytes: 500,
      reasoningOmitted: true,
      subagentSummaries: expect.any(Array),
    });
    expect(advanceLogOffset).toHaveBeenCalledWith(350);
  });

  it("loadLater 守卫阻止未初始化、无更多、空偏移、加载中及在途并发重复请求", async () => {
    const dispatched: MessageStreamAction[] = [];
    const deferred = createDeferred<ReadAgentTimelineResult>();
    readAgentTimelineMock.mockReturnValueOnce(deferred.promise);

    const stateRef = {
      current: makeReadyState({ isInitialized: false }),
    };

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          viewScope: "all",
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    act(() => {
      result.current.loadLater();
    });
    stateRef.current = makeReadyState({ hasLaterHistory: false });
    act(() => {
      result.current.loadLater();
    });
    stateRef.current = makeReadyState({ latestLogOffset: null });
    act(() => {
      result.current.loadLater();
    });
    stateRef.current = makeReadyState({ isLoadingLater: true });
    act(() => {
      result.current.loadLater();
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    stateRef.current = makeReadyState();
    act(() => {
      result.current.loadLater();
      result.current.loadLater();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    expect(readAgentTimelineMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      afterLogOffset: 200,
    });

    await act(async () => {
      deferred.resolve({
        items: [],
        effort: null,
        model: null,
        hasLater: true,
        windowEndOffset: 200,
      });
      await Promise.resolve();
    });

    // 非递增 windowEndOffset 触发单调性守卫，强制置 hasLater=false。
    expect(dispatched).toContainEqual(
      expect.objectContaining({
        type: "APPEND_HISTORY",
        hasLater: false,
      }),
    );
  });

  it("loadLater 遇 resetRequired 或请求失败时分别重水合或派发 LOAD_LATER_FAILED", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = {
      current: makeReadyState({ viewScope: "main" }),
    };
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        resetRequired: true,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: "high",
        model: "claude-test",
        windowEndOffset: 900,
        windowStartOffset: 500,
        hasEarlier: true,
        hasLater: false,
        logSizeBytes: 1024,
        reasoningOmitted: true,
        subagentSummaries: [],
      })
      .mockRejectedValueOnce(new Error("boom-later"));

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          viewScope: "main",
          readOnly: true,
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 10,
      viewScope: "main",
    });
    expect(dispatched).toContainEqual(
      expect.objectContaining({
        type: "HYDRATE",
        hasEarlier: true,
        windowStartOffset: 500,
        hasLater: false,
        windowEndOffset: 900,
        logSizeBytes: 1024,
        reasoningOmitted: true,
        viewScope: "main",
        readOnly: true,
      }),
    );

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(dispatched[dispatched.length - 1]).toEqual(
      expect.objectContaining({
        type: "LOAD_LATER_FAILED",
        error: expect.stringContaining("boom-later"),
      }),
    );
  });

  it("jumpToLatest 无游标重读尾窗并派发 HYDRATE，切换会话时丢弃过期响应", async () => {
    const dispatched: MessageStreamAction[] = [];
    const staleDeferred = createDeferred<ReadAgentTimelineResult>();
    const freshDeferred = createDeferred<ReadAgentTimelineResult>();
    const stateRef = {
      current: makeReadyState({ viewScope: "main" }),
    };

    updateCachedSessionState(1, 20, stateRef.current, false, "main", null);

    readAgentTimelineMock
      .mockReturnValueOnce(staleDeferred.promise)
      .mockReturnValueOnce(freshDeferred.promise);

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId,
          viewScope: "main",
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { initialProps: { sessionId: 10 }, wrapper },
    );

    act(() => {
      result.current.jumpToLatest();
    });
    expect(dispatched[0]).toEqual({ type: "JUMP_TO_LATEST_START" });

    rerender({ sessionId: 20 });

    act(() => {
      result.current.jumpToLatest();
    });

    await act(async () => {
      staleDeferred.resolve({
        items: [],
        effort: null,
        model: "stale-model",
        windowEndOffset: 100,
      });
      await Promise.resolve();
    });
    expect(
      dispatched.some(
        (action) => action.type === "HYDRATE" && action.model === "stale-model",
      ),
    ).toBe(false);

    await act(async () => {
      freshDeferred.resolve({
        items: [],
        effort: "medium",
        model: "fresh-model",
        windowEndOffset: 999,
        hasLater: false,
      });
      await Promise.resolve();
    });
    expect(dispatched).toContainEqual(
      expect.objectContaining({
        type: "HYDRATE",
        model: "fresh-model",
        windowEndOffset: 999,
        hasLater: false,
      }),
    );
    expect(getCachedSessionState(1, 20, "main", null)?.logOffset).toBe(999);
  });

  it("jumpToLatest 失败时派发 LOAD_LATER_FAILED 安全回落", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = { current: makeReadyState() };
    readAgentTimelineMock.mockRejectedValueOnce(new Error("jump-failed"));

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.jumpToLatest();
      await Promise.resolve();
    });

    expect(dispatched).toEqual([
      { type: "JUMP_TO_LATEST_START" },
      expect.objectContaining({
        type: "LOAD_LATER_FAILED",
        error: expect.stringContaining("jump-failed"),
      }),
    ]);
  });

  it("subagent 缺少 subagentId 时阻止 loadLater/jumpToLatest，且 jumpToLatest 在途去重、缺 windowEndOffset 时回退 fallback", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = { current: makeReadyState({ viewScope: "subagent" }) };

    const { result, rerender } = renderHook(
      ({
        viewScope,
        subagentId,
      }: {
        viewScope: "subagent" | "main";
        subagentId?: string | null;
      }) =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          viewScope,
          subagentId,
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => 777,
        }),
      {
        initialProps: {
          viewScope: "subagent" as "subagent" | "main",
          subagentId: "   " as string | null,
        },
        wrapper,
      },
    );

    act(() => {
      result.current.loadLater();
      result.current.jumpToLatest();
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    const deferred = createDeferred<ReadAgentTimelineResult>();
    readAgentTimelineMock.mockReturnValueOnce(deferred.promise);
    updateCachedSessionState(1, 10, stateRef.current, false, "main", null);

    rerender({ viewScope: "main", subagentId: null });
    act(() => {
      result.current.jumpToLatest();
      result.current.jumpToLatest();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: undefined,
      });
      await Promise.resolve();
    });
    expect(getCachedSessionState(1, 10, "main", null)?.logOffset).toBe(777);
  });

  it("切换会话时丢弃过期 loadLater 成功/失败 与 jumpToLatest 失败响应", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = { current: makeReadyState({ viewScope: "main" }) };
    const staleLaterResolve = createDeferred<ReadAgentTimelineResult>();
    const staleLaterReject = createDeferred<ReadAgentTimelineResult>();
    const staleJumpReject = createDeferred<ReadAgentTimelineResult>();

    readAgentTimelineMock
      .mockReturnValueOnce(staleLaterResolve.promise)
      .mockReturnValueOnce(staleLaterReject.promise)
      .mockReturnValueOnce(staleJumpReject.promise);

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId,
          viewScope: "main",
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { initialProps: { sessionId: 10 }, wrapper },
    );

    act(() => {
      result.current.loadLater();
    });
    rerender({ sessionId: 11 });
    await act(async () => {
      staleLaterResolve.resolve({ items: [], effort: null, model: null });
      await Promise.resolve();
    });

    act(() => {
      result.current.loadLater();
    });
    rerender({ sessionId: 12 });
    await act(async () => {
      staleLaterReject.reject(new Error("stale-later-err"));
      await Promise.resolve();
    });

    act(() => {
      result.current.jumpToLatest();
    });
    rerender({ sessionId: 13 });
    await act(async () => {
      staleJumpReject.reject(new Error("stale-jump-err"));
      await Promise.resolve();
    });

    expect(
      dispatched.some(
        (action) =>
          action.type === "APPEND_HISTORY" ||
          action.type === "LOAD_LATER_FAILED",
      ),
    ).toBe(false);
  });

  it("单调性守卫覆盖 hasLater=false 与缺失 windowEndOffset，且 subagent 有效 id 允许 jumpToLatest", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = {
      current: makeReadyState({
        viewScope: "subagent",
        subagentId: "sub-valid",
      }),
    };
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        hasLater: false,
        windowEndOffset: 999,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        hasLater: true,
        windowEndOffset: null,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 1000,
        hasLater: false,
      });

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 10,
          viewScope: "subagent",
          subagentId: "sub-valid",
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(dispatched[dispatched.length - 1]).toEqual(
      expect.objectContaining({ type: "APPEND_HISTORY", hasLater: false }),
    );

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(dispatched[dispatched.length - 1]).toEqual(
      expect.objectContaining({ type: "APPEND_HISTORY", hasLater: false }),
    );

    await act(async () => {
      result.current.jumpToLatest();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 10,
      viewScope: "subagent",
      subagentId: "sub-valid",
    });
  });
});
