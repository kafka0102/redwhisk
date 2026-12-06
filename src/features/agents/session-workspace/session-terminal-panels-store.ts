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

function updatePanelWithRemainingTerminals(
  panelState: SessionInlineTerminalPanelState,
  remainingTerminals: SessionInlineTerminalPanelState["terminals"],
  removedSet: ReadonlySet<number>,
): SessionInlineTerminalPanelState | null {
  if (remainingTerminals.length === 0) {
    return null;
  }

  const activeTerminalSessionId =
    panelState.activeTerminalSessionId !== null &&
    removedSet.has(panelState.activeTerminalSessionId)
      ? remainingTerminals[0].terminalSessionId
      : panelState.activeTerminalSessionId;

  return {
    ...panelState,
    activeTerminalSessionId,
    closingTerminalSessionIds: panelState.closingTerminalSessionIds.filter(
      (id) => !removedSet.has(id),
    ),
    terminals: remainingTerminals,
  };
}

/** 移除指定 session 的普通 shell 终端，保留 `original_session` tab；返回被移除终端 ID。 */
export function clearShellTerminalsForSession(sessionId: number): number[] {
  let removedIds: number[] = [];

  setSessionTerminalPanelsState((prev) => {
    const panelState = prev[sessionId];
    if (!panelState) {
      return prev;
    }

    const removed = panelState.terminals.filter(
      (terminal) => terminal.kind !== "original_session",
    );
    if (removed.length === 0) {
      return prev;
    }

    removedIds = removed.map((terminal) => terminal.terminalSessionId);
    const removedSet = new Set(removedIds);
    const remainingTerminals = panelState.terminals.filter(
      (terminal) => terminal.kind === "original_session",
    );
    const nextPanel = updatePanelWithRemainingTerminals(
      panelState,
      remainingTerminals,
      removedSet,
    );

    if (nextPanel === null) {
      const { [sessionId]: _removed, ...rest } = prev;
      return rest;
    }
    return {
      ...prev,
      [sessionId]: nextPanel,
    };
  });

  return removedIds;
}

/** 移除指定 session 名下全部终端（含 `original_session`），用于 session 被删除后清理。 */
export function clearAllTerminalsForSession(sessionId: number): number[] {
  let removedIds: number[] = [];

  setSessionTerminalPanelsState((prev) => {
    const panelState = prev[sessionId];
    if (!panelState) {
      return prev;
    }
    removedIds = panelState.terminals.map(
      (terminal) => terminal.terminalSessionId,
    );
    const { [sessionId]: _removed, ...rest } = prev;
    return rest;
  });

  return removedIds;
}

export interface PruneInactiveSessionTerminalsParams {
  activeTerminalSessionIds: ReadonlySet<number>;
  candidateTerminalSessionIds: ReadonlySet<number>;
}

/**
 * 仅裁剪「请求发出前已存在（在 candidateTerminalSessionIds 中）且后端实态未存活」
 * 的普通 shell 终端，避免误伤并发新建或 `original_session` tab。
 */
export function pruneInactiveSessionTerminals({
  activeTerminalSessionIds,
  candidateTerminalSessionIds,
}: PruneInactiveSessionTerminalsParams): number[] {
  if (candidateTerminalSessionIds.size === 0) {
    return [];
  }

  const removedIds: number[] = [];

  setSessionTerminalPanelsState((prev) => {
    let changed = false;
    const nextState: SessionTerminalPanelsState = {};

    for (const [sessionIdKey, panelState] of Object.entries(prev)) {
      const sessionId = Number(sessionIdKey);
      const removedInPanel: number[] = [];
      const remainingTerminals = panelState.terminals.filter((terminal) => {
        const shouldPrune =
          terminal.kind !== "original_session" &&
          candidateTerminalSessionIds.has(terminal.terminalSessionId) &&
          !activeTerminalSessionIds.has(terminal.terminalSessionId);
        if (shouldPrune) {
          removedInPanel.push(terminal.terminalSessionId);
        }
        return !shouldPrune;
      });

      if (removedInPanel.length === 0) {
        nextState[sessionId] = panelState;
        continue;
      }

      changed = true;
      removedIds.push(...removedInPanel);
      const nextPanel = updatePanelWithRemainingTerminals(
        panelState,
        remainingTerminals,
        new Set(removedInPanel),
      );
      if (nextPanel !== null) {
        nextState[sessionId] = nextPanel;
      }
    }

    return changed ? nextState : prev;
  });

  return removedIds;
}
