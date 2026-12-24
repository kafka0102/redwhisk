import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAppWindowFocus } from "./use-app-window-focus";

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

describe("useAppWindowFocus", () => {
  const originalHasFocusDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );

  function mockDocumentHasFocus(value: boolean) {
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
    mocks.onFocusChangedPromise = null;
    mocks.shouldThrow = false;
    if (originalHasFocusDescriptor) {
      Object.defineProperty(document, "hasFocus", originalHasFocusDescriptor);
    } else {
      Reflect.deleteProperty(document, "hasFocus");
    }
  });

  it("uses native focus when supported even when document.hasFocus() is false", async () => {
    mockDocumentHasFocus(false);
    mocks.isFocused.mockResolvedValue(true);

    const { result, unmount } = renderHook(() => useAppWindowFocus());
    await settle();

    expect(result.current).toBe(true);
    unmount();
  });

  it("uses native blurred state when supported even when document.hasFocus() is true", async () => {
    mockDocumentHasFocus(true);
    mocks.isFocused.mockResolvedValue(false);

    const { result, unmount } = renderHook(() => useAppWindowFocus());
    await settle();

    expect(result.current).toBe(false);
    unmount();
  });

  it("falls back to document.hasFocus() when native window API throws", async () => {
    mocks.shouldThrow = true;
    mockDocumentHasFocus(false);

    const { result, unmount } = renderHook(() => useAppWindowFocus());
    await settle();

    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current).toBe(false);

    unmount();
  });

  it("falls back to document.hasFocus() when native API promises reject", async () => {
    mocks.isFocused.mockRejectedValue(new Error("isFocused denied"));
    mocks.onFocusChangedPromise = Promise.reject(new Error("listener denied"));
    mockDocumentHasFocus(false);

    const { result, unmount } = renderHook(() => useAppWindowFocus());
    await settle();

    expect(result.current).toBe(false);
    unmount();
  });
});
