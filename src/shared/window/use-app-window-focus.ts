import { useEffect, useRef } from "react";

import {
  getDocumentFocusSnapshot,
  subscribeDocumentFocus,
  useDocumentFocus,
} from "./use-document-focus";
import {
  getWindowFocusStateSnapshot,
  hasNativeWindowFocusValue,
  subscribeWindowFocusState,
  useWindowFocusState,
} from "./use-window-focus";

export type AppWindowFocusPriority = "high" | "normal";

export type AppWindowFocusListener = (isFocused: boolean) => void;

export interface SubscribeAppWindowFocusOptions {
  priority?: AppWindowFocusPriority;
}

const highListeners = new Set<AppWindowFocusListener>();
const normalListeners = new Set<AppWindowFocusListener>();
let unsubWindow: (() => void) | null = null;
let unsubDocument: (() => void) | null = null;
let currentFocused = true;

function totalListenerCount(): number {
  return highListeners.size + normalListeners.size;
}

function resolveCurrentAppWindowFocus(): boolean {
  return hasNativeWindowFocusValue()
    ? getWindowFocusStateSnapshot().isFocused
    : getDocumentFocusSnapshot();
}

function dispatchFocusChange(nextFocused: boolean): void {
  if (currentFocused === nextFocused) {
    return;
  }
  currentFocused = nextFocused;
  for (const listener of Array.from(highListeners)) {
    if (highListeners.has(listener)) {
      listener(nextFocused);
    }
  }
  for (const listener of Array.from(normalListeners)) {
    if (normalListeners.has(listener)) {
      listener(nextFocused);
    }
  }
}

function syncDocumentSubscription(isNativeSupported: boolean): void {
  if (isNativeSupported) {
    if (unsubDocument) {
      const teardown = unsubDocument;
      unsubDocument = null;
      teardown();
    }
    return;
  }
  if (!unsubDocument) {
    unsubDocument = subscribeDocumentFocus(handleUnderlyingFocusChange);
  }
}

function handleUnderlyingFocusChange(): void {
  const windowState = getWindowFocusStateSnapshot();
  syncDocumentSubscription(windowState.isNativeSupported);
  if (windowState.isNativeSupported && !hasNativeWindowFocusValue()) {
    return;
  }
  dispatchFocusChange(resolveCurrentAppWindowFocus());
}

function startAppFocusSubscription(): void {
  unsubWindow = subscribeWindowFocusState(handleUnderlyingFocusChange);
  syncDocumentSubscription(getWindowFocusStateSnapshot().isNativeSupported);
  currentFocused = resolveCurrentAppWindowFocus();
}

function stopAppFocusSubscription(): void {
  const teardownDocument = unsubDocument;
  unsubDocument = null;
  teardownDocument?.();
  const teardownWindow = unsubWindow;
  unsubWindow = null;
  teardownWindow?.();
  currentFocused = true;
}

/** 读取当前统一应用窗口焦点快照（活跃订阅期间返回 currentFocused，无订阅时实时回退且不产生额外监听）。 */
export function getAppWindowFocusSnapshot(): boolean {
  return totalListenerCount() > 0
    ? currentFocused
    : resolveCurrentAppWindowFocus();
}

/**
 * 非渲染式订阅统一应用窗口焦点：
 * - 首个订阅挂载原生监听，原生不可用时按需回退 document 监听并在原生可用时卸载；
 * - 全部退订后释放底层监听并复位内部缓存状态；
 * - 焦点切换严格先分发 `"high"` 再分发 `"normal"`，值未变零通知。
 */
export function subscribeAppWindowFocus(
  listener: AppWindowFocusListener,
  options?: SubscribeAppWindowFocusOptions,
): () => void {
  const targetSet =
    options?.priority === "high" ? highListeners : normalListeners;
  const shouldStart = totalListenerCount() === 0;
  targetSet.add(listener);
  if (shouldStart) {
    startAppFocusSubscription();
  }
  return () => {
    targetSet.delete(listener);
    if (totalListenerCount() === 0) {
      stopAppFocusSubscription();
    }
  };
}

/** 以 ref 暴露最新应用窗口焦点（仅使用 `useRef` + `useEffect`，焦点变更零重渲染）。 */
export function useAppWindowFocusRef(): Readonly<{ current: boolean }> {
  const focusRef = useRef<boolean>(getAppWindowFocusSnapshot());

  useEffect(() => {
    focusRef.current = getAppWindowFocusSnapshot();
    return subscribeAppWindowFocus((isFocused) => {
      focusRef.current = isFocused;
    });
  }, []);

  return focusRef;
}

/**
 * 统一的应用窗口焦点单一事实源：
 * - 原生 Tauri 窗口焦点 API 可用时，以原生 OS 窗口焦点为准（不受 `document.hasFocus()` 失真阻断）；
 * - 原生 API 不可用时（浏览器预览 / 测试环境 / 调用失败），回退到 `useDocumentFocus()`。
 */
export function useAppWindowFocus(): boolean {
  const { isFocused, isNativeSupported } = useWindowFocusState();
  const documentFocused = useDocumentFocus(!isNativeSupported);
  return isNativeSupported ? isFocused : documentFocused;
}
