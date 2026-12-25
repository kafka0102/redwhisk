import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  teamCollabConfirmReturnScrollKey,
} from "../../single-window/confirm-return-scroll-intent";
import {
  createTeamCollabReturnStateWriter,
  readTeamCollabReturnState,
  resetTeamCollabReturnStateCacheForTests,
  writeTeamCollabReturnState,
} from "./team-collab-return-state";
import {
  useTeamCollabReturnScroll,
  type UseTeamCollabReturnScrollInput,
} from "./use-team-collab-return-scroll";

const windowFocusState = vi.hoisted(() => ({
  focused: true,
  handler: null as ((event: { payload: boolean }) => void) | null,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(windowFocusState.focused),
    onFocusChanged: (cb: (event: { payload: boolean }) => void) => {
      windowFocusState.handler = cb;
      return Promise.resolve(() => {
        if (windowFocusState.handler === cb) windowFocusState.handler = null;
      });
    },
  }),
}));

interface ScrollNodeController {
  node: HTMLDivElement;
  getScrollTop: () => number;
  setScrollTop: (next: number) => void;
  setScrollHeight: (next: number) => void;
}

function createScrollNode(metrics: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): ScrollNodeController {
  const node = document.createElement("div");
  let scrollTop = metrics.scrollTop;
  let scrollHeight = metrics.scrollHeight;
  const clientHeight = metrics.clientHeight;
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = Math.max(
        0,
        Math.min(next, Math.max(0, scrollHeight - clientHeight)),
      );
    },
  });
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  return {
    node,
    getScrollTop: () => scrollTop,
    setScrollTop: (next) => {
      scrollTop = next;
    },
    setScrollHeight: (next) => {
      scrollHeight = next;
    },
  };
}

function emitWindowFocus(focused: boolean): void {
  windowFocusState.focused = focused;
  act(() => {
    windowFocusState.handler?.({ payload: focused });
  });
}

