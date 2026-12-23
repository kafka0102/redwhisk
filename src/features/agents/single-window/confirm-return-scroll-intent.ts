import { useCallback, useSyncExternalStore } from "react";

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

export const MAX_CONFIRM_RETURN_SCROLL_INTENTS = 200;

let nextToken = 0;
const pendingTokenByKey = new Map<string, number>();
const listenersByKey = new Map<string, Set<() => void>>();

function notifyKey(key: string): void {
  const listeners = listenersByKey.get(key);
  if (!listeners) {
    return;
  }
  for (const listener of [...listeners]) {
    listener();
  }
}

function subscribeConfirmReturnScrollKey(
  key: string | null,
  listener: () => void,
): () => void {
  if (key === null) {
    return () => {};
  }
  let listeners = listenersByKey.get(key);
  if (!listeners) {
    listeners = new Set();
    listenersByKey.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      listenersByKey.delete(key);
    }
  };
}

function readConfirmReturnScrollSnapshot(key: string | null): number | null {
  if (key === null) {
    return null;
  }
  return pendingTokenByKey.get(key) ?? null;
}

/** 构造结构化消息流 / TUI 会话视图的橘红切入滚底意图键。 */
export function sessionConfirmReturnScrollKey(sessionId: number): string {
  return `session:${sessionId}`;
}

/** 构造小队协作总览流的橘红切入滚底意图键。 */
export function teamCollabConfirmReturnScrollKey(runId: number): string {
  return `team-collab:${runId}`;
}

/** 为指定意图键写入新的单调递增正整数 token，并通知对应订阅者。 */
export function requestConfirmReturnScroll(key: string): number {
  nextToken += 1;
  const token = nextToken;
  touchLruEntry(pendingTokenByKey, key, token);
  evictLruEntries(
    pendingTokenByKey,
    MAX_CONFIRM_RETURN_SCROLL_INTENTS,
    () => false,
    (evictedKey) => {
      notifyKey(evictedKey);
    },
  );
  notifyKey(key);
  return token;
}

/** 读取指定意图键当前挂起的 token 并刷新其 LRU 活跃度；缺失时返回 null。 */
export function peekConfirmReturnScrollToken(key: string): number | null {
  const existing = pendingTokenByKey.get(key);
  if (existing === undefined) {
    return null;
  }
  touchLruEntry(pendingTokenByKey, key, existing);
  return existing;
}

/** 仅当存储的 token 严格等于传入 token 时删除并通知订阅者。 */
export function consumeConfirmReturnScrollToken(
  key: string,
  token: number,
): boolean {
  if (pendingTokenByKey.get(key) !== token) {
    return false;
  }
  pendingTokenByKey.delete(key);
  notifyKey(key);
  return true;
}

/** 清理指定意图键的待消费 token；不存在时不触发通知。 */
export function clearConfirmReturnScrollIntent(key: string): void {
  if (!pendingTokenByKey.delete(key)) {
    return;
  }
  notifyKey(key);
}

/** 响应式订阅指定意图键的待消费 token；传入 null 时始终返回 null。 */
export function usePendingConfirmReturnScrollToken(
  key: string | null,
): number | null {
  const subscribe = useCallback(
    (listener: () => void) => subscribeConfirmReturnScrollKey(key, listener),
    [key],
  );
  const getSnapshot = useCallback(
    () => readConfirmReturnScrollSnapshot(key),
    [key],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 仅供测试隔离：module-level 单例会跨用例残留。 */
export function resetConfirmReturnScrollIntentsForTests(): void {
  nextToken = 0;
  pendingTokenByKey.clear();
  listenersByKey.clear();
}
