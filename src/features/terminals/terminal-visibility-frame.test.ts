import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTerminalViewStateWriter } from "../../shared/terminal/terminal-view-state";
import {
  attachTerminalVisibilityAndReturnScroll,
  createTerminalSurfaceReturnScrollController,
  useTerminalSurfaceReturnScroll,
} from "./terminal-surface-return-scroll";
import { createTerminalVisibilityFrameScheduler } from "./terminal-visibility-frame";
import type { TerminalLivePipeline } from "./terminal-live-pipeline";

interface RafQueueController {
  pendingCount: () => number;
  flushNextFrame: () => void;
  restore: () => void;
}

function installManualRafQueue(): RafQueueController {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  const requestSpy = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    });
  const cancelSpy = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation((id: number) => {
      callbacks.delete(id);
    });

  return {
    pendingCount: () => callbacks.size,
    flushNextFrame: () => {
      const batch = [...callbacks.entries()];
      callbacks.clear();
      act(() => {
        for (const [, callback] of batch) {
          callback(performance.now());
        }
      });
    },
    restore: () => {
      requestSpy.mockRestore();
      cancelSpy.mockRestore();
    },
  };
}

function createHost(width = 800, height = 400): HTMLElement {
  const host = document.createElement("div");
  let currentWidth = width;
  let currentHeight = height;
  Object.defineProperty(host, "offsetWidth", {
    configurable: true,
    get: () => currentWidth,
  });
  Object.defineProperty(host, "offsetHeight", {
    configurable: true,
    get: () => currentHeight,
  });
  return Object.assign(host, {
    setSize: (nextWidth: number, nextHeight: number) => {
      currentWidth = nextWidth;
      currentHeight = nextHeight;
    },
  });
}

function createVisibilityHarness(subscribe = true) {
  const host = createHost() as HTMLElement & {
    setSize: (width: number, height: number) => void;
  };
  const isActiveRef = { current: false };
  const isWindowFocusedRef = { current: true };
  let disposed = false;
  let phase: "idle" | "catchingUp" | "live" = "live";
  const becomeVisible = vi.fn().mockResolvedValue(undefined);
  const becomeHidden = vi.fn().mockResolvedValue(undefined);
  const syncSize = vi.fn();
  const setActive = vi.fn();
  const recreate = vi.fn();
  const syncStatusPoll = vi.fn();

  const terminal = {
    buffer: {
      active: {
        viewportY: 12,
        baseY: 20,
      },
    },
    scrollToLine: vi.fn(),
    scrollToBottom: vi.fn(),
    onScroll: vi.fn(() => ({ dispose: vi.fn() })),
  };

  const pipeline: TerminalLivePipeline = {
    getPhase: () => phase,
    setPhase: (next: "idle" | "catchingUp" | "live") => {
      phase = next;
    },
    getLatestSequence: () => 5,
    hasLoaded: () => true,
    becomeVisible,
    becomeHidden,
  } as unknown as TerminalLivePipeline;

  const attached = attachTerminalVisibilityAndReturnScroll({
    host,
    terminal: terminal as never,
    pipeline,
    viewStateKey: "term-raf-test",
    writer: createTerminalViewStateWriter("term-raf-test"),
    webglSession: { setActive, recreate },
    statusPoll: { sync: syncStatusPoll },
    isDisposed: () => disposed,
    isActiveRef,
    isWindowFocusedRef,
    syncSize,
  });
  if (subscribe) {
    attached.markOutputSubscribed();
  }

  return {
    attached,
    host,
    isActiveRef,
    isWindowFocusedRef,
    setDisposed: (next: boolean) => {
      disposed = next;
    },
    syncSize,
    setActive,
    recreate,
    syncStatusPoll,
    becomeVisible,
    becomeHidden,
  };
}