describe("useTeamCollabReturnScroll 守卫条件隔离", () => {
  let rafCallbacks = new Map<number, FrameRequestCallback>();
  let rafNextId = 1;
  let rafSpy: ReturnType<typeof vi.spyOn> | null = null;
  let cafSpy: ReturnType<typeof vi.spyOn> | null = null;

  function flushRaf(): void {
    const batch = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    act(() => {
      for (const [, cb] of batch) {
        cb(performance.now());
      }
    });
  }

  beforeEach(() => {
    resetTeamCollabReturnStateCacheForTests();
    resetConfirmReturnScrollIntentsForTests();
    windowFocusState.focused = true;
    windowFocusState.handler = null;
    rafCallbacks = new Map();
    rafNextId = 1;
    rafSpy = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((cb) => {
        const id = rafNextId;
        rafNextId += 1;
        rafCallbacks.set(id, cb);
        return id;
      });
    cafSpy = vi
      .spyOn(globalThis, "cancelAnimationFrame")
      .mockImplementation((id) => {
        rafCallbacks.delete(id);
      });
  });

  afterEach(() => {
    rafSpy?.mockRestore();
    cafSpy?.mockRestore();
    rafSpy = null;
    cafSpy = null;
    resetTeamCollabReturnStateCacheForTests();
    resetConfirmReturnScrollIntentsForTests();
    windowFocusState.focused = true;
    windowFocusState.handler = null;
  });

  it("runId 不变且从激活切为非激活时记录当前 scrollOffset（锁 L213 !isActive）", () => {
    const runId = 101;
    const scroll = createScrollNode({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: true,
          isRunning: false,
          isInitialized: true,
          contentVersion: "v1",
        },
      },
    );

    scroll.setScrollTop(245);
    expect(readTeamCollabReturnState(runId)).toBeNull();

    rerender({
      scrollRef,
      runId,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });

    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(245);
  });

  it("待确认消费 confirm_bottom 后不因内容增长继续自动滚底（锁 L309 autoScrollOnActivate）", () => {
    const runId = 102;
    const key = teamCollabConfirmReturnScrollKey(runId);
    const token = requestConfirmReturnScroll(key);
    const scroll = createScrollNode({
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: true,
          isRunning: true,
          isWaitingConfirmation: true,
          isInitialized: true,
          contentVersion: "v1",
        },
      },
    );
    flushRaf();

    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(token).toBeGreaterThan(0);
    expect(scroll.getScrollTop()).toBe(600);

    scroll.setScrollHeight(1400);
    rerender({
      scrollRef,
      runId,
      isActive: true,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: true,
      contentVersion: "v2",
    });
    flushRaf();

    expect(scroll.getScrollTop()).toBe(600);
  });

  it("非激活状态下窗口失焦不覆写已保存的 scrollOffset（锁 L259 if (isActive)）", () => {
    const runId = 103;
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(runId), {
      scrollOffset: 180,
    });
    const scroll = createScrollNode({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: true,
          isRunning: false,
          isInitialized: true,
          contentVersion: "v1",
        },
      },
    );
    flushRaf();

    expect(scroll.getScrollTop()).toBe(180);
    expect(windowFocusState.handler).not.toBeNull();

    rerender({
      scrollRef,
      runId,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(180);

    scroll.setScrollTop(50);
    emitWindowFocus(false);

    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(180);
  });

  it("非激活状态下初始化并推进 contentVersion 不提前消费 confirmToken 且不跳底（锁 L297 if (!isActive) return;）", () => {
    const runId = 104;
    const key = teamCollabConfirmReturnScrollKey(runId);
    const token = requestConfirmReturnScroll(key);
    const scroll = createScrollNode({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: false,
          isRunning: false,
          isInitialized: false,
          contentVersion: "v1",
        },
      },
    );

    rerender({
      scrollRef,
      runId,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });

    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(scroll.getScrollTop()).toBe(0);
  });

  it("非激活状态下卸载组件不覆写已保存的 scrollOffset（锁 L323 if (latest.isActive)）", () => {
    const runId = 105;
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(runId), {
      scrollOffset: 210,
    });
    const scroll = createScrollNode({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender, unmount } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: true,
          isRunning: false,
          isInitialized: true,
          contentVersion: "v1",
        },
      },
    );
    flushRaf();

    expect(scroll.getScrollTop()).toBe(210);

    rerender({
      scrollRef,
      runId,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(210);

    scroll.setScrollTop(40);
    unmount();

    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(210);
  });

  it("isSyncing=true 期间不提前消费 confirm_bottom token，转 false 后滚到最新底部并消费", () => {
    const runId = 106;
    const key = teamCollabConfirmReturnScrollKey(runId);
    const token = requestConfirmReturnScroll(key);
    const scroll = createScrollNode({
      scrollTop: 20,
      scrollHeight: 900,
      clientHeight: 300,
    });
    const scrollRef = { current: scroll.node };
    const { rerender } = renderHook(
      (props: UseTeamCollabReturnScrollInput) =>
        useTeamCollabReturnScroll(props),
      {
        initialProps: {
          scrollRef,
          runId,
          isActive: true,
          isRunning: false,
          isInitialized: true,
          isSyncing: true,
          contentVersion: "v1",
        },
      },
    );

    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(scroll.getScrollTop()).toBe(20);

    scroll.setScrollHeight(1400);
    rerender({
      scrollRef,
      runId,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      isSyncing: false,
      contentVersion: "v1",
    });
    flushRaf();

    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(scroll.getScrollTop()).toBe(1100);
    expect(readTeamCollabReturnState(runId)?.scrollOffset).toBe(1100);
  });

  it("省略 isSyncing 时默认 false，且原生焦点为 true 时即使 document.hasFocus()=false 也触发重聚焦滚底", () => {
    const originalHasFocus = Object.getOwnPropertyDescriptor(
      document,
      "hasFocus",
    );
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => false,
    });
    try {
      const runId = 107;
      const key = teamCollabConfirmReturnScrollKey(runId);
      windowFocusState.focused = false;
      const scroll = createScrollNode({
        scrollTop: 30,
        scrollHeight: 1000,
        clientHeight: 300,
      });
      const scrollRef = { current: scroll.node };
      renderHook(() =>
        useTeamCollabReturnScroll({
          scrollRef,
          runId,
          isActive: true,
          isRunning: false,
          isInitialized: true,
          contentVersion: "v1",
        }),
      );

      act(() => {
        requestConfirmReturnScroll(key);
      });
      flushRaf();
      expect(scroll.getScrollTop()).toBe(700);
      expect(peekConfirmReturnScrollToken(key)).toBeNull();

      // 失焦后重新挂起 token 并由原生窗口重聚焦恢复（document.hasFocus 仍为 false）
      scroll.setScrollTop(50);
      emitWindowFocus(false);
      act(() => {
        requestConfirmReturnScroll(key);
      });
      emitWindowFocus(true);
      flushRaf();
      expect(scroll.getScrollTop()).toBe(700);
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
    } finally {
      if (originalHasFocus) {
        Object.defineProperty(document, "hasFocus", originalHasFocus);
      } else {
        Reflect.deleteProperty(document, "hasFocus");
      }
    }
  });
});
