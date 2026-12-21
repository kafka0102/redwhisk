import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readDocumentHasFocus, useDocumentFocus } from "./use-document-focus";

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
});
