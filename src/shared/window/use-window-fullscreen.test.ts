import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FULLSCREEN_TRANSITION_RECHECK_MS,
  useWindowFullscreen,
} from "./use-window-fullscreen";

const mocks = vi.hoisted(() => ({
  isFullscreen: vi.fn<() => Promise<boolean>>(),
  onResizedHandler: null as (() => void) | null,
  onResizedPromise: null as Promise<() => void> | null,
  shouldThrow: false,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => {
    if (mocks.shouldThrow) {
      throw new Error("window unavailable");
    }

    return {
      isFullscreen: mocks.isFullscreen,
      onResized: (handler: () => void) => {
        mocks.onResizedHandler = handler;
        if (mocks.onResizedPromise) {
          return mocks.onResizedPromise;
        }
        return Promise.resolve(mocks.unlisten);
      },
    };
  },
}));

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useWindowFullscreen", () => {
  beforeEach(() => {
    mocks.isFullscreen.mockReset();
    mocks.isFullscreen.mockResolvedValue(false);
    mocks.onResizedHandler = null;
    mocks.onResizedPromise = null;
    mocks.shouldThrow = false;
    mocks.unlisten.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    mocks.shouldThrow = false;
  });

  it("初始同步 isFullscreen() 为 true 或 false", async () => {
    mocks.isFullscreen.mockResolvedValueOnce(true);

    const { result, unmount } = renderHook(() => useWindowFullscreen());
    await settle();
    expect(result.current).toBe(true);
    unmount();

    mocks.isFullscreen.mockResolvedValueOnce(false);
    const second = renderHook(() => useWindowFullscreen());
    await settle();
    expect(second.result.current).toBe(false);
    second.unmount();
  });

  it("onResized 触发时立即重新查询并同步全屏状态", async () => {
    mocks.isFullscreen.mockResolvedValueOnce(false);

    const { result } = renderHook(() => useWindowFullscreen());
    await settle();
    expect(result.current).toBe(false);

    mocks.isFullscreen.mockResolvedValueOnce(true);
    act(() => {
      mocks.onResizedHandler?.();
    });
    await settle();
    expect(result.current).toBe(true);
  });

  it("退出全屏动画期间立即查询仍为 true 时，延迟复核会回落为 false", async () => {
    vi.useFakeTimers();
    mocks.isFullscreen
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    const { result } = renderHook(() => useWindowFullscreen());
    await settle();
    expect(result.current).toBe(true);

    act(() => {
      mocks.onResizedHandler?.();
    });
    await settle();
    expect(result.current).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FULLSCREEN_TRANSITION_RECHECK_MS);
    });
    await settle();
    expect(result.current).toBe(false);
  });

  it("仅 window resize 事件触发时也能同步全屏状态", async () => {
    mocks.isFullscreen.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const { result } = renderHook(() => useWindowFullscreen());
    await settle();
    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await settle();
    expect(result.current).toBe(true);
  });

  it("乱序异步 resolve 时较早的慢请求不会覆盖较新的结果", async () => {
    let resolveFirst!: (value: boolean) => void;
    let resolveSecond!: (value: boolean) => void;

    mocks.isFullscreen
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useWindowFullscreen());

    act(() => {
      mocks.onResizedHandler?.();
    });

    await act(async () => {
      resolveSecond(true);
      await Promise.resolve();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      resolveFirst(false);
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
  });

  it("窗口 API 不可用或 isFullscreen reject 时保持 false 且不抛错", async () => {
    mocks.shouldThrow = true;
    const first = renderHook(() => useWindowFullscreen());
    await settle();
    expect(first.result.current).toBe(false);
    first.unmount();

    mocks.shouldThrow = false;
    mocks.isFullscreen.mockRejectedValueOnce(new Error("permission denied"));
    const second = renderHook(() => useWindowFullscreen());
    await settle();
    expect(second.result.current).toBe(false);
    second.unmount();
  });

  it("卸载时注销监听、取消延迟复核并处理迟到的 unlisten", async () => {
    vi.useFakeTimers();
    const removeListenerSpy = vi.spyOn(window, "removeEventListener");

    const first = renderHook(() => useWindowFullscreen());
    await settle();

    act(() => {
      mocks.onResizedHandler?.();
    });
    await settle();
    const callsBeforeUnmount = mocks.isFullscreen.mock.calls.length;

    first.unmount();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith(
      "resize",
      expect.any(Function),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FULLSCREEN_TRANSITION_RECHECK_MS);
    });
    expect(mocks.isFullscreen).toHaveBeenCalledTimes(callsBeforeUnmount);

    let resolveLateUnlisten!: (fn: () => void) => void;
    const lateUnlisten = vi.fn();
    mocks.onResizedPromise = new Promise<() => void>((resolve) => {
      resolveLateUnlisten = resolve;
    });
    const second = renderHook(() => useWindowFullscreen());
    second.unmount();
    await act(async () => {
      resolveLateUnlisten(lateUnlisten);
      await Promise.resolve();
    });
    expect(lateUnlisten).toHaveBeenCalledTimes(1);

    removeListenerSpy.mockRestore();
  });
});
