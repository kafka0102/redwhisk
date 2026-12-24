import { act, render, screen } from "@testing-library/react";
import { memo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createWindowFocusMock,
  createWindowFocusModuleMock,
  resetMockWindowFocus,
  setMockWindowFocused,
  setMockWindowNativeSupported,
  useMockWindowFocus,
  useMockWindowFocusState,
} from "./window-focus-mock";

describe("window-focus-mock", () => {
  afterEach(() => {
    resetMockWindowFocus();
  });

  it("在 React.memo 叶子组件内响应焦点变化而无需重渲染父组件", () => {
    const parentRenderSpy = vi.fn();

    const Leaf = memo(function Leaf() {
      const focused = useMockWindowFocus();
      return <span data-testid="leaf-focus">{String(focused)}</span>;
    });

    function Parent() {
      parentRenderSpy();
      return <Leaf />;
    }

    render(<Parent />);
    expect(screen.getByTestId("leaf-focus")).toHaveTextContent("true");
    expect(parentRenderSpy).toHaveBeenCalledTimes(1);

    act(() => {
      setMockWindowFocused(false);
    });
    expect(screen.getByTestId("leaf-focus")).toHaveTextContent("false");
    expect(parentRenderSpy).toHaveBeenCalledTimes(1);

    // 同值写入不重复触发通知
    act(() => {
      setMockWindowFocused(false);
    });
    expect(screen.getByTestId("leaf-focus")).toHaveTextContent("false");

    // 省略参数 reset 默认恢复为 true
    act(() => {
      resetMockWindowFocus();
    });
    expect(screen.getByTestId("leaf-focus")).toHaveTextContent("true");
  });

  it("resetMockWindowFocus 显式传 false 可复位为失焦，且 createWindowFocusMock 实例相互隔离", () => {
    const isolated = createWindowFocusMock(false);
    expect(isolated.isFocused()).toBe(false);

    function IsolatedView() {
      return (
        <span data-testid="isolated-focus">
          {String(isolated.useWindowFocus())}
        </span>
      );
    }

    const { unmount } = render(<IsolatedView />);
    expect(screen.getByTestId("isolated-focus")).toHaveTextContent("false");

    act(() => {
      isolated.setFocused(true);
    });
    expect(screen.getByTestId("isolated-focus")).toHaveTextContent("true");
    expect(screen.queryByTestId("leaf-focus")).toBeNull();

    // 省略 reset 参数恢复该实例的 initialFocused (false)
    act(() => {
      isolated.reset();
    });
    expect(screen.getByTestId("isolated-focus")).toHaveTextContent("false");

    unmount();

    act(() => {
      resetMockWindowFocus(false);
    });
    render(<LeafCheck />);
    expect(screen.getByTestId("shared-focus")).toHaveTextContent("false");
  });

  it("useMockWindowFocusState 保持快照引用稳定、响应原生支持状态切换且 createWindowFocusModuleMock 返回双 hook", () => {
    const parentRenderSpy = vi.fn();
    const seenSnapshots: Array<{
      isFocused: boolean;
      isNativeSupported: boolean;
    }> = [];

    const moduleMock = createWindowFocusModuleMock();
    expect(typeof moduleMock.useWindowFocus).toBe("function");
    expect(typeof moduleMock.useWindowFocusState).toBe("function");

    const StateLeaf = memo(function StateLeaf() {
      const state = useMockWindowFocusState();
      seenSnapshots.push(state);
      return (
        <span data-testid="state-leaf">
          {`${String(state.isFocused)}:${String(state.isNativeSupported)}`}
        </span>
      );
    });

    function Parent() {
      parentRenderSpy();
      return <StateLeaf />;
    }

    render(<Parent />);
    expect(screen.getByTestId("state-leaf")).toHaveTextContent("true:true");
    expect(parentRenderSpy).toHaveBeenCalledTimes(1);
    const firstSnapshot = seenSnapshots[0];

    act(() => {
      setMockWindowNativeSupported(true);
    });
    expect(seenSnapshots[seenSnapshots.length - 1]).toBe(firstSnapshot);
    expect(parentRenderSpy).toHaveBeenCalledTimes(1);

    act(() => {
      setMockWindowNativeSupported(false);
    });
    expect(screen.getByTestId("state-leaf")).toHaveTextContent("true:false");
    expect(parentRenderSpy).toHaveBeenCalledTimes(1);
    expect(seenSnapshots[seenSnapshots.length - 1]).not.toBe(firstSnapshot);

    act(() => {
      setMockWindowFocused(false);
    });
    expect(screen.getByTestId("state-leaf")).toHaveTextContent("false:false");

    act(() => {
      resetMockWindowFocus();
    });
    expect(screen.getByTestId("state-leaf")).toHaveTextContent("true:true");

    const isolated = createWindowFocusMock(false, false);
    expect(isolated.isFocused()).toBe(false);
    expect(isolated.isNativeSupported()).toBe(false);
    const isolatedModule = isolated.toModuleMock();
    expect(typeof isolatedModule.useWindowFocus).toBe("function");
    expect(typeof isolatedModule.useWindowFocusState).toBe("function");
  });
});

function LeafCheck() {
  return <span data-testid="shared-focus">{String(useMockWindowFocus())}</span>;
}
