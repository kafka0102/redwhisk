import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWindowFocus, useWindowFocusState } from "./use-window-focus";

const mocks = vi.hoisted(() => ({
  focusListener: null as ((event: { payload: boolean }) => void) | null,
  isFocused: vi.fn(),
  omitOnFocusChanged: false,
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

    const base = {
      isFocused: mocks.isFocused,
    };
    if (mocks.omitOnFocusChanged) {
      return base;
    }
    return {
      ...base,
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
    mocks.omitOnFocusChanged = false;
    mocks.onFocusChanged.mockClear();
    mocks.onFocusChangedPromise = null;
    mocks.unlisten.mockClear();
    mocks.shouldThrow = false;
  });

  afterEach(() => {
    mocks.omitOnFocusChanged = false;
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

  it("useWindowFocusState tracks isNativeSupported, keeps snapshot reference stable, notifies on single-field changes, and resets on last unmount", async () => {
    let resolveUnlisten!: (fn: () => void) => void;
    let resolveIsFocused!: (focused: boolean) => void;
    mocks.onFocusChangedPromise = new Promise<() => void>((res) => {
      resolveUnlisten = res;
    });
    mocks.isFocused.mockReturnValue(
      new Promise<boolean>((res) => {
        resolveIsFocused = res;
      }),
    );

    const { result, unmount } = renderHook(() => useWindowFocusState());
    const initialSnapshot = result.current;
    expect(initialSnapshot).toEqual({
      isFocused: true,
      isNativeSupported: false,
    });

    // onFocusChanged 注册成功：仅 isNativeSupported 由 false->true，isFocused 保持 true -> 必须通知
    resolveUnlisten(mocks.unlisten);
    await settle();
    const afterRegisterSnapshot = result.current;
    expect(afterRegisterSnapshot).toEqual({
      isFocused: true,
      isNativeSupported: true,
    });
    expect(afterRegisterSnapshot).not.toBe(initialSnapshot);

    // isFocused 返回相同值 true：快照引用必须保持稳定
    resolveIsFocused(true);
    await settle();
    expect(result.current).toBe(afterRegisterSnapshot);

    // 焦点事件仅改变 isFocused true->false：必须通知
    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(result.current).toEqual({
      isFocused: false,
      isNativeSupported: true,
    });

    // 相同焦点事件 false：快照引用保持稳定
    const blurredSnapshot = result.current;
    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(result.current).toBe(blurredSnapshot);

    unmount();

    // 卸载重置后重新挂载回到默认 { isFocused: true, isNativeSupported: false }
    mocks.shouldThrow = true;
    const remounted = renderHook(() => useWindowFocusState());
    await settle();
    expect(remounted.result.current).toEqual({
      isFocused: true,
      isNativeSupported: false,
    });
    remounted.unmount();
  });

  it("keeps isNativeSupported=false when onFocusChanged is missing even if isFocused would resolve", async () => {
    mocks.omitOnFocusChanged = true;
    mocks.isFocused.mockResolvedValue(false);

    const { result, unmount } = renderHook(() => useWindowFocusState());
    await settle();

    expect(result.current).toEqual({
      isFocused: true,
      isNativeSupported: false,
    });
    expect(mocks.isFocused).not.toHaveBeenCalled();
    unmount();
  });

  it("ignores stale isFocused resolution after remount and after onFocusChanged already fired", async () => {
    // 1. activeEpoch !== epoch：旧挂载卸载并重新挂载后，旧 isFocused 晚到 false 不得覆盖新订阅
    let resolveStaleIsFocused!: (focused: boolean) => void;
    mocks.isFocused.mockReturnValueOnce(
      new Promise<boolean>((res) => {
        resolveStaleIsFocused = res;
      }),
    );
    const first = renderHook(() => useWindowFocusState());
    first.unmount();

    mocks.isFocused.mockResolvedValueOnce(true);
    const second = renderHook(() => useWindowFocusState());
    await settle();
    expect(second.result.current).toEqual({
      isFocused: true,
      isNativeSupported: true,
    });

    resolveStaleIsFocused(false);
    await settle();
    expect(second.result.current).toEqual({
      isFocused: true,
      isNativeSupported: true,
    });
    second.unmount();

    // 2. hasFocusEvent：onFocusChanged 事件先到达后，晚到的初始 isFocused(false) 不得覆盖
    let resolveDelayedIsFocused!: (focused: boolean) => void;
    mocks.isFocused.mockReturnValueOnce(
      new Promise<boolean>((res) => {
        resolveDelayedIsFocused = res;
      }),
    );
    const third = renderHook(() => useWindowFocusState());
    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    resolveDelayedIsFocused(false);
    await settle();
    expect(third.result.current).toEqual({
      isFocused: true,
      isNativeSupported: true,
    });
    third.unmount();
  });
});
