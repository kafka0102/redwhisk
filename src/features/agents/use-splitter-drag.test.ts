import { act, renderHook } from "@testing-library/react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_SIDE_PANEL_DEFAULT_WIDTH,
  SESSION_SIDE_PANEL_MAX_WIDTH,
  SESSION_SIDE_PANEL_MIN_WIDTH,
  useSplitterDrag,
} from "./use-splitter-drag";

function installManualRafQueue() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });

  return {
    flushAll: () => {
      for (const [id, cb] of [...callbacks.entries()]) {
        callbacks.delete(id);
        cb(performance.now());
      }
    },
  };
}

describe("useSplitterDrag", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("ignores non-primary mouse buttons and resizes with clamping on primary drag", () => {
    const raf = installManualRafQueue();
    const { result, unmount } = renderHook(() => useSplitterDrag());
    const container = document.createElement("section");
    result.current.containerRef.current = container;

    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    const preventDefault = vi.fn();
    act(() => {
      result.current.handleSidePanelSplitterMouseDown({
        button: 2,
        clientX: 500,
        preventDefault,
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 }));
      raf.flushAll();
    });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      "",
    );
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    act(() => {
      result.current.handleSidePanelSplitterMouseDown({
        button: 0,
        clientX: 500,
        preventDefault,
      } as unknown as ReactMouseEvent);
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(window.document.body.style.cursor).toBe("col-resize");

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 440 }));
      raf.flushAll();
    });
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      "460px",
    );
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
      raf.flushAll();
    });
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      `${SESSION_SIDE_PANEL_MAX_WIDTH}px`,
    );
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 800 }));
      raf.flushAll();
    });
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      `${SESSION_SIDE_PANEL_MIN_WIDTH}px`,
    );
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mouseup"));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 300 }));
      raf.flushAll();
    });
    expect(window.document.body.style.cursor).toBe("");
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      `${SESSION_SIDE_PANEL_MIN_WIDTH}px`,
    );
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_MIN_WIDTH,
    );

    // 再次拖拽后通过 window.blur 提交
    act(() => {
      result.current.handleSidePanelSplitterMouseDown({
        button: 0,
        clientX: 300,
        preventDefault,
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 200 }));
      window.dispatchEvent(new Event("blur"));
    });
    expect(window.document.body.style.cursor).toBe("");
    expect(container.style.getPropertyValue("--session-side-panel-width")).toBe(
      "340px",
    );
    expect(result.current.sessionSidePanelWidth).toBe(340);

    unmount();
  });

  it("handles ArrowLeft, ArrowRight, Home, End, and ignores unrelated keys", () => {
    const { result } = renderHook(() => useSplitterDrag());
    const otherPreventDefault = vi.fn();

    act(() => {
      result.current.handleSidePanelSplitterKeyDown({
        key: "Enter",
        preventDefault: otherPreventDefault,
      } as unknown as ReactKeyboardEvent);
    });
    expect(otherPreventDefault).not.toHaveBeenCalled();
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    const arrowLeftPrevent = vi.fn();
    act(() => {
      result.current.handleSidePanelSplitterKeyDown({
        key: "ArrowLeft",
        preventDefault: arrowLeftPrevent,
      } as unknown as ReactKeyboardEvent);
    });
    expect(arrowLeftPrevent).toHaveBeenCalledTimes(1);
    expect(result.current.sessionSidePanelWidth).toBeGreaterThan(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    const arrowRightPrevent = vi.fn();
    act(() => {
      result.current.handleSidePanelSplitterKeyDown({
        key: "ArrowRight",
        preventDefault: arrowRightPrevent,
      } as unknown as ReactKeyboardEvent);
    });
    expect(arrowRightPrevent).toHaveBeenCalledTimes(1);
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );

    act(() => {
      result.current.handleSidePanelSplitterKeyDown({
        key: "End",
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent);
    });
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_MAX_WIDTH,
    );

    act(() => {
      result.current.handleSidePanelSplitterKeyDown({
        key: "Home",
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent);
    });
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    );
  });
});
