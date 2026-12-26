import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";

export interface WindowFocusState {
  isFocused: boolean;
  isNativeSupported: boolean;
}

const DEFAULT_SNAPSHOT: WindowFocusState = {
  isFocused: true,
  isNativeSupported: false,
};

const listeners = new Set<() => void>();
let currentSnapshot: WindowFocusState = DEFAULT_SNAPSHOT;
let activeEpoch = 0;
let isSubscribedToWindow = false;
let hasResolvedFocusValue = false;
let unlistenFocus: (() => void) | undefined;

function notifyListeners(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function emitSnapshotChange(
  nextFocused: boolean,
  nextNativeSupported: boolean,
): void {
  if (
    currentSnapshot.isFocused === nextFocused &&
    currentSnapshot.isNativeSupported === nextNativeSupported
  ) {
    return;
  }
  currentSnapshot = {
    isFocused: nextFocused,
    isNativeSupported: nextNativeSupported,
  };
  notifyListeners();
}

function emitResolvedNativeFocus(nextFocused: boolean): void {
  const becameResolved = !hasResolvedFocusValue;
  hasResolvedFocusValue = true;
  const previousSnapshot = currentSnapshot;
  emitSnapshotChange(nextFocused, true);
  if (becameResolved && currentSnapshot === previousSnapshot) {
    notifyListeners();
  }
}

function startWindowFocusSubscription(): void {
  isSubscribedToWindow = true;
  const epoch = ++activeEpoch;
  let hasFocusEvent = false;

  try {
    const currentWindow = getCurrentWindow();

    // 先注册事件监听，避免缺乏 onFocusChanged 的环境中 isFocused microtask 误置原生支持。
    void currentWindow
      .onFocusChanged((event) => {
        if (activeEpoch !== epoch || !isSubscribedToWindow) {
          return;
        }
        hasFocusEvent = true;
        emitResolvedNativeFocus(Boolean(event.payload));
      })
      .then((nextUnlisten) => {
        if (activeEpoch !== epoch || !isSubscribedToWindow) {
          nextUnlisten();
          return;
        }
        unlistenFocus = nextUnlisten;
        emitSnapshotChange(currentSnapshot.isFocused, true);
      })
      .catch(() => {});

    void currentWindow
      .isFocused()
      .then((focused) => {
        if (activeEpoch !== epoch || !isSubscribedToWindow || hasFocusEvent) {
          return;
        }
        emitResolvedNativeFocus(Boolean(focused));
      })
      .catch(() => {});
  } catch {
    // 非窗口环境（测试 / 浏览器预览）：保持默认「聚焦且原生不可用」。
  }
}

function stopWindowFocusSubscription(): void {
  activeEpoch += 1;
  isSubscribedToWindow = false;
  hasResolvedFocusValue = false;
  const teardown = unlistenFocus;
  unlistenFocus = undefined;
  teardown?.();
  currentSnapshot = DEFAULT_SNAPSHOT;
}

/** 返回原生窗口焦点值是否已由 `isFocused()` 或 `onFocusChanged` 实际解析过。 */
export function hasNativeWindowFocusValue(): boolean {
  return hasResolvedFocusValue;
}

export function subscribeWindowFocusState(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    startWindowFocusSubscription();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWindowFocusSubscription();
    }
  };
}

export function getWindowFocusStateSnapshot(): WindowFocusState {
  return currentSnapshot;
}

function getServerSnapshot(): WindowFocusState {
  return DEFAULT_SNAPSHOT;
}

/**
 * 订阅原生 Tauri OS 级窗口焦点状态与原生 API 可用性。
 *
 * 全模块共享单一 `useSyncExternalStore` 订阅，并在所有组件卸载后释放底层监听与重置状态。
 * 原生 `onFocusChanged` 成功注册或 `isFocused` 成功返回时置 `isNativeSupported = true`；
 * 无法判定时（非 Tauri 环境、API 不可用或抛错/拒绝）保持 `{ isFocused: true, isNativeSupported: false }`。
 */
export function useWindowFocusState(): WindowFocusState {
  return useSyncExternalStore(
    subscribeWindowFocusState,
    getWindowFocusStateSnapshot,
    getServerSnapshot,
  );
}

/**
 * 当前窗口是否获得焦点（OS 级窗口焦点），用于停掉后台窗口的轮询。
 *
 * 多个项目窗口会同时挂载同一批轮询，而 `document.visibilityState` 对未最小化的
 * 后台窗口仍是 `visible`：只看可见性无法区分「用户正在看的窗口」与「被切到后面的
 * 窗口」，git 子进程与 IPC 会按窗口数线性叠加。这里取 Tauri 窗口焦点（与
 * `agentSessionNotificationTransport.isWindowFocused` 同源）。
 *
 * 不用 `document.hasFocus()`：它反映的是 webview 内容是否持有 DOM 焦点，用户点窗口
 * 标题栏 / 原生菜单时会变 false，导致「正在看的窗口」被误判为后台而停掉轮询。
 *
 * 全模块共享单一 `useSyncExternalStore` 订阅，并在所有组件卸载后释放底层监听与重置状态。
 * 无法判定时（非 Tauri 环境、API 不可用）保持 `true`，即维持既有轮询行为。
 */
export function useWindowFocus(): boolean {
  return useWindowFocusState().isFocused;
}
