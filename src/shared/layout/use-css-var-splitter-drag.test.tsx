import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCssVarSplitterDrag } from "./use-css-var-splitter-drag";

interface RafQueueHandle {
  flushNext: () => void;
  pendingCount: () => number;
  requestSpy: ReturnType<typeof vi.spyOn>;
  cancelSpy: ReturnType<typeof vi.spyOn>;
}

function installManualRafQueue(): RafQueueHandle {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  const requestSpy = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    });

  const cancelSpy = vi
    .spyOn(window, "cancelAnimationFrame")
    .mockImplementation((id: number) => {
      callbacks.delete(id);
    });

  return {
    flushNext: () => {
      const first = callbacks.entries().next().value;
      if (!first) {
        return;
      }
      const [id, callback] = first;
      callbacks.delete(id);
      callback(performance.now());
    },
    pendingCount: () => callbacks.size,
    requestSpy,
    cancelSpy,
  };
}

function createContainerRef(withElement = true) {
  const element = withElement ? document.createElement("div") : null;
  return { current: element };
}

describe("useCssVarSplitterDrag", () => {
  beforeEach(() => {
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("ignores non-primary mouse buttons and preserves body styles when not dragging", () => {
    const raf = installManualRafQueue();
    const containerRef = createContainerRef();
    const onCommitWidth = vi.fn();

    window.document.body.style.cursor = "pointer";
    window.document.body.style.userSelect = "text";

    const { result, unmount } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--panel-width",
        width: 300,
        minWidth: 200,
        maxWidth: 500,
        step: 16,
        direction: "ltr",
        onCommitWidth,
      }),
    );

    const preventDefault = vi.fn();
    act(() => {
      result.current.handleMouseDown({
        button: 2,
        clientX: 300,
        preventDefault,
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 420 }));
      window.dispatchEvent(new MouseEvent("mouseup"));
      window.dispatchEvent(new Event("blur"));
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(raf.requestSpy).not.toHaveBeenCalled();
    expect(onCommitWidth).not.toHaveBeenCalled();
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "",
    );
    expect(window.document.body.style.cursor).toBe("pointer");
    expect(window.document.body.style.userSelect).toBe("text");

    unmount();
    expect(window.document.body.style.cursor).toBe("pointer");
    expect(window.document.body.style.userSelect).toBe("text");
    expect(onCommitWidth).not.toHaveBeenCalled();
  });

  it("batches mousemove updates into a single rAF CSS var write in ltr mode without committing until mouseup", () => {
    const raf = installManualRafQueue();
    const containerRef = createContainerRef();
    const onCommitWidth = vi.fn();

    const { result } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--panel-width",
        width: 300,
        minWidth: 200,
        maxWidth: 500,
        step: 16,
        direction: "ltr",
        onCommitWidth,
      }),
    );

    const preventDefault = vi.fn();
    act(() => {
      result.current.handleMouseDown({
        button: 0,
        clientX: 300,
        preventDefault,
      } as unknown as ReactMouseEvent);
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(window.document.body.style.cursor).toBe("col-resize");
    expect(window.document.body.style.userSelect).toBe("none");

    // 同一帧连续三次 mousemove 只排队一次 rAF，且提交前零 onCommitWidth
    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 350 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 700 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 380 }));
    });

    expect(raf.requestSpy).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(1);
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "",
    );
    expect(onCommitWidth).not.toHaveBeenCalled();

    act(() => {
      raf.flushNext();
    });
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "380px",
    );
    expect(onCommitWidth).not.toHaveBeenCalled();

    // 下一帧移动并保留未执行的 rAF，验证 mouseup 时取消 rAF 并同步写入最终值
    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 440 }));
    });
    expect(raf.requestSpy).toHaveBeenCalledTimes(2);
    expect(raf.pendingCount()).toBe(1);

    act(() => {
      window.dispatchEvent(new MouseEvent("mouseup"));
    });

    expect(raf.cancelSpy).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "440px",
    );
    expect(window.document.body.style.cursor).toBe("");
    expect(window.document.body.style.userSelect).toBe("");
    expect(onCommitWidth).toHaveBeenCalledTimes(1);
    expect(onCommitWidth).toHaveBeenLastCalledWith(440);

    // 松手后继续 mousemove 与 blur 不再触发任何更新
    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 250 }));
      window.dispatchEvent(new Event("blur"));
    });
    expect(onCommitWidth).toHaveBeenCalledTimes(1);
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "440px",
    );
  });

  it("supports rtl drag direction and clamping bounds", () => {
    const raf = installManualRafQueue();
    const containerRef = createContainerRef();
    const onCommitWidth = vi.fn();

    const { result } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--rtl-width",
        width: 400,
        minWidth: 240,
        maxWidth: 560,
        step: 16,
        direction: "rtl",
        onCommitWidth,
      }),
    );

    act(() => {
      result.current.handleMouseDown({
        button: 0,
        clientX: 500,
        preventDefault: vi.fn(),
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 440 }));
      raf.flushNext();
    });
    expect(containerRef.current?.style.getPropertyValue("--rtl-width")).toBe(
      "460px",
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
      raf.flushNext();
    });
    expect(containerRef.current?.style.getPropertyValue("--rtl-width")).toBe(
      "560px",
    );

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 900 }));
      raf.flushNext();
      window.dispatchEvent(new MouseEvent("mouseup"));
    });
    expect(containerRef.current?.style.getPropertyValue("--rtl-width")).toBe(
      "240px",
    );
    expect(onCommitWidth).toHaveBeenCalledTimes(1);
    expect(onCommitWidth).toHaveBeenLastCalledWith(240);
  });

  it("commits once, cancels pending rAF, and restores body styles on window blur and unmount", () => {
    const raf = installManualRafQueue();
    const containerRef = createContainerRef();
    const onCommitWidth = vi.fn();

    const { result, unmount } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--panel-width",
        width: 300,
        minWidth: 200,
        maxWidth: 500,
        step: 16,
        direction: "ltr",
        onCommitWidth,
      }),
    );

    // 场景 A：拖拽中 window.blur
    act(() => {
      result.current.handleMouseDown({
        button: 0,
        clientX: 300,
        preventDefault: vi.fn(),
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 360 }));
    });
    expect(raf.pendingCount()).toBe(1);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(raf.cancelSpy).toHaveBeenCalledTimes(1);
    expect(containerRef.current?.style.getPropertyValue("--panel-width")).toBe(
      "360px",
    );
    expect(window.document.body.style.cursor).toBe("");
    expect(window.document.body.style.userSelect).toBe("");
    expect(onCommitWidth).toHaveBeenCalledTimes(1);
    expect(onCommitWidth).toHaveBeenLastCalledWith(360);

    // 场景 B：再次开始拖拽后在未松手且 containerRef 为 null 时组件卸载
    const nullContainerRef = createContainerRef(false);
    const onCommitOnUnmount = vi.fn();
    const unmountHook = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef: nullContainerRef,
        cssVarName: "--panel-width",
        width: 360,
        minWidth: 200,
        maxWidth: 500,
        step: 16,
        direction: "ltr",
        onCommitWidth: onCommitOnUnmount,
      }),
    );

    act(() => {
      unmountHook.result.current.handleMouseDown({
        button: 0,
        clientX: 360,
        preventDefault: vi.fn(),
      } as unknown as ReactMouseEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 410 }));
      raf.flushNext();
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 430 }));
    });
    expect(window.document.body.style.cursor).toBe("col-resize");

    unmountHook.unmount();
    expect(raf.cancelSpy).toHaveBeenCalledTimes(2);
    expect(window.document.body.style.cursor).toBe("");
    expect(window.document.body.style.userSelect).toBe("");
    expect(onCommitOnUnmount).toHaveBeenCalledTimes(1);
    expect(onCommitOnUnmount).toHaveBeenLastCalledWith(430);

    unmount();
  });

  it("handles keyboard navigation for ltr/rtl, optional Home/End, unrelated keys, and consecutive same-frame calls", () => {
    const containerRef = createContainerRef();
    const onCommitWithHomeEnd = vi.fn();

    const { result: rtlHook } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--rtl-width",
        width: 400,
        minWidth: 240,
        maxWidth: 560,
        step: 16,
        direction: "rtl",
        homeWidth: 400,
        endWidth: 560,
        onCommitWidth: onCommitWithHomeEnd,
      }),
    );

    // 同一 act 帧内连续两次 ArrowLeft，验证 ref 防同帧旧闭包叠加两次步长
    const leftPreventA = vi.fn();
    const leftPreventB = vi.fn();
    act(() => {
      rtlHook.current.handleKeyDown({
        key: "ArrowLeft",
        preventDefault: leftPreventA,
      } as unknown as ReactKeyboardEvent);
      rtlHook.current.handleKeyDown({
        key: "ArrowLeft",
        preventDefault: leftPreventB,
      } as unknown as ReactKeyboardEvent);
    });
    expect(leftPreventA).toHaveBeenCalledTimes(1);
    expect(leftPreventB).toHaveBeenCalledTimes(1);
    expect(onCommitWithHomeEnd).toHaveBeenNthCalledWith(1, 416);
    expect(onCommitWithHomeEnd).toHaveBeenNthCalledWith(2, 432);

    const rightPrevent = vi.fn();
    act(() => {
      rtlHook.current.handleKeyDown({
        key: "ArrowRight",
        preventDefault: rightPrevent,
      } as unknown as ReactKeyboardEvent);
    });
    expect(rightPrevent).toHaveBeenCalledTimes(1);
    expect(onCommitWithHomeEnd).toHaveBeenLastCalledWith(416);

    const homePrevent = vi.fn();
    const endPrevent = vi.fn();
    act(() => {
      rtlHook.current.handleKeyDown({
        key: "End",
        preventDefault: endPrevent,
      } as unknown as ReactKeyboardEvent);
      rtlHook.current.handleKeyDown({
        key: "Home",
        preventDefault: homePrevent,
      } as unknown as ReactKeyboardEvent);
    });
    expect(endPrevent).toHaveBeenCalledTimes(1);
    expect(homePrevent).toHaveBeenCalledTimes(1);
    expect(onCommitWithHomeEnd).toHaveBeenNthCalledWith(4, 560);
    expect(onCommitWithHomeEnd).toHaveBeenNthCalledWith(5, 400);

    // 省略 homeWidth/endWidth 时，Home 与 End 及无关键均应忽略
    const onCommitLtr = vi.fn();
    const { result: ltrHook } = renderHook(() =>
      useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--ltr-width",
        width: 260,
        minWidth: 200,
        maxWidth: 380,
        step: 16,
        direction: "ltr",
        onCommitWidth: onCommitLtr,
      }),
    );

    const omittedHomePrevent = vi.fn();
    const omittedEndPrevent = vi.fn();
    const enterPrevent = vi.fn();
    act(() => {
      ltrHook.current.handleKeyDown({
        key: "Home",
        preventDefault: omittedHomePrevent,
      } as unknown as ReactKeyboardEvent);
      ltrHook.current.handleKeyDown({
        key: "End",
        preventDefault: omittedEndPrevent,
      } as unknown as ReactKeyboardEvent);
      ltrHook.current.handleKeyDown({
        key: "Enter",
        preventDefault: enterPrevent,
      } as unknown as ReactKeyboardEvent);
    });
    expect(omittedHomePrevent).not.toHaveBeenCalled();
    expect(omittedEndPrevent).not.toHaveBeenCalled();
    expect(enterPrevent).not.toHaveBeenCalled();
    expect(onCommitLtr).not.toHaveBeenCalled();

    act(() => {
      ltrHook.current.handleKeyDown({
        key: "ArrowRight",
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent);
      ltrHook.current.handleKeyDown({
        key: "ArrowLeft",
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent);
    });
    expect(onCommitLtr).toHaveBeenNthCalledWith(1, 276);
    expect(onCommitLtr).toHaveBeenNthCalledWith(2, 260);
  });

  it("causes zero host component re-renders during drag and updates aria-valuenow once on mouseup", () => {
    const raf = installManualRafQueue();
    const renderSpy = vi.fn();

    function TestSplitterHost() {
      const [width, setWidth] = useState(260);
      const containerRef = useRef<HTMLDivElement | null>(null);
      renderSpy(width);

      const { handleMouseDown, handleKeyDown } = useCssVarSplitterDrag({
        containerRef,
        cssVarName: "--host-width",
        width,
        minWidth: 200,
        maxWidth: 400,
        step: 16,
        direction: "ltr",
        onCommitWidth: setWidth,
      });

      return (
        <div
          ref={containerRef}
          data-testid="host"
          style={{ "--host-width": `${width}px` } as CSSProperties}
        >
          <div
            role="separator"
            tabIndex={0}
            aria-valuenow={width}
            onMouseDown={handleMouseDown}
            onKeyDown={handleKeyDown}
          />
        </div>
      );
    }

    render(<TestSplitterHost />);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    const host = screen.getByTestId("host");
    const splitter = screen.getByRole("separator");

    fireEvent.mouseDown(splitter, { button: 0, clientX: 260 });
    for (let x = 280; x <= 340; x += 20) {
      fireEvent.mouseMove(window, { clientX: x });
      act(() => {
        raf.flushNext();
      });
    }

    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(host.style.getPropertyValue("--host-width")).toBe("340px");
    expect(splitter).toHaveAttribute("aria-valuenow", "260");

    fireEvent.mouseUp(window);
    expect(renderSpy).toHaveBeenCalledTimes(2);
    expect(splitter).toHaveAttribute("aria-valuenow", "340");
    expect(host.style.getPropertyValue("--host-width")).toBe("340px");
  });
});
