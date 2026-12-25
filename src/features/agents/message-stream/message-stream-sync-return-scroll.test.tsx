import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type {
  AgentStreamEventEnvelope,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "./agent-stream-events";
import { AgentSessionView } from "../session-pane/agent-session-view";
import {
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { MAX_HIDDEN_BUFFERED_EVENTS } from "./hidden-stream-buffer";
import { createInitialState } from "./message-stream-reducer";
import { useMessageStreamReturnScroll } from "./message-stream-return-scroll";
import {
  readMessageStreamReturnState,
  resetMessageStreamReturnStateCacheForTests,
} from "./message-stream-return-state";
import {
  clearAgentMessageStreamCacheForTest,
  useAgentMessageStream,
} from "./use-agent-message-stream";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentStreamEventEnvelope }) => void;
  }>,
  unlisten: vi.fn(),
  focusFocused: true,
  focusHandlers: [] as Array<(event: { payload: boolean }) => void>,
  focusUnsupported: false,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentStreamEventEnvelope }) => void,
    ) => {
      mocks.listeners.push({ eventName, callback });
      return Promise.resolve(mocks.unlisten);
    },
  ),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () =>
      mocks.focusUnsupported
        ? Promise.reject(new Error("no native window"))
        : Promise.resolve(mocks.focusFocused),
    onFocusChanged: (cb: (event: { payload: boolean }) => void) => {
      if (mocks.focusUnsupported) {
        return Promise.reject(new Error("no native window"));
      }
      mocks.focusHandlers.push(cb);
      return Promise.resolve(() => {
        const idx = mocks.focusHandlers.indexOf(cb);
        if (idx >= 0) mocks.focusHandlers.splice(idx, 1);
      });
    },
  }),
}));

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
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function createScrollContainer(metrics: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  const node = document.createElement("div");
  let currentScrollTop = metrics.scrollTop;
  let currentScrollHeight = metrics.scrollHeight;
  let currentClientHeight = metrics.clientHeight;
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => currentScrollTop,
    set: (value: number) => {
      const maxScrollTop = Math.max(
        0,
        currentScrollHeight - currentClientHeight,
      );
      currentScrollTop = Math.min(Math.max(0, value), maxScrollTop);
    },
  });
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => currentScrollHeight,
    set: (value: number) => {
      currentScrollHeight = value;
    },
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => currentClientHeight,
    set: (value: number) => {
      currentClientHeight = value;
    },
  });
  return {
    node,
    setScrollHeight: (value: number) => {
      currentScrollHeight = value;
    },
  };
}

function emitStreamEvent(
  projectId: number,
  sessionId: number,
  seq: number,
  text: string,
  logOffset?: number,
) {
  const envelope: AgentStreamEventEnvelope = {
    projectId,
    sessionId,
    seq,
    epoch: "epoch-sync",
    logOffset,
    event: {
      type: "timeline",
      item: {
        type: "assistant_message",
        messageId: `msg-${sessionId}-${seq}`,
        text,
      },
      seq,
      timestamp: seq,
    },
  };
  for (const listener of [...mocks.listeners]) {
    listener.callback({ payload: envelope });
  }
}

