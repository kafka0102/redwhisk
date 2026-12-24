import { useSyncExternalStore } from "react";

import type { WindowFocusState } from "../shared/window/use-window-focus";

export interface WindowFocusMockModule {
  useWindowFocus: () => boolean;
  useWindowFocusState: () => WindowFocusState;
}

export interface WindowFocusMockController {
  useWindowFocus: () => boolean;
  useWindowFocusState: () => WindowFocusState;
  setFocused: (nextFocused: boolean) => void;
  setNativeSupported: (nextNativeSupported: boolean) => void;
  reset: (focused?: boolean, nativeSupported?: boolean) => void;
  isFocused: () => boolean;
  isNativeSupported: () => boolean;
  toModuleMock: () => WindowFocusMockModule;
}

const SERVER_SNAPSHOT: WindowFocusState = {
  isFocused: true,
  isNativeSupported: true,
};

/**
 * 创建响应式的 `useWindowFocus` / `useWindowFocusState` 测试控制器。
 *
 * 基于 `useSyncExternalStore` 通知订阅者并缓存不可变快照引用，确保即使父组件被 `React.memo` 拦截，
 * 深层子组件仍可在测试中实时感知焦点与原生支持状态切换，且未变更时保持引用稳定。
 */
export function createWindowFocusMock(
  initialFocused = true,
  initialNativeSupported = true,
): WindowFocusMockController {
  let snapshot: WindowFocusState = {
    isFocused: initialFocused,
    isNativeSupported: initialNativeSupported,
  };
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => snapshot;
  const getServerSnapshot = () => SERVER_SNAPSHOT;

  const updateSnapshot = (
    nextFocused: boolean,
    nextNativeSupported: boolean,
  ) => {
    if (
      snapshot.isFocused === nextFocused &&
      snapshot.isNativeSupported === nextNativeSupported
    ) {
      return;
    }
    snapshot = {
      isFocused: nextFocused,
      isNativeSupported: nextNativeSupported,
    };
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const setFocused = (nextFocused: boolean) => {
    updateSnapshot(nextFocused, snapshot.isNativeSupported);
  };

  const setNativeSupported = (nextNativeSupported: boolean) => {
    updateSnapshot(snapshot.isFocused, nextNativeSupported);
  };

  const useWindowFocusState = (): WindowFocusState =>
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const useWindowFocus = (): boolean => useWindowFocusState().isFocused;

  const toModuleMock = (): WindowFocusMockModule => ({
    useWindowFocus,
    useWindowFocusState,
  });

  return {
    useWindowFocus,
    useWindowFocusState,
    setFocused,
    setNativeSupported,
    reset: (
      nextFocused = initialFocused,
      nextNativeSupported = initialNativeSupported,
    ) => {
      updateSnapshot(nextFocused, nextNativeSupported);
    },
    isFocused: () => snapshot.isFocused,
    isNativeSupported: () => snapshot.isNativeSupported,
    toModuleMock,
  };
}

const sharedWindowFocusMock = createWindowFocusMock(true, true);

/** 供测试在 `vi.mock(".../shared/window/use-window-focus")` 中复用的响应式 hook。 */
export function useMockWindowFocus(): boolean {
  return sharedWindowFocusMock.useWindowFocus();
}

/** 供测试在 `vi.mock(".../shared/window/use-window-focus")` 中复用的完整状态 hook。 */
export function useMockWindowFocusState(): WindowFocusState {
  return sharedWindowFocusMock.useWindowFocusState();
}

/** 返回绑定到共享控制器的模块 mock 对象（同时导出 `useWindowFocus` 与 `useWindowFocusState`）。 */
export function createWindowFocusModuleMock(): WindowFocusMockModule {
  return sharedWindowFocusMock.toModuleMock();
}

/** 切换共享窗口焦点状态并通知所有已订阅组件（含 `memo` 叶子节点）。 */
export function setMockWindowFocused(nextFocused: boolean): void {
  sharedWindowFocusMock.setFocused(nextFocused);
}

/** 切换共享窗口原生焦点 API 可用标记并通知所有已订阅组件。 */
export function setMockWindowNativeSupported(
  nextNativeSupported: boolean,
): void {
  sharedWindowFocusMock.setNativeSupported(nextNativeSupported);
}

/** 重置共享窗口焦点 mock 状态，默认恢复为 `{ isFocused: true, isNativeSupported: true }`。 */
export function resetMockWindowFocus(
  focused = true,
  nativeSupported = true,
): void {
  sharedWindowFocusMock.reset(focused, nativeSupported);
}
