import { useSyncExternalStore } from "react";

export interface WindowFocusMockController {
  useWindowFocus: () => boolean;
  setFocused: (nextFocused: boolean) => void;
  reset: (focused?: boolean) => void;
  isFocused: () => boolean;
}

/**
 * 创建响应式的 `useWindowFocus` 测试控制器。
 *
 * 基于 `useSyncExternalStore` 通知订阅者，确保即使父组件被 `React.memo` 拦截，
 * 深层子组件仍可在测试中实时感知焦点切换（避开普通 getter mock 不触发重渲染的问题）。
 */
export function createWindowFocusMock(
  initialFocused = true,
): WindowFocusMockController {
  let focused = initialFocused;
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => focused;
  const getServerSnapshot = () => true;

  const setFocused = (nextFocused: boolean) => {
    if (focused === nextFocused) {
      return;
    }
    focused = nextFocused;
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  return {
    useWindowFocus: () =>
      useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot),
    setFocused,
    reset: (nextFocused = initialFocused) => {
      setFocused(nextFocused);
    },
    isFocused: getSnapshot,
  };
}

const sharedWindowFocusMock = createWindowFocusMock(true);

/** 供测试在 `vi.mock(".../shared/window/use-window-focus")` 中复用的响应式 hook。 */
export function useMockWindowFocus(): boolean {
  return sharedWindowFocusMock.useWindowFocus();
}

/** 切换共享窗口焦点状态并通知所有已订阅组件（含 `memo` 叶子节点）。 */
export function setMockWindowFocused(nextFocused: boolean): void {
  sharedWindowFocusMock.setFocused(nextFocused);
}

/** 重置共享窗口焦点 mock 状态，默认恢复为 `true`。 */
export function resetMockWindowFocus(focused = true): void {
  sharedWindowFocusMock.reset(focused);
}
