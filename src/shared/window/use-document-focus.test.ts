import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readDocumentHasFocus, useDocumentFocus } from "./use-document-focus";

function countWindowListenerCalls(
  spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } },
  eventType: "focus" | "blur",
): number {
  return spy.mock.calls.filter(([type]) => type === eventType).length;
}

describe("use-document-focus", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("readDocumentHasFocus 覆盖 null、失焦对象、聚焦对象与默认 document", () => {
    expect(readDocumentHasFocus(null)).toBe(true);
    expect(readDocumentHasFocus({ hasFocus: () => false })).toBe(false);
    expect(readDocumentHasFocus({ hasFocus: () => true })).toBe(true);

    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    expect(readDocumentHasFocus()).toBe(false);
    spy.mockReturnValue(true);
    expect(readDocumentHasFocus()).toBe(true);
  });

  it("useDocumentFocus 响应 window 的 blur/focus 切换并在卸载时清理监听", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const { result, unmount } = renderHook(() => useDocumentFocus());
    expect(result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(true);

    unmount();
    expect(removeSpy).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("blur", expect.any(Function));
  });

  it("多实例共享单一 window focus/blur 监听，仅在全部卸载后移除", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const first = renderHook(() => useDocumentFocus());
    const second = renderHook(() => useDocumentFocus());

    expect(countWindowListenerCalls(addSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(1);
    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(first.result.current).toBe(false);
    expect(second.result.current).toBe(false);

    first.unmount();
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(0);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(0);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(second.result.current).toBe(true);

    second.unmount();
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(1);
  });

  it("重复派发同态 focus 或 blur 不触发额外重渲染", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let renderCount = 0;

    const { result, unmount } = renderHook(() => {
      renderCount += 1;
      return useDocumentFocus();
    });
    expect(result.current).toBe(true);
    const afterMountCount = renderCount;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(true);
    expect(renderCount).toBe(afterMountCount);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current).toBe(false);
    const afterBlurCount = renderCount;
    expect(afterBlurCount).toBeGreaterThan(afterMountCount);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current).toBe(false);
    expect(renderCount).toBe(afterBlurCount);

    unmount();
  });

  it("全部卸载后再次挂载首次渲染读取最新 document.hasFocus 而不是旧快照", () => {
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const first = renderHook(() => useDocumentFocus());
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(first.result.current).toBe(false);
    first.unmount();

    hasFocusSpy.mockReturnValue(true);
    const observedValues: boolean[] = [];
    const second = renderHook(() => {
      const value = useDocumentFocus();
      observedValues.push(value);
      return value;
    });

    expect(observedValues[0]).toBe(true);
    expect(second.result.current).toBe(true);
    second.unmount();
  });

  it("enabled 默认等价 true，显式 false 不注册监听且零重渲染，动态切换时重同步最新状态", () => {
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    let disabledRenderCount = 0;
    const disabled = renderHook(() => {
      disabledRenderCount += 1;
      return useDocumentFocus(false);
    });
    expect(disabled.result.current).toBe(true);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(0);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(0);
    const disabledAfterMount = disabledRenderCount;

    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(disabledRenderCount).toBe(disabledAfterMount);
    expect(disabled.result.current).toBe(true);
    disabled.unmount();
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(0);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(0);

    addSpy.mockClear();
    removeSpy.mockClear();
    hasFocusSpy.mockReturnValue(true);

    let toggleRenderCount = 0;
    const toggle = renderHook(
      ({ enabled }: { enabled?: boolean }) => {
        toggleRenderCount += 1;
        return enabled === undefined
          ? useDocumentFocus()
          : useDocumentFocus(enabled);
      },
      { initialProps: {} as { enabled?: boolean } },
    );

    expect(toggle.result.current).toBe(true);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(1);

    toggle.rerender({ enabled: false });
    expect(toggle.result.current).toBe(true);
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(1);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(1);
    const disabledToggleCount = toggleRenderCount;

    hasFocusSpy.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(toggleRenderCount).toBe(disabledToggleCount);

    toggle.rerender({ enabled: true });
    expect(toggle.result.current).toBe(false);
    expect(countWindowListenerCalls(addSpy, "focus")).toBe(2);
    expect(countWindowListenerCalls(addSpy, "blur")).toBe(2);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(toggle.result.current).toBe(true);

    toggle.unmount();
    expect(countWindowListenerCalls(removeSpy, "focus")).toBe(2);
    expect(countWindowListenerCalls(removeSpy, "blur")).toBe(2);
  });
});
