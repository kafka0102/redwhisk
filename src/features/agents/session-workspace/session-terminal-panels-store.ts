import { useSyncExternalStore } from "react";

import type { SessionInlineTerminalPanelState } from "./session-inline-terminal-panel-state";

export type SessionTerminalPanelsState = Record<
  number,
  SessionInlineTerminalPanelState
>;

export type SessionTerminalPanelsListener = () => void;

const EMPTY_SESSION_TERMINAL_PANELS_STATE: SessionTerminalPanelsState = {};

let sessionTerminalPanelsState: SessionTerminalPanelsState =
  EMPTY_SESSION_TERMINAL_PANELS_STATE;
const listeners = new Set<SessionTerminalPanelsListener>();
let isNotificationScheduled = false;
let storeEpoch = 0;

function scheduleNotify(): void {
  if (isNotificationScheduled || listeners.size === 0) {
    return;
  }
  isNotificationScheduled = true;
  const scheduledEpoch = storeEpoch;
  queueMicrotask(() => {
    isNotificationScheduled = false;
    if (scheduledEpoch !== storeEpoch) {
      return;
    }
    for (const listener of Array.from(listeners)) {
      listener();
    }
  });
}

/** 读取当前所有会话的 inline terminal 面板状态快照。 */
export function getSessionTerminalPanelsState(): SessionTerminalPanelsState {
  return sessionTerminalPanelsState;
}

/** 更新会话终端面板状态并通过微任务合并异步通知订阅方，避免渲染期跨组件 setState。 */
export function setSessionTerminalPanelsState(
  updater:
    | SessionTerminalPanelsState
    | ((prev: SessionTerminalPanelsState) => SessionTerminalPanelsState),
): SessionTerminalPanelsState {
  const nextState =
    typeof updater === "function"
      ? updater(sessionTerminalPanelsState)
      : updater;
  if (Object.is(nextState, sessionTerminalPanelsState)) {
    return sessionTerminalPanelsState;
  }
  sessionTerminalPanelsState = nextState;
  scheduleNotify();
  return sessionTerminalPanelsState;
}

/** 订阅会话终端面板状态变更，返回取消订阅函数。 */
export function subscribeSessionTerminalPanelsState(
  listener: SessionTerminalPanelsListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 基于 useSyncExternalStore 订阅会话终端面板状态快照。 */
export function useSessionTerminalPanelsSnapshot(): SessionTerminalPanelsState {
  return useSyncExternalStore(
    subscribeSessionTerminalPanelsState,
    getSessionTerminalPanelsState,
    getSessionTerminalPanelsState,
  );
}

/** 清空会话终端面板 store 并作废在途微任务，仅供测试隔离使用。 */
export function clearSessionTerminalPanelsStoreForTest(): void {
  storeEpoch += 1;
  isNotificationScheduled = false;
  if (
    Object.keys(sessionTerminalPanelsState).length === 0 &&
    listeners.size === 0
  ) {
    sessionTerminalPanelsState = EMPTY_SESSION_TERMINAL_PANELS_STATE;
    return;
  }
  sessionTerminalPanelsState = EMPTY_SESSION_TERMINAL_PANELS_STATE;
  if (listeners.size > 0) {
    scheduleNotify();
  }
}