function emitNativeFocus(focused: boolean) {
  mocks.focusFocused = focused;
  act(() => {
    for (const handler of [...mocks.focusHandlers]) {
      handler({ payload: focused });
    }
  });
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

function historyItem(
  id: string,
  text: string,
  logOffset?: number,
): TimelineHistoryItem {
  return {
    item: {
      type: "assistant_message",
      messageId: id,
      text,
    },
    logOffset,
  };
}

describe("useAgentMessageStream 后台刷帧与 isSyncing 生命周期", () => {
  let originalRaf: typeof window.requestAnimationFrame;
  let originalCaf: typeof window.cancelAnimationFrame;
  let originalHasFocusDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalRaf = window.requestAnimationFrame;
    originalCaf = window.cancelAnimationFrame;
    originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "hasFocus",
    );
    mocks.listeners.length = 0;
    mocks.focusHandlers.length = 0;
    mocks.focusFocused = true;
    mocks.focusUnsupported = false;
    readAgentTimelineMock.mockReset();
    clearAgentMessageStreamCacheForTest();
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCaf;
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
    vi.useRealTimers();
    clearAgentMessageStreamCacheForTest();
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
  });

  it("窗口失焦时 scheduleFlush 走 setTimeout(16) 而非 rAF，且切回聚焦立即 flush 积压事件", async () => {
    vi.useFakeTimers();
    const rafMock = vi.fn((cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 5000),
    );
    window.requestAnimationFrame = rafMock;
    window.cancelAnimationFrame = (handle) => window.clearTimeout(handle);

    readAgentTimelineMock.mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 10,
    });

    const { result } = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 301 }),
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      mocks.listeners.filter(
        (item) => item.eventName === AGENT_SESSION_STREAM_EVENT,
      ),
    ).toHaveLength(1);
    expect(mocks.focusHandlers.length).toBeGreaterThan(0);

    // 聚焦态走 rAF
    act(() => {
      emitStreamEvent(1, 301, 1, "focused-msg", 11);
    });
    expect(rafMock).toHaveBeenCalledTimes(1);
    expect(result.current.state.entries).toHaveLength(0);

    // 窗口失焦后到达的事件走 setTimeout(16)，不再追加 rAF 调用；且聚焦->失焦后再发事件 16ms 落地
    rafMock.mockClear();
    emitNativeFocus(false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state.entries).toHaveLength(0);

    // 切回聚焦立即 flush 上一笔仍挂在 rAF 里的事件
    emitNativeFocus(true);
    expect(result.current.state.entries).toHaveLength(1);
    expect(result.current.state.entries[0].item).toMatchObject({
      text: "focused-msg",
    });

    // 再次失焦：新事件走 setTimeout(16) 且不调用 rAF
    rafMock.mockClear();
    emitNativeFocus(false);
    act(() => {
      emitStreamEvent(1, 301, 2, "bg-msg", 12);
    });
    expect(rafMock).not.toHaveBeenCalled();
    expect(result.current.state.entries).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    expect(result.current.state.entries).toHaveLength(2);
    expect(result.current.state.entries[1].item).toMatchObject({
      text: "bg-msg",
    });

    // 失焦后未到 16ms 时重聚焦，立即同步 flush
    act(() => {
      emitStreamEvent(1, 301, 3, "refocus-flush", 13);
    });
    expect(result.current.state.entries).toHaveLength(2);
    emitNativeFocus(true);
    expect(result.current.state.entries).toHaveLength(3);
    expect(result.current.state.entries[2].item).toMatchObject({
      text: "refocus-flush",
    });
  });

  it("缓存重入触发 replayAgentTimelineIncremental 在途期间 isSyncing=true，结束后恢复 false", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h1", "initial", 10)],
      effort: null,
      model: null,
      windowEndOffset: 10,
    });

    const first = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 302 }),
      { wrapper },
    );
    await waitFor(() => {
      expect(first.result.current.state.isInitialized).toBe(true);
    });
    expect(first.result.current.isSyncing).toBe(false);
    first.unmount();

    const replayDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(replayDeferred.promise);

    const second = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 302 }),
      { wrapper },
    );

    await waitFor(() => {
      expect(second.result.current.isSyncing).toBe(true);
    });

    await act(async () => {
      replayDeferred.resolve({
        items: [historyItem("h2", "replayed", 11)],
        effort: null,
        model: null,
        windowEndOffset: 11,
      });
      await replayDeferred.promise;
    });

    await waitFor(() => {
      expect(second.result.current.isSyncing).toBe(false);
    });
    expect(second.result.current.state.entries).toHaveLength(2);
  });

  it("隐藏期写 hiddenBufferRef 零重渲染且 hasPendingHiddenSync()=true；切回排空递增 syncVersion 并归零；溢出追平期间 isSyncing=true", async () => {
    vi.useFakeTimers();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h0", "seed", 1)],
      effort: null,
      model: null,
      windowEndOffset: 1,
    });

    let renderCount = 0;
    const { result, rerender } = renderHook(
      ({ isActive }: { isActive: boolean }) => {
        renderCount += 1;
        return useAgentMessageStream({
          projectId: 1,
          sessionId: 303,
          isActive,
        });
      },
      { wrapper, initialProps: { isActive: true } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(false);
    const initialSyncVersion = result.current.syncVersion;

    // 切后台收到事件 -> 零额外重渲染，isSyncing 保持 false，hasPendingHiddenSync() 为 true
    rerender({ isActive: false });
    const rendersBeforeHidden = renderCount;
    act(() => {
      emitStreamEvent(1, 303, 1, "hidden-1", 2);
      emitStreamEvent(1, 303, 2, "hidden-2", 3);
    });
    expect(renderCount).toBe(rendersBeforeHidden);
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(true);

    // 切回排空（未溢出） -> hasPendingHiddenSync()=false，syncVersion 递增且消息落地
    rerender({ isActive: true });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(false);
    expect(result.current.syncVersion).toBe(initialSyncVersion + 1);
    expect(result.current.state.entries).toHaveLength(3);

    // 切后台且溢出（> MAX_HIDDEN_BUFFERED_EVENTS），切回触发 runOverflowCatchup
    const catchupDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(catchupDeferred.promise);

    rerender({ isActive: false });
    const rendersBeforeOverflow = renderCount;
    act(() => {
      for (let i = 0; i <= MAX_HIDDEN_BUFFERED_EVENTS; i += 1) {
        emitStreamEvent(1, 303, 10 + i, `ov-${i}`, 10 + i);
      }
    });
    expect(renderCount).toBe(rendersBeforeOverflow);
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(true);

    rerender({ isActive: true });
    expect(result.current.isSyncing).toBe(true);

    await act(async () => {
      catchupDeferred.resolve({
        items: [historyItem("ov-final", "caught-up", 999)],
        effort: null,
        model: null,
        windowEndOffset: 999,
      });
      await catchupDeferred.promise;
    });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(false);
    expect(result.current.state.entries.some((e) => e.id === "ov-final")).toBe(
      true,
    );
  });

  it("runOverflowCatchup 在途再次切后台时取消追平并转交 hasPendingHiddenSync()=true", async () => {
    vi.useFakeTimers();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h0", "seed", 1)],
      effort: null,
      model: null,
      windowEndOffset: 1,
    });
    const { result, rerender } = renderHook(
      ({ isActive }: { isActive: boolean }) =>
        useAgentMessageStream({ projectId: 1, sessionId: 304, isActive }),
      { wrapper, initialProps: { isActive: true } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const catchupDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(catchupDeferred.promise);

    rerender({ isActive: false });
    act(() => {
      for (let i = 0; i <= MAX_HIDDEN_BUFFERED_EVENTS; i += 1) {
        emitStreamEvent(1, 304, 1 + i, `ov-${i}`, 2 + i);
      }
    });
    rerender({ isActive: true });
    expect(result.current.isSyncing).toBe(true);

    rerender({ isActive: false });
    await act(async () => {
      catchupDeferred.resolve({
        items: [historyItem("stale", "stale", 500)],
        effort: null,
        model: null,
        windowEndOffset: 500,
      });
      await catchupDeferred.promise;
    });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(true);
  });

  it("pendingEvents 排队后尚未 flush 时切后台，flush 静默写入 hiddenBufferRef 零重渲染且 hasPendingHiddenSync()=true；空队列重聚焦不误触发", async () => {
    vi.useFakeTimers();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h0", "seed", 1)],
      effort: null,
      model: null,
      windowEndOffset: 1,
    });
    let renderCount = 0;
    const { result, rerender } = renderHook(
      ({ isActive }: { isActive: boolean }) => {
        renderCount += 1;
        return useAgentMessageStream({
          projectId: 1,
          sessionId: 305,
          isActive,
        });
      },
      { wrapper, initialProps: { isActive: true } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    emitNativeFocus(false);
    act(() => {
      emitStreamEvent(1, 305, 1, "queued-before-hide", 2);
    });
    rerender({ isActive: false });
    const rendersBeforeFlush = renderCount;
    act(() => {
      vi.advanceTimersByTime(16);
    });
    expect(renderCount).toBe(rendersBeforeFlush);
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.hasPendingHiddenSync()).toBe(true);
    expect(result.current.state.entries).toHaveLength(1);

    // 切回排空 -> hasPendingHiddenSync()=false 且消息落地；空缓冲再切走切回不递增 syncVersion
    rerender({ isActive: true });
    expect(result.current.hasPendingHiddenSync()).toBe(false);
    expect(result.current.state.entries).toHaveLength(2);
    const settledSyncVersion = result.current.syncVersion;
    emitNativeFocus(true);
    rerender({ isActive: false });
    rerender({ isActive: true });
    expect(result.current.syncVersion).toBe(settledSyncVersion);
    expect(result.current.state.entries).toHaveLength(2);
  });

  it("原生焦点不可用且 document.hasFocus()=true 首帧挂载时不因 flushPendingRef 为空抛错", () => {
    mocks.focusUnsupported = true;
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => true,
    });
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
    });
    const { result, unmount } = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 307 }),
      { wrapper },
    );
    expect(result.current.state.isInitialized).toBe(false);
    unmount();
  });

  it("缓存重入 replayAgentTimelineIncremental 在途期间卸载或切换会话不回写 isSyncing", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h1", "initial", 10)],
      effort: null,
      model: null,
      windowEndOffset: 10,
    });
    const first = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 306 }),
      { wrapper },
    );
    await waitFor(() => {
      expect(first.result.current.state.isInitialized).toBe(true);
    });
    first.unmount();

    const replayDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(replayDeferred.promise);
    const second = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId: 306 }),
      { wrapper },
    );
    await waitFor(() => {
      expect(second.result.current.isSyncing).toBe(true);
    });
    second.unmount();
    await act(async () => {
      replayDeferred.resolve({
        items: [historyItem("h2", "late", 11)],
        effort: null,
        model: null,
        windowEndOffset: 11,
      });
      await replayDeferred.promise;
    });
    expect(second.result.current.state.entries).toHaveLength(1);
  });
});

