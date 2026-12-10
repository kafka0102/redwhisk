import { act, renderHook } from "@testing-library/react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { describe, expect, it, vi } from "vitest";

import {
  SESSION_SIDE_PANEL_DEFAULT_WIDTH,
  SESSION_SIDE_PANEL_MAX_WIDTH,
  SESSION_SIDE_PANEL_MIN_WIDTH,
  useSplitterDrag,
} from "./use-splitter-drag";

describe("useSplitterDrag", () => {
  it("ignores non-primary mouse buttons and resizes with clamping on primary drag", () => {
    const { result, unmount } = renderHook(() => useSplitterDrag());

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
    });
    expect(preventDefault).not.toHaveBeenCalled();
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
    });
    expect(result.current.sessionSidePanelWidth).toBe(460);

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
    });
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_MAX_WIDTH,
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 800 }));
    });
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_MIN_WIDTH,
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mouseup"));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 300 }));
    });
    expect(window.document.body.style.cursor).toBe("");
    expect(result.current.sessionSidePanelWidth).toBe(
      SESSION_SIDE_PANEL_MIN_WIDTH,
    );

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
