import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTerminalViewStateWriter } from "../../shared/terminal/terminal-view-state";
import {
  attachTerminalVisibilityAndReturnScroll,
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
  Object.defineProperty(host, "offsetWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(host, "offsetHeight", {
    configurable: true,
    get: () => height,
  });
  return host;
}

function createVisibilityHarness(subscribe = true) {
  const host = createHost();
  const isActiveRef = { current: false };
  const isWindowFocusedRef = { current: true };
  let disposed = false;
  const scrollToBottomOnReturnRef: { current: boolean | undefined } = {
    current: undefined,
  };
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
    scrollToBottomOnReturnRef,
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

describe("terminal visibility two-frame rAF scheduling", () => {
  let raf: RafQueueController;
  let visibilityState: DocumentVisibilityState = "visible";

  beforeEach(() => {
    visibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    raf = installManualRafQueue();
  });

  afterEach(() => {
    raf.restore();
  });

  it("defers syncSize and becomeVisible to Frame 1 and webgl activation to Frame 2", () => {
    const harness = createVisibilityHarness();

    harness.isActiveRef.current = true;
    harness.attached.controller.handleActiveChange(false, true, undefined);

    // commit 期零调用 syncSize / webglSession.setActive(true)
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(harness.becomeVisible).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(1);

    // Frame 1: syncSize + statusPoll.sync(true) + becomeVisible，仍未启用 WebGL
    raf.flushNextFrame();
    expect(harness.syncSize).toHaveBeenCalledTimes(1);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(true);
    expect(harness.becomeVisible).toHaveBeenCalledTimes(1);
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(raf.pendingCount()).toBe(1);

    // Frame 2: 确认仍可见后启用 WebGL
    raf.flushNextFrame();
    expect(harness.setActive).toHaveBeenCalledWith(true);
    expect(raf.pendingCount()).toBe(0);

    harness.attached.dispose();
  });

  it("cancels Frame 2 when deactivated between Frame 1 and Frame 2 and disables WebGL synchronously", () => {
    const harness = createVisibilityHarness();

    harness.isActiveRef.current = true;
    harness.attached.controller.handleActiveChange(false, true, undefined);
    raf.flushNextFrame();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(raf.pendingCount()).toBe(1);

    // Frame 1 -> Frame 2 之间切走：同步卸载 WebGL + 取消 Frame 2
    harness.isActiveRef.current = false;
    harness.attached.controller.handleActiveChange(true, false, undefined);
    expect(harness.setActive).toHaveBeenCalledWith(false);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(false);
    expect(harness.becomeHidden).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);

    raf.flushNextFrame();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);

    harness.attached.dispose();
  });

  it("schedules sleep resume recreate WebGL on Frame 2 and cancels synchronously on document hidden", () => {
    const harness = createVisibilityHarness();
    harness.isActiveRef.current = true;

    // 切到 hidden 同步卸 WebGL
    visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(harness.setActive).toHaveBeenCalledWith(false);
    expect(harness.syncStatusPoll).toHaveBeenCalledWith(false);

    // 恢复 visible：commit/事件回调期零同步调 syncSize/setActive(true)/recreate
    harness.setActive.mockClear();
    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(harness.recreate).not.toHaveBeenCalled();

    raf.flushNextFrame();
    expect(harness.syncSize).toHaveBeenCalledTimes(1);
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(harness.recreate).not.toHaveBeenCalled();

    raf.flushNextFrame();
    expect(harness.setActive).toHaveBeenCalledWith(true);
    expect(harness.recreate).toHaveBeenCalledTimes(1);

    harness.attached.dispose();
  });

  it("useTerminalSurfaceReturnScroll keeps handleActiveChange out of layout phase", () => {
    const harness = createVisibilityHarness();
    const { rerender, unmount } = renderHook(
      (props: { isActive: boolean }) => {
        const result = useTerminalSurfaceReturnScroll({
          isActive: props.isActive,
          isWindowFocused: true,
          scrollToBottomOnReturn: undefined,
        });
        result.controllerRef.current = harness.attached.controller;
        return result;
      },
      { initialProps: { isActive: false } },
    );

    rerender({ isActive: true });
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(harness.setActive).not.toHaveBeenCalledWith(true);
    expect(raf.pendingCount()).toBe(1);

    unmount();
    harness.attached.dispose();
    expect(raf.pendingCount()).toBe(0);
  });

  it("createTerminalVisibilityFrameScheduler aborts Frame 2 when hidden in Frame 1 and preserves recreateWebgl on reschedule", () => {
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

    // onMeasureAndShow 返回 false 时不排入 Frame 2 并清零 recreateWebgl
    scheduler.scheduleVisibleRestore({ recreateWebgl: true });
    expect(frames).toHaveLength(1);
    frames[0]!(0);
    expect(onMeasureAndShow).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    expect(onActivateWebgl).not.toHaveBeenCalled();

    // 重新调度若未传 recreateWebgl，保留先前的 recreateWebgl: true
    onMeasureAndShow.mockReturnValue(true);
    scheduler.scheduleVisibleRestore({ recreateWebgl: true });
    scheduler.scheduleVisibleRestore();
    expect(cancelled).toContain(2);
    frames[2]!(0);
    expect(frames).toHaveLength(4);
    frames[3]!(0);
    expect(onActivateWebgl).toHaveBeenCalledWith({ recreateWebgl: true });
  });

  it("guards refreshLiveVisibility, Frame 1, Frame 2, and pointerenter when hidden or disposed", async () => {
    const harness = createVisibilityHarness();

    // pointerenter while hidden does not throw or heal
    harness.host.dispatchEvent(new Event("pointerenter"));

    // Frame 1 when deactivated before flush does not syncSize or schedule Frame 2
    harness.isActiveRef.current = true;
    harness.attached.controller.handleActiveChange(false, true, undefined);
    harness.isActiveRef.current = false;
    raf.flushNextFrame();
    expect(harness.syncSize).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);

    // Frame 2 when deactivated without handleActiveChange does not activate WebGL
    harness.isActiveRef.current = true;
    harness.attached.controller.handleActiveChange(false, true, undefined);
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
    h4.attached.controller.handleActiveChange(false, true, undefined);
    h4.setDisposed(true);
    raf.flushNextFrame();
    expect(h4.syncSize).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);
    h4.attached.dispose();

    // 5. Frame 2 时已 disposed（仍保持 isActiveRef=true）不启用 WebGL
    const h5 = createVisibilityHarness();
    h5.isActiveRef.current = true;
    h5.attached.controller.handleActiveChange(false, true, undefined);
    // Frame 1 未执行前即便 pipeline 仍为 idle，也不得误判可消费 confirmReturnScroll
    expect(h5.attached.controller.canApplyConfirmReturnScroll()).toBe(false);
    raf.flushNextFrame();
    expect(h5.attached.controller.canApplyConfirmReturnScroll()).toBe(true);
    h5.setDisposed(true);
    raf.flushNextFrame();
    expect(h5.setActive).not.toHaveBeenCalledWith(true);
    h5.attached.dispose();
  });
});