describe("useMessageStreamReturnScroll 与 AgentSessionView isSyncing 防过早消费", () => {
  let rafCallbacks = new Map<number, FrameRequestCallback>();
  let rafNextId = 1;

  function flushRaf() {
    const batch = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    act(() => {
      for (const [, cb] of batch) {
        cb(performance.now());
      }
    });
  }

  beforeEach(() => {
    rafCallbacks = new Map();
    rafNextId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = rafNextId;
      rafNextId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks.delete(id);
    });
    mocks.focusFocused = true;
    mocks.focusUnsupported = false;
    mocks.focusHandlers.length = 0;
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetConfirmReturnScrollIntentsForTests();
    resetMessageStreamReturnStateCacheForTests();
  });

  it("isSyncing=true 期间不消费 confirm_bottom token，转 false 后滚到最新底部并落盘", () => {
    const sessionId = 401;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const { node, setScrollHeight } = createScrollContainer({
      scrollTop: 50,
      scrollHeight: 1000,
      clientHeight: 300,
    });
    const token = requestConfirmReturnScroll(key);
    const isPinnedRef = { current: false };

    const { rerender } = renderHook(
      (props: { isSyncing?: boolean; contentVersion: string }) => {
        const scrollRef = useRef<HTMLDivElement | null>(node);
        return useMessageStreamReturnScroll({
          scrollRef,
          isPinnedRef,
          sessionId,
          isActive: true,
          isTurnRunning: false,
          isInitialized: true,
          isSyncing: props.isSyncing,
          windowFocused: true,
          contentVersion: props.contentVersion,
        });
      },
      { initialProps: { isSyncing: true, contentVersion: "v1" } },
    );

    expect(node.scrollTop).toBe(50);
    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(isPinnedRef.current).toBe(false);

    // 模拟追平完成写入最新内容高度且 contentVersion 不变，仅 isSyncing 转 false
    setScrollHeight(1600);
    rerender({ isSyncing: false, contentVersion: "v1" });
    flushRaf();

    expect(node.scrollTop).toBe(1300);
    expect(isPinnedRef.current).toBe(true);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(readMessageStreamReturnState(sessionId)).toEqual({
      scrollOffset: 1300,
      wasTurnRunning: false,
    });
  });

  it("省略 isSyncing 时默认 false，保持既有同步消费语义", () => {
    const sessionId = 402;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const { node } = createScrollContainer({
      scrollTop: 10,
      scrollHeight: 900,
      clientHeight: 300,
    });
    requestConfirmReturnScroll(key);
    const isPinnedRef = { current: false };

    renderHook(() => {
      const scrollRef = useRef<HTMLDivElement | null>(node);
      return useMessageStreamReturnScroll({
        scrollRef,
        isPinnedRef,
        sessionId,
        isActive: true,
        isTurnRunning: false,
        isInitialized: true,
        windowFocused: true,
        contentVersion: "v1",
      });
    });
    flushRaf();

    expect(node.scrollTop).toBe(600);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
  });

  it("AgentSessionView 透传可选 stream.isSyncing 到 AgentMessageStreamView", async () => {
    const sessionId = 403;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const token = requestConfirmReturnScroll(key);
    const baseState = { ...createInitialState(), isInitialized: true };
    const dispatch = vi.fn();

    await withStreamScrollMetrics(
      { initialTop: 40, scrollHeight: 1200, clientHeight: 300 },
      (getTop) => {
        const { rerender, unmount } = render(
          <AgentSessionView
            projectId={1}
            sessionId={sessionId}
            agentType="codex"
            isActive
            stream={{ state: baseState, dispatch, isSyncing: true }}
          />,
          { wrapper },
        );
        expect(peekConfirmReturnScrollToken(key)).toBe(token);
        expect(getTop()).toBe(40);

        rerender(
          <AgentSessionView
            projectId={1}
            sessionId={sessionId}
            agentType="codex"
            isActive
            stream={{ state: baseState, dispatch, isSyncing: false }}
          />,
        );
        flushRaf();
        expect(peekConfirmReturnScrollToken(key)).toBeNull();
        expect(getTop()).toBe(900);
        unmount();
      },
    );
  });

  async function withStreamScrollMetrics(
    metrics: { initialTop: number; scrollHeight: number; clientHeight: number },
    fn: (getTop: () => number) => Promise<void> | void,
  ) {
    let currentTop = metrics.initialTop;
    const maxTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
    const descs = {
      scrollHeight: Object.getOwnPropertyDescriptor(
        HTMLDivElement.prototype,
        "scrollHeight",
      ),
      clientHeight: Object.getOwnPropertyDescriptor(
        HTMLDivElement.prototype,
        "clientHeight",
      ),
      scrollTop: Object.getOwnPropertyDescriptor(
        HTMLDivElement.prototype,
        "scrollTop",
      ),
    };
    const isStream = (el: HTMLElement) =>
      el.classList.contains("agents-message-stream__scroll");
    Object.defineProperty(HTMLDivElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return isStream(this) ? metrics.scrollHeight : 0;
      },
    });
    Object.defineProperty(HTMLDivElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return isStream(this) ? metrics.clientHeight : 0;
      },
    });
    Object.defineProperty(HTMLDivElement.prototype, "scrollTop", {
      configurable: true,
      get() {
        return isStream(this) ? currentTop : 0;
      },
      set(value: number) {
        if (isStream(this)) currentTop = Math.max(0, Math.min(value, maxTop));
      },
    });
    try {
      await fn(() => currentTop);
    } finally {
      for (const key of [
        "scrollHeight",
        "clientHeight",
        "scrollTop",
      ] as const) {
        if (descs[key]) {
          Object.defineProperty(HTMLDivElement.prototype, key, descs[key]);
        } else {
          Reflect.deleteProperty(HTMLDivElement.prototype, key);
        }
      }
    }
  }

  it("hasPendingHiddenSync 独立拦截 confirm_bottom 消费，syncVersion 推进且 getter 归零后立即滚底消费", async () => {
    const sessionId = 404;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const token = requestConfirmReturnScroll(key);
    let pendingHidden = true;
    const hasPendingHiddenSync = () => pendingHidden;
    const baseState = {
      ...createInitialState(),
      isInitialized: true,
    };
    const dispatch = vi.fn();

    await withStreamScrollMetrics(
      { initialTop: 30, scrollHeight: 1400, clientHeight: 300 },
      (getTop) => {
        const { rerender, unmount } = render(
          <AgentSessionView
            projectId={1}
            sessionId={sessionId}
            agentType="codex"
            isActive
            stream={{
              state: baseState,
              dispatch,
              isSyncing: false,
              hasPendingHiddenSync,
              syncVersion: 0,
            }}
          />,
          { wrapper },
        );

        // 首帧即满足 clientHeight=300 且 isSyncing=false，仅靠 hasPendingHiddenSync()=true 拦截 token 消费
        expect(peekConfirmReturnScrollToken(key)).toBe(token);
        expect(getTop()).toBe(30);

        // 模拟仅含控制事件的隐藏排空：entries 不变，仅 syncVersion 递增且 getter 转 false
        pendingHidden = false;
        rerender(
          <AgentSessionView
            projectId={1}
            sessionId={sessionId}
            agentType="codex"
            isActive
            stream={{
              state: baseState,
              dispatch,
              isSyncing: false,
              hasPendingHiddenSync,
              syncVersion: 1,
            }}
          />,
        );
        flushRaf();
        expect(peekConfirmReturnScrollToken(key)).toBeNull();
        expect(getTop()).toBe(1100);
        unmount();
      },
    );
  });

  async function seedCachedSession(sessionId: number) {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("h1", "seed", 1)],
      effort: null,
      model: null,
      windowEndOffset: 1,
    });
    const seed = renderHook(
      () => useAgentMessageStream({ projectId: 1, sessionId }),
      { wrapper },
    );
    await waitFor(() =>
      expect(seed.result.current.state.isInitialized).toBe(true),
    );
    seed.unmount();
  }

  it("AgentMessageStream 自包含入口透传 useAgentMessageStream 的 isSyncing", async () => {
    const sessionId = 405;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const replayDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    await seedCachedSession(sessionId);

    await withStreamScrollMetrics(
      { initialTop: 25, scrollHeight: 1200, clientHeight: 300 },
      async (getTop) => {
        readAgentTimelineMock.mockReturnValueOnce(replayDeferred.promise);
        const token = requestConfirmReturnScroll(key);
        const { AgentMessageStream } = await import("./agent-message-stream");
        const { container, unmount } = render(
          <AgentMessageStream projectId={1} sessionId={sessionId} />,
          { wrapper },
        );

        await waitFor(() => {
          expect(
            container
              .querySelector(".agents-message-stream")
              ?.getAttribute("data-initialized"),
          ).toBe("true");
        });
        // 首帧及追平在途均已满足 clientHeight=300 与 isInitialized=true，仅靠 isSyncing=true 拦截消费
        expect(peekConfirmReturnScrollToken(key)).toBe(token);
        expect(getTop()).toBe(25);

        await act(async () => {
          replayDeferred.resolve({
            items: [historyItem("h2", "replayed", 2)],
            effort: null,
            model: null,
            windowEndOffset: 2,
          });
          await replayDeferred.promise;
        });
        flushRaf();
        await waitFor(() => {
          expect(peekConfirmReturnScrollToken(key)).toBeNull();
        });
        expect(getTop()).toBe(900);
        unmount();
      },
    );
  });

  it("replay 在途切换 readOnly: false -> true 后 isSyncing 归零并消费 confirm_bottom", async () => {
    const sessionId = 406;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const replay =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    const { node } = createScrollContainer({
      scrollTop: 25,
      scrollHeight: 1200,
      clientHeight: 300,
    });
    await seedCachedSession(sessionId);
    readAgentTimelineMock.mockReturnValueOnce(replay.promise);
    const token = requestConfirmReturnScroll(key);
    const { result, rerender, unmount } = renderHook(
      (readOnly: boolean) => {
        const stream = useAgentMessageStream({
          projectId: 1,
          sessionId,
          readOnly,
        });
        const scrollRef = useRef<HTMLDivElement | null>(node);
        const isPinnedRef = useRef(false);
        useMessageStreamReturnScroll({
          scrollRef,
          isPinnedRef,
          sessionId,
          isActive: true,
          isTurnRunning: false,
          isInitialized: stream.state.isInitialized,
          isSyncing: stream.isSyncing,
          windowFocused: true,
          contentVersion: String(stream.state.entries.length),
        });
        return stream;
      },
      { wrapper, initialProps: false },
    );
    await waitFor(() => expect(result.current.isSyncing).toBe(true));
    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(node.scrollTop).toBe(25);
    const roTimeline =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(roTimeline.promise);
    rerender(true);
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.state.isInitialized).toBe(false);
    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(node.scrollTop).toBe(25);
    await act(async () => {
      roTimeline.resolve({
        items: [historyItem("h2", "ro", 2)],
        effort: null,
        model: null,
        windowEndOffset: 2,
      });
      await roTimeline.promise;
    });
    await waitFor(() => expect(result.current.state.isInitialized).toBe(true));
    flushRaf();
    expect(result.current.state.entries.map((e) => e.id)).toEqual(["h2"]);
    expect(result.current.isSyncing).toBe(false);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(node.scrollTop).toBe(900);
    await act(async () => {
      replay.resolve({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 2,
      });
      await replay.promise;
    });
    expect(result.current.isSyncing).toBe(false);
    unmount();
  });
});
