import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let isSubscribed = false;
let hasWindowListeners = false;
let currentFocused = true;

/** 读取指定或全局 document 的焦点状态；环境不可用或传入 null 时回退 true。 */
export function readDocumentHasFocus(
  doc?: Pick<Document, "hasFocus"> | null,
): boolean {
  const target =
    doc !== undefined ? doc : typeof document !== "undefined" ? document : null;
  return target ? target.hasFocus() : true;
}

function emitDocumentFocus(nextFocused: boolean): void {
  if (currentFocused === nextFocused) {
    return;
  }
  currentFocused = nextFocused;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function onWindowFocus(): void {
  emitDocumentFocus(true);
}

function onWindowBlur(): void {
  emitDocumentFocus(false);
}

function startSubscription(): void {
  isSubscribed = true;
  currentFocused = readDocumentHasFocus();
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("blur", onWindowBlur);
    hasWindowListeners = true;
  }
}

function stopSubscription(): void {
  isSubscribed = false;
  if (hasWindowListeners) {
    window.removeEventListener("focus", onWindowFocus);
    window.removeEventListener("blur", onWindowBlur);
    hasWindowListeners = false;
  }
}

export function subscribeDocumentFocus(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    startSubscription();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopSubscription();
    }
  };
}

function noopUnsubscribe(): void {}

function noopSubscribe(): () => void {
  return noopUnsubscribe;
}

export function getDocumentFocusSnapshot(): boolean {
  return isSubscribed ? currentFocused : readDocumentHasFocus();
}

function getServerSnapshot(): boolean {
  return true;
}

/** 订阅浏览器窗口 focus / blur 事件，返回当前窗口是否聚焦。 */
export function useDocumentFocus(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribeDocumentFocus : noopSubscribe,
    enabled ? getDocumentFocusSnapshot : getServerSnapshot,
    getServerSnapshot,
  );
}
