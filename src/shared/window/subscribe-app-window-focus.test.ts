import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getAppWindowFocusSnapshot,
  subscribeAppWindowFocus,
  useAppWindowFocus,
  useAppWindowFocusRef,
} from "./use-app-window-focus";
import { subscribeWindowFocusState } from "./use-window-focus";

const mocks = vi.hoisted(() => ({
  focusListener: null as ((event: { payload: boolean }) => void) | null,
  isFocused: vi.fn<() => Promise<boolean>>(),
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

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function countWindowListenerCalls(
  spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } },
  eventType: "focus" | "blur",
): number {
  return spy.mock.calls.filter(([type]) => type === eventType).length;
}

describe("subscribeAppWindowFocus / getAppWindowFocusSnapshot / useAppWindowFocusRef", () => {
  const originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  function mockDocumentHasFocus(value: boolean): void {
    Object.defineProperty(document, "hasFocus", {
      value: vi.fn(() => value),
      configurable: true,
    });
  }

  beforeEach(() => {
    mocks.focusListener = null;
    mocks.isFocused.mockReset();
    mocks.onFocusChanged.mockClear();
    mocks.onFocusChangedPromise = null;
    mocks.unlisten.mockClear();
    mocks.shouldThrow = false;
    mockDocumentHasFocus(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.onFocusChangedPromise = null;
    mocks.shouldThrow = false;
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
  });

  it("原生不可用时回退 document 焦点并按变化通知，零订阅时快照读取不泄漏监听", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    mocks.shouldThrow = true;
    mockDocumentHasFocus(false);

    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(0);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(0);

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });
    await settle();

    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(1);
    expect(events).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(getAppWindowFocusSnapshot()).toBe(true);
    expect(events).toEqual([true]);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([true, false]);

    unsubscribe();
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(1);
  });

  it("原生 API Promise reject 时保持回退 document 焦点", async () => {
    mocks.isFocused.mockRejectedValue(new Error("isFocused denied"));
    mocks.onFocusChangedPromise = Promise.reject(new Error("listener denied"));
    mockDocumentHasFocus(false);

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });
    await settle();

    expect(getAppWindowFocusSnapshot()).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(getAppWindowFocusSnapshot()).toBe(true);
    expect(events).toEqual([true]);

    unsubscribe();
  });

  it("原生 isNativeSupported 变 true 时卸载 document 监听且不受 document blur/focus 干扰", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    mockDocumentHasFocus(false);
    mocks.isFocused.mockResolvedValue(true);

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });

    // 挂载初期原生尚未 resolve，先挂上 document 监听
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(1);

    await settle();

    expect(getAppWindowFocusSnapshot()).toBe(true);
    expect(events).toEqual([true]);
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(1);

    events.length = 0;
    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(events).toEqual([]);
    expect(getAppWindowFocusSnapshot()).toBe(true);

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([false]);

    unsubscribe();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    // 卸载时不会重复 removeEventListener
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(1);
  });

  it("priority 为 high 的监听器严格先于 normal（含省略 priority 的默认 normal）触发", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(true);

    const order: string[] = [];
    const unsubDefault = subscribeAppWindowFocus((focused) => {
      order.push(`default:${String(focused)}`);
    });
    const unsubNormal = subscribeAppWindowFocus(
      (focused) => {
        order.push(`normal:${String(focused)}`);
      },
      { priority: "normal" },
    );
    const unsubHigh = subscribeAppWindowFocus(
      (focused) => {
        order.push(`high:${String(focused)}`);
      },
      { priority: "high" },
    );
    await settle();
    order.length = 0;

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(order).toEqual(["high:false", "default:false", "normal:false"]);

    order.length = 0;
    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(order).toEqual(["high:true", "default:true", "normal:true"]);

    unsubHigh();
    unsubNormal();
    unsubDefault();
  });

  it("相同焦点值重复派发零通知", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(true);

    const listener = vi.fn();
    const unsubscribe = subscribeAppWindowFocus(listener);
    await settle();
    listener.mockClear();

    act(() => {
      mocks.focusListener?.({ payload: true });
      mocks.focusListener?.({ payload: true });
    });
    expect(listener).not.toHaveBeenCalled();

    act(() => {
      mocks.focusListener?.({ payload: false });
      mocks.focusListener?.({ payload: false });
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(false);

    unsubscribe();
  });

  it("订阅计数 1 -> 0 释放全部底层监听并复位内部状态，重挂能获取最新快照", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValueOnce(false);

    const firstListener = vi.fn();
    const unsubFirst = subscribeAppWindowFocus(firstListener);
    await settle();
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(firstListener).toHaveBeenLastCalledWith(false);

    unsubFirst();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    // 复位后零订阅应回退到读取当前 document.hasFocus()
    expect(getAppWindowFocusSnapshot()).toBe(true);

    // 二次重挂应重新触发底层订阅并拿到最新原生状态
    mocks.isFocused.mockResolvedValueOnce(false);
    const secondListener = vi.fn();
    const unsubSecond = subscribeAppWindowFocus(secondListener);
    await settle();
    expect(mocks.onFocusChanged).toHaveBeenCalledTimes(2);
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(secondListener).toHaveBeenLastCalledWith(false);

    unsubSecond();
    expect(mocks.unlisten).toHaveBeenCalledTimes(2);
  });

  it("dispatch 期间若 high 监听器卸载自身或 normal 监听器，按快照安全迭代且不再调用已卸载监听", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(true);

    const calls: string[] = [];
    let unsubNormal: (() => void) | null = null;
    const unsubHigh = subscribeAppWindowFocus(
      () => {
        calls.push("high");
        unsubNormal?.();
      },
      { priority: "high" },
    );
    unsubNormal = subscribeAppWindowFocus(
      () => {
        calls.push("normal");
      },
      { priority: "normal" },
    );
    await settle();
    calls.length = 0;

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(calls).toEqual(["high"]);

    unsubHigh();
  });

  it("useAppWindowFocusRef 在焦点变化时不触发宿主组件重渲染且 ref.current 同步更新", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(true);

    let renderCount = 0;
    const { result, unmount } = renderHook(() => {
      renderCount += 1;
      return useAppWindowFocusRef();
    });
    await settle();

    expect(result.current.current).toBe(true);
    const rendersAfterMount = renderCount;

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(result.current.current).toBe(false);
    expect(renderCount).toBe(rendersAfterMount);

    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(result.current.current).toBe(true);
    expect(renderCount).toBe(rendersAfterMount);

    unmount();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("useAppWindowFocusRef 在原生不可用回退模式下也不触发重渲染", async () => {
    mocks.shouldThrow = true;
    mockDocumentHasFocus(false);

    let renderCount = 0;
    const { result, unmount } = renderHook(() => {
      renderCount += 1;
      return useAppWindowFocusRef();
    });
    await settle();

    expect(result.current.current).toBe(false);
    const rendersAfterMount = renderCount;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.current).toBe(true);
    expect(renderCount).toBe(rendersAfterMount);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current.current).toBe(false);
    expect(renderCount).toBe(rendersAfterMount);

    unmount();
  });

  it("原生焦点先回调 true 时同步到最新值并抑制旧 isFocused 覆盖", async () => {
    mockDocumentHasFocus(true);
    let resolveIsFocused!: (value: boolean) => void;
    mocks.isFocused.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveIsFocused = resolve;
      }),
    );

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });
    await settle();

    act(() => {
      mocks.focusListener?.({ payload: false });
    });
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([false]);

    await act(async () => {
      resolveIsFocused(true);
      await Promise.resolve();
    });
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([false]);

    unsubscribe();
  });

  it("原生焦点已就绪时后挂载 subscribeAppWindowFocus 直接复用原生状态且不挂 document 监听", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(false);

    const hook = renderHook(() => useAppWindowFocus());
    await settle();
    expect(hook.result.current).toBe(false);
    const focusAddsBefore = countWindowListenerCalls(addSpy, "focus");

    const listener = vi.fn();
    const unsubscribe = subscribeAppWindowFocus(listener);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(focusAddsBefore);
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(true);

    // 重复退订不抛错，同时验证底层 teardown 判空安全
    unsubscribe();
    expect(() => unsubscribe()).not.toThrow();
    hook.unmount();
  });

  it("onFocusChanged 先于 isFocused resolve 时不派发伪造的 false -> true 跃迁", async () => {
    mockDocumentHasFocus(false);
    let resolveUnlisten!: (fn: () => void) => void;
    let resolveIsFocused!: (focused: boolean) => void;
    mocks.onFocusChangedPromise = new Promise<() => void>((resolve) => {
      resolveUnlisten = resolve;
    });
    mocks.isFocused.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveIsFocused = resolve;
      }),
    );

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });
    expect(getAppWindowFocusSnapshot()).toBe(false);

    resolveUnlisten(mocks.unlisten);
    await settle();
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([]);

    resolveIsFocused(false);
    await settle();
    expect(getAppWindowFocusSnapshot()).toBe(false);
    expect(events).toEqual([]);

    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(getAppWindowFocusSnapshot()).toBe(true);
    expect(events).toEqual([true]);

    unsubscribe();
  });

  it("onFocusChanged 卸载 document 监听后至 isFocused resolve 前，活跃订阅快照锚定 currentFocused 且零订阅回退实时值", async () => {
    mockDocumentHasFocus(false);
    let resolveUnlisten!: (fn: () => void) => void;
    let resolveIsFocused!: (focused: boolean) => void;
    mocks.onFocusChangedPromise = new Promise<() => void>((resolve) => {
      resolveUnlisten = resolve;
    });
    mocks.isFocused.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveIsFocused = resolve;
      }),
    );

    const events: boolean[] = [];
    const unsubscribe = subscribeAppWindowFocus((focused) => {
      events.push(focused);
    });
    try {
      expect(getAppWindowFocusSnapshot()).toBe(false);

      // onFocusChanged 先 resolve：卸载 document 监听，但 isFocused 尚未返回
      resolveUnlisten(mocks.unlisten);
      await settle();

      // 瞬态窗口内 document.hasFocus() 翻转为 true，活跃订阅快照仍须锚定 currentFocused(false)
      mockDocumentHasFocus(true);
      expect(getAppWindowFocusSnapshot()).toBe(false);
      expect(events).toEqual([]);

      // 随后 isFocused resolve 为 true，准确派发 false -> true
      resolveIsFocused(true);
      await settle();
      expect(getAppWindowFocusSnapshot()).toBe(true);
      expect(events).toEqual([true]);

      // 无活跃订阅时回退实时 resolveCurrentAppWindowFocus()
      unsubscribe();
      mockDocumentHasFocus(false);
      expect(getAppWindowFocusSnapshot()).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it("subscribeWindowFocusState 仅在首次解析且快照引用未变时补发一次通知，重复相同事件与快照变更不双发", async () => {
    let resolveUnlisten!: (fn: () => void) => void;
    let resolveIsFocused!: (focused: boolean) => void;
    mocks.onFocusChangedPromise = new Promise<() => void>((resolve) => {
      resolveUnlisten = resolve;
    });
    mocks.isFocused.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveIsFocused = resolve;
      }),
    );

    const listener = vi.fn();
    const unsub1 = subscribeWindowFocusState(listener);

    // 1) onFocusChanged 注册 -> snapshot 变为 { true, true }
    resolveUnlisten(mocks.unlisten);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);

    // 2) isFocused(true) 首次解析但 snapshot 仍为 { true, true } -> 补发 1 次（杀 [1/2]/[2/2]）
    resolveIsFocused(true);
    await settle();
    expect(listener).toHaveBeenCalledTimes(2);

    // 3) 重复相同原生事件（becameResolved=false, 同 snapshot）-> 不再通知（杀 [1/2]）
    act(() => {
      mocks.focusListener?.({ payload: true });
    });
    expect(listener).toHaveBeenCalledTimes(2);
    unsub1();

    // 4) 首次解析即改变 snapshot（true -> false）-> 只发 1 次（杀 [2/2]）
    listener.mockClear();
    mocks.onFocusChangedPromise = new Promise<() => void>(() => {});
    mocks.isFocused.mockResolvedValue(false);
    const unsub2 = subscribeWindowFocusState(listener);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);
    unsub2();
  });
});
