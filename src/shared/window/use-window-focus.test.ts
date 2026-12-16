import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWindowFocus } from "./use-window-focus";

const mocks = vi.hoisted(() => ({
  focusListener: null as ((event: { payload: boolean }) => void) | null,
  isFocused: vi.fn(),
  onFocusChanged: vi.fn(),
  onFocusChangedPromise: null as Promise<() => void> | null,
  shouldThrow: false,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => {
    if (mocks.shouldThrow) {
      throw new Error("window unavailable");
    }

    return {
      isFocused: mocks.isFocused,
      onFocusChanged: (handler: (event: { payload: boolean }) => void) => {
        mocks.onFocusChanged(handler);
        mocks.focusListener = handler;
        return mocks.onFocusChangedPromise ?? Promise.resolve(mocks.unlisten);
      },
    };
  },
}));

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useWindowFocus", () => {
  beforeEach(() => {
    mocks.focusListener = null;
    mocks.isFocused.mockReset();
    mocks.onFocusChanged.mockClear();
    mocks.onFocusChangedPromise = null;
    mocks.unlisten.mockClear();
    mocks.shouldThrow = false;
  });

  afterEach(() => {
    mocks.onFocusChangedPromise = null;
    mocks.shouldThrow = false;
  });

  it("reads the initial window focus and follows focus changes", async () => {
    mocks.isFocused.mockResolvedValue(false);

    const { result } = renderHook(() => useWindowFocus());
    await settle();
    expect(result.current).toBe(false);

    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(result.current).toBe(true);

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(result.current).toBe(false);
  });

  it("stays focused when the window API is unavailable", async () => {
    mocks.shouldThrow = true;

    const { result } = renderHook(() => useWindowFocus());
    await settle();

    expect(result.current).toBe(true);
  });

  it("unlistens on unmount", async () => {
    mocks.isFocused.mockResolvedValue(true);

    const { unmount } = renderHook(() => useWindowFocus());
    await settle();
    unmount();

    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("shares a single window focus subscription across concurrent mounts and resets after the last unmount", async () => {
    mocks.isFocused.mockResolvedValue(false);
    const first = renderHook(() => useWindowFocus());
    const second = renderHook(() => useWindowFocus());
    await settle();

    expect(mocks.isFocused).toHaveBeenCalledTimes(1);
    expect(mocks.onFocusChanged).toHaveBeenCalledTimes(1);
    expect(first.result.current).toBe(false);
    expect(second.result.current).toBe(false);

    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(true);

    // 卸载第 1 个不释放底层监听
    first.unmount();
    expect(mocks.unlisten).not.toHaveBeenCalled();

    // 卸载最后 1 个立即释放 1 次并重置 store 状态
    second.unmount();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);

    // 重置后再次挂载默认回到 true，并重新建立底层监听
    mocks.isFocused.mockResolvedValue(false);
    const third = renderHook(() => useWindowFocus());
    expect(third.result.current).toBe(true);
    await settle();
    expect(mocks.isFocused).toHaveBeenCalledTimes(2);
    expect(mocks.onFocusChanged).toHaveBeenCalledTimes(2);
    expect(third.result.current).toBe(false);
    third.unmount();
    expect(mocks.unlisten).toHaveBeenCalledTimes(2);
  });

  it("unlistens immediately if unmounted while onFocusChanged is still pending", async () => {
    let resolveUnlisten!: (fn: () => void) => void;
    mocks.onFocusChangedPromise = new Promise<() => void>((res) => {
      resolveUnlisten = res;
    });
    mocks.isFocused.mockResolvedValue(false);

    const { unmount } = renderHook(() => useWindowFocus());
    const staleListener = mocks.focusListener;
    unmount();

    // 卸载后旧的焦点回调晚到时应被 epoch 守卫忽略
    act(() => {
      staleListener?.({ payload: false });
    });

    const lateUnlisten = vi.fn();
    resolveUnlisten(lateUnlisten);
    await settle();

    expect(lateUnlisten).toHaveBeenCalledTimes(1);

    const remounted = renderHook(() => useWindowFocus());
    expect(remounted.result.current).toBe(true);
    remounted.unmount();
  });
});