describe("terminal visibility sync restore and sleep-resume rAF scheduling", () => {
  let raf: RafQueueController;
  let visibilityState: DocumentVisibilityState = "visible";
  let resizeCallbacks: Array<() => void> = [];
  const originalResizeObserver = globalThis.ResizeObserver;

  const triggerResize = () => {
    act(() => {
      for (const callback of [...resizeCallbacks]) {
        callback();
      }
    });
  };

  beforeEach(() => {
    visibilityState = "visible";
    resizeCallbacks = [];
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resizeCallbacks.push(callback);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    raf = installManualRafQueue();
  });

  afterEach(() => {
    raf.restore();
    if (originalResizeObserver === undefined) {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver })
        .ResizeObserver;
    } else {
      vi.stubGlobal("ResizeObserver", originalResizeObserver);
    }
  });

  it("synchronously syncs size and activates WebGL on ordinary tab return and cancels pending sleep recreate", () => {
    const harness = createVisibilityHarness();

    // 若此前有休眠恢复排队，普通切回必须取消挂起 rAF 且不额外触发 recreate
    harness.isActiveRef.current = true;
    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.pendingCount()).toBe(1);

    harness.attached.controller.handleActiveChange(false, true);
    expect(harness.syncSize).toHaveBeenCalledTimes(1);
    expect(harness.setActive).toHaveBeenCalledWith(true);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(true);
    expect(harness.becomeVisible).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);

    raf.flushNextFrame();
    expect(harness.recreate).not.toHaveBeenCalled();

    // 未订阅输出时不执行 syncSize / setActive(true) / becomeVisible
    const unsubscribed = createVisibilityHarness(false);
    unsubscribed.isActiveRef.current = true;
    unsubscribed.attached.controller.handleActiveChange(false, true);
    expect(unsubscribed.syncSize).not.toHaveBeenCalled();
    expect(unsubscribed.setActive).not.toHaveBeenCalledWith(true);
    expect(unsubscribed.becomeVisible).not.toHaveBeenCalled();

    harness.attached.dispose();
    unsubscribed.attached.dispose();
  });

  it("runs useTerminalSurfaceReturnScroll in layout phase and calls handleActiveChange before useEffect", () => {
    const harness = createVisibilityHarness();
    let seenSyncSizeInEffect = 0;
    let seenSetActiveCallsInEffect: boolean[] = [];

    const origHandleActiveChange =
      harness.attached.controller.handleActiveChange;
    const handleActiveChangeSpy = vi.fn(
      (wasActive: boolean, isActive: boolean) => {
        harness.isActiveRef.current = isActive;
        origHandleActiveChange(wasActive, isActive);
      },
    );
    harness.attached.controller.handleActiveChange = handleActiveChangeSpy;

    const { rerender, unmount } = renderHook(
      (props: { isActive: boolean }) => {
        // 先注册 useEffect 探针：若 hook 退回 useEffect，此处观测到的 syncSize/setActive 必为空
        useEffect(() => {
          if (props.isActive) {
            seenSyncSizeInEffect = harness.syncSize.mock.calls.length;
            seenSetActiveCallsInEffect = harness.setActive.mock.calls.map(
              (call) => Boolean(call[0]),
            );
          }
        }, [props.isActive]);

        const result = useTerminalSurfaceReturnScroll({
          isActive: props.isActive,
          isWindowFocused: true,
        });
        result.controllerRef.current = harness.attached.controller;
        return result;
      },
      { initialProps: { isActive: false } },
    );

    rerender({ isActive: true });
    expect(seenSyncSizeInEffect).toBe(1);
    expect(seenSetActiveCallsInEffect).toContain(true);
    expect(handleActiveChangeSpy).toHaveBeenCalledWith(false, true);
    expect(raf.pendingCount()).toBe(0);

    unmount();
    harness.attached.dispose();
  });

  it("handles ResizeObserver across idle visible, pending sleep-resume Frame 1/2, and collapsed host", () => {
    // 1. 可见且无休眠调度在途：同步 syncSize + setActive(true) + becomeVisible，不排 rAF
    const hIdle = createVisibilityHarness();
    hIdle.isActiveRef.current = true;
    triggerResize();
    expect(hIdle.syncSize).toHaveBeenCalledTimes(1);
    expect(hIdle.setActive).toHaveBeenCalledWith(true);
    expect(hIdle.becomeVisible).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
    hIdle.attached.dispose();

    // 2a. 可见且休眠调度 Frame 1 在途：仅更新尺寸，不提前启 WebGL，flush 后仍执行 Frame 2 recreate
    resizeCallbacks = [];
    const hFrame1 = createVisibilityHarness();
    hFrame1.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.pendingCount()).toBe(1);

    triggerResize();
    expect(hFrame1.syncSize).toHaveBeenCalledTimes(1);
    expect(hFrame1.setActive).not.toHaveBeenCalledWith(true);
    expect(hFrame1.recreate).not.toHaveBeenCalled();

    raf.flushNextFrame();
    expect(hFrame1.setActive).not.toHaveBeenCalledWith(true);
    // 2b. 可见且休眠调度 Frame 2 在途：仅更新尺寸，不绕过 recreate
    triggerResize();
    expect(hFrame1.setActive).not.toHaveBeenCalledWith(true);
    raf.flushNextFrame();
    expect(hFrame1.setActive).toHaveBeenCalledWith(true);
    expect(hFrame1.recreate).toHaveBeenCalledTimes(1);
    hFrame1.attached.dispose();

    // 3. 宿主折叠为 0x0 且休眠调度在途：取消 rAF 并同步卸载 WebGL
    resizeCallbacks = [];
    const hHidden = createVisibilityHarness();
    hHidden.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.pendingCount()).toBe(1);

    hHidden.host.setSize(0, 0);
    triggerResize();
    expect(raf.pendingCount()).toBe(0);
    expect(hHidden.setActive).toHaveBeenCalledWith(false);
    raf.flushNextFrame();
    expect(hHidden.setActive).not.toHaveBeenCalledWith(true);
    expect(hHidden.recreate).not.toHaveBeenCalled();
    hHidden.attached.dispose();
  });

  it("keeps sleep-resume recreate WebGL on two-frame rAF and gates canReconcileReturnViewport via all 5 guards", () => {
    const harness = createVisibilityHarness();
    harness.isActiveRef.current = true;

    // 切到 hidden 同步卸 WebGL
    visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(harness.setActive).toHaveBeenCalledWith(false);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(false);

    // 恢复 visible：事件回调期零同步调 syncSize/setActive(true)/recreate
    harness.setActive.mockClear();
    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(harness.recreate).not.toHaveBeenCalled();
    // 守卫 1（!isRestorePending?.()）：Frame 1 未执行前不得执行聚焦对齐
    expect(harness.attached.controller.canReconcileReturnViewport()).toBe(
      false,
    );

    raf.flushNextFrame();
    expect(harness.syncSize).toHaveBeenCalledTimes(1);
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(harness.recreate).not.toHaveBeenCalled();
    expect(harness.attached.controller.canReconcileReturnViewport()).toBe(true);

    raf.flushNextFrame();
    expect(harness.setActive).toHaveBeenCalledWith(true);
    expect(harness.recreate).toHaveBeenCalledTimes(1);

    // Frame 1 -> Frame 2 之间切走：同步卸载 WebGL + 取消 Frame 2
    harness.setActive.mockClear();
    harness.recreate.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    raf.flushNextFrame();
    expect(raf.pendingCount()).toBe(1);
    harness.isActiveRef.current = false;
    harness.attached.controller.handleActiveChange(true, false);
    expect(harness.setActive).toHaveBeenCalledWith(false);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(false);
    expect(harness.becomeHidden).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
    raf.flushNextFrame();
    expect(harness.recreate).not.toHaveBeenCalled();

    // 直接调用 controller 省略 isRestorePending 时可对齐，且逐项独立隔离全部 5 个子条件
    const standaloneState = {
      restorePending: false,
      visible: true,
      focused: true,
      hasLoaded: true,
      phase: "live" as "idle" | "catchingUp" | "live",
    };
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const standalone = createTerminalSurfaceReturnScrollController({
      viewStateKey: "term-standalone",
      terminal: {
        scrollToBottom,
        scrollToLine,
        buffer: { active: { baseY: 20, viewportY: 12 } },
      },
      pipeline: {
        getPhase: () => standaloneState.phase,
        getLatestSequence: () => 5,
        hasLoaded: () => standaloneState.hasLoaded,
        becomeHidden: vi.fn().mockResolvedValue(undefined),
      },
      readHostSize: () => ({ width: 800, height: 400 }),
      isTerminalVisible: () => standaloneState.visible,
      isWindowFocused: () => standaloneState.focused,
      isRestorePending: () => standaloneState.restorePending,
      onSyncHiddenVisibility: vi.fn(),
      onSyncVisibleVisibility: vi.fn(),
    });
    expect(standalone.canReconcileReturnViewport()).toBe(true);
    // 1. !isRestorePending?.()
    standaloneState.restorePending = true;
    expect(standalone.canReconcileReturnViewport()).toBe(false);
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).not.toHaveBeenCalled();
    expect(scrollToLine).not.toHaveBeenCalled();
    standaloneState.restorePending = false;
    // 2. isTerminalVisible()
    standaloneState.visible = false;
    expect(standalone.canReconcileReturnViewport()).toBe(false);
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).not.toHaveBeenCalled();
    standaloneState.visible = true;
    // 3. isWindowFocused()
    standaloneState.focused = false;
    expect(standalone.canReconcileReturnViewport()).toBe(false);
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).not.toHaveBeenCalled();
    standaloneState.focused = true;
    // 4. pipeline.hasLoaded()
    standaloneState.hasLoaded = false;
    expect(standalone.canReconcileReturnViewport()).toBe(false);
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).not.toHaveBeenCalled();
    standaloneState.hasLoaded = true;
    // 5. pipeline.getPhase() !== "catchingUp"
    standaloneState.phase = "catchingUp";
    expect(standalone.canReconcileReturnViewport()).toBe(false);
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).not.toHaveBeenCalled();
    standaloneState.phase = "live";
    // 全部满足时聚焦重对齐生效
    standalone.handleWindowFocusChange(false, true);
    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    // !wasFocused：已聚焦再次通知 (true -> true) 不触发对齐
    standalone.handleWindowFocusChange(true, true);
    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    // isFocused：保持失焦 (false -> false) 不触发对齐
    standalone.handleWindowFocusChange(false, false);
    expect(scrollToBottom).toHaveBeenCalledTimes(1);

    harness.attached.dispose();
  });

  it("tracks isMeasurePending and isPending across all scheduler phases and preserves recreateWebgl on reschedule", () => {
    const frames: FrameRequestCallback[] = [];
    const cancelled: number[] = [];
    const onMeasureAndShow = vi.fn(() => false);
    const onActivateWebgl = vi.fn();

    const scheduler = createTerminalVisibilityFrameScheduler({
      requestFrame: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      cancelFrame: (id) => {
        cancelled.push(id);
      },
      onMeasureAndShow,
      onActivateWebgl,
    });

    // 初始：false / false
    expect(scheduler.isMeasurePending()).toBe(false);
    expect(scheduler.isPending()).toBe(false);

    // 调度后 Frame 1 前：true / true，onMeasureAndShow 返回 false 时中止 Frame 2
    scheduler.scheduleVisibleRestore({ recreateWebgl: true });
    expect(scheduler.isMeasurePending()).toBe(true);
    expect(scheduler.isPending()).toBe(true);
    frames[0]!(0);
    expect(onMeasureAndShow).toHaveBeenCalledTimes(1);
    expect(scheduler.isMeasurePending()).toBe(false);
    expect(scheduler.isPending()).toBe(false);
    expect(frames).toHaveLength(1);
    expect(onActivateWebgl).not.toHaveBeenCalled();

    // 重调度保留 recreateWebgl: true，并在 Frame 1 后 / Frame 2 前验证 false / true
    onMeasureAndShow.mockReturnValue(true);
    scheduler.scheduleVisibleRestore({ recreateWebgl: true });
    scheduler.scheduleVisibleRestore();
    expect(cancelled).toContain(2);
    expect(scheduler.isMeasurePending()).toBe(true);
    expect(scheduler.isPending()).toBe(true);

    frames[2]!(0);
    expect(scheduler.isMeasurePending()).toBe(false);
    expect(scheduler.isPending()).toBe(true);
    expect(frames).toHaveLength(4);

    frames[3]!(0);
    expect(scheduler.isMeasurePending()).toBe(false);
    expect(scheduler.isPending()).toBe(false);
    expect(onActivateWebgl).toHaveBeenCalledWith({ recreateWebgl: true });

    // cancel 后：false / false
    scheduler.scheduleVisibleRestore();
    expect(scheduler.isPending()).toBe(true);
    scheduler.cancel();
    expect(scheduler.isMeasurePending()).toBe(false);
    expect(scheduler.isPending()).toBe(false);
  });

  it("guards refreshLiveVisibility, Frame 1, Frame 2, and pointerenter when hidden or disposed", async () => {
    const harness = createVisibilityHarness();

    harness.host.dispatchEvent(new Event("pointerenter"));

    // Frame 1 时已取消激活：不调 syncSize 且不排 Frame 2
    harness.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    harness.isActiveRef.current = false;
    raf.flushNextFrame();
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);

    // Frame 2 时已取消激活：不启用 WebGL
    harness.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    raf.flushNextFrame();
    harness.isActiveRef.current = false;
    raf.flushNextFrame();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);

    // disposed guard in refreshLiveVisibility
    harness.setDisposed(true);
    harness.isActiveRef.current = true;
    harness.syncStatusPoll.mockClear();
    await harness.attached.refreshLiveVisibility();
    expect(harness.syncStatusPoll).not.toHaveBeenCalled();

    harness.attached.dispose();
  });

  it("isolates deferWebgl, output subscription, desiredVisible dedupe, and disposed Frame 1/2 guards", async () => {
    // 1. !shouldBeVisible 即使传 deferWebgl: true 也必须同步卸载 WebGL
    const h1 = createVisibilityHarness();
    h1.isActiveRef.current = false;
    await h1.attached.refreshLiveVisibility({ deferWebgl: true });
    expect(h1.setActive).toHaveBeenCalledWith(false);
    h1.attached.dispose();

    // 2. 省略 deferWebgl 且可见时立即启用 WebGL，且重复调用不重复 becomeVisible
    const h2 = createVisibilityHarness();
    h2.isActiveRef.current = true;
    await h2.attached.refreshLiveVisibility();
    expect(h2.setActive).toHaveBeenCalledWith(true);
    expect(h2.becomeVisible).toHaveBeenCalledTimes(1);
    await h2.attached.refreshLiveVisibility();
    expect(h2.becomeVisible).toHaveBeenCalledTimes(1);
    h2.attached.dispose();

    // 3. 未订阅输出时不触发 becomeVisible
    const h3 = createVisibilityHarness(false);
    h3.isActiveRef.current = true;
    await h3.attached.refreshLiveVisibility();
    expect(h3.becomeVisible).not.toHaveBeenCalled();
    h3.attached.dispose();

    // 4. Frame 1 时已 disposed（仍保持 isActiveRef=true）不执行 syncSize 且不排 Frame 2
    const h4 = createVisibilityHarness();
    h4.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    h4.setDisposed(true);
    raf.flushNextFrame();
    expect(h4.syncSize).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);
    h4.attached.dispose();

    // 5. Frame 2 时已 disposed（仍保持 isActiveRef=true）不启用 WebGL
    const h5 = createVisibilityHarness();
    h5.isActiveRef.current = true;
    document.dispatchEvent(new Event("visibilitychange"));
    raf.flushNextFrame();
    h5.setDisposed(true);
    raf.flushNextFrame();
    expect(h5.setActive).not.toHaveBeenCalledWith(true);
    h5.attached.dispose();
  });
});
