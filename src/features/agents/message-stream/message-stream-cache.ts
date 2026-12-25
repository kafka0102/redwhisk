// 结构化消息流的进程内 LRU 缓存与订阅过期标记辅助。

import type { MessageStreamState } from "./message-stream-types";

export interface CachedSessionState {
  state: MessageStreamState;
  lastAccessTime: number;
  /** 这份消息流已经覆盖到的会话日志字节。没有则切回时不补读。 */
  logOffset?: number;
  /** 上次订阅失败，下次进入必须再补齐。 */
  subscriptionStale?: boolean;
  /** 是否在只读归档模式下缓存；从运行态切到只读态时需作废旧偏移并全量重水合。 */
  readOnly?: boolean;
}

// 最大缓存的 session 数量（LRU 策略），与实例保活池硬上限 MAX_HARD_CACHED_SESSION_VIEWS 对齐。
const MAX_CACHED_SESSIONS = 8;

// 全局的 session 状态缓存。键含 projectId，避免不同项目的同号会话串缓存。
const sessionStateCache = new Map<string, CachedSessionState>();
const staleSubscriptions = new Set<string>();

function cacheKey(projectId: number, sessionId: number): string {
  return `${projectId}:${sessionId}`;
}

export function getCachedSessionState(
  projectId: number,
  sessionId: number,
): CachedSessionState | undefined {
  return sessionStateCache.get(cacheKey(projectId, sessionId));
}

export function deleteCachedSessionState(
  projectId: number,
  sessionId: number,
): void {
  const key = cacheKey(projectId, sessionId);
  sessionStateCache.delete(key);
  staleSubscriptions.delete(key);
}

export function markSubscriptionStale(
  projectId: number,
  sessionId: number,
): void {
  const key = cacheKey(projectId, sessionId);
  staleSubscriptions.add(key);
  const cached = sessionStateCache.get(key);
  if (cached) {
    cached.subscriptionStale = true;
  }
}

export function clearSubscriptionStale(
  projectId: number,
  sessionId: number,
): void {
  const key = cacheKey(projectId, sessionId);
  staleSubscriptions.delete(key);
  const cached = sessionStateCache.get(key);
  if (cached) {
    cached.subscriptionStale = false;
  }
}

export function coveredLogOffset(
  state: MessageStreamState,
): number | undefined {
  let max: number | undefined;
  for (const entry of state.entries) {
    if (entry.logOffset == null) {
      continue;
    }
    max = max == null ? entry.logOffset : Math.max(max, entry.logOffset);
  }
  return max;
}

function mergeMaxOffset(
  current: number | undefined,
  incoming: number | undefined,
): number | undefined {
  if (incoming == null) {
    return current;
  }
  return current == null ? incoming : Math.max(current, incoming);
}

export function rememberLogOffset(
  projectId: number,
  sessionId: number,
  logOffset: number | undefined,
): void {
  const cached = sessionStateCache.get(cacheKey(projectId, sessionId));
  if (!cached) {
    return;
  }
  cached.logOffset = mergeMaxOffset(cached.logOffset, logOffset);
}

export function updateCachedSessionState(
  projectId: number,
  sessionId: number,
  state: MessageStreamState,
  readOnly: boolean,
): void {
  const key = cacheKey(projectId, sessionId);
  // LRU 清理：如果超过最大数量，删除最久未使用的
  if (
    !sessionStateCache.has(key) &&
    sessionStateCache.size >= MAX_CACHED_SESSIONS
  ) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [id, cached] of sessionStateCache.entries()) {
      if (cached.lastAccessTime < oldestTime) {
        oldestTime = cached.lastAccessTime;
        oldestKey = id;
      }
    }
    if (oldestKey !== null) {
      sessionStateCache.delete(oldestKey);
    }
  }
  const previous = sessionStateCache.get(key);
  const logOffset = mergeMaxOffset(
    previous?.logOffset,
    coveredLogOffset(state),
  );
  sessionStateCache.set(key, {
    state,
    lastAccessTime: Date.now(),
    logOffset,
    subscriptionStale:
      previous?.subscriptionStale === true || staleSubscriptions.has(key),
    readOnly,
  });
}

export function clearAgentMessageStreamCacheForTest(): void {
  sessionStateCache.clear();
  staleSubscriptions.clear();
}

export function isAgentMessageStreamSubscriptionStaleForTest(
  projectId: number,
  sessionId: number,
): boolean {
  const key = cacheKey(projectId, sessionId);
  return (
    staleSubscriptions.has(key) ||
    sessionStateCache.get(key)?.subscriptionStale === true
  );
}
