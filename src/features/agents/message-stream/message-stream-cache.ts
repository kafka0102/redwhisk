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

// 最大缓存的 session 数量（LRU 策略），保留多于 DOM 保活池硬上限的近期会话内存态。
const MAX_CACHED_SESSIONS = 8;

// 全局的 session 状态缓存。键含 projectId，避免不同项目的同号会话串缓存。
const sessionStateCache = new Map<string, CachedSessionState>();
const staleSubscriptions = new Set<string>();
let activeProtectedSessionId: number | null = null;
let keptAliveSessionIds: ReadonlySet<number> = new Set();

function cacheKey(projectId: number, sessionId: number): string {
  return `${projectId}:${sessionId}`;
}

function isProtectedCacheKey(key: string): boolean {
  const sessionId = Number(key.slice(key.indexOf(":") + 1));
  return (
    sessionId === activeProtectedSessionId || keptAliveSessionIds.has(sessionId)
  );
}

/** 同步当前活跃会话与保活池 ID，避免正在使用的会话在 LRU 淘汰时被驱逐。 */
export function syncProtectedMessageStreamSessionIds(
  activeSessionId: number | null,
  sessionIds: readonly number[],
): void {
  activeProtectedSessionId = activeSessionId;
  keptAliveSessionIds = new Set(sessionIds);
}

export function getCachedSessionState(
  projectId: number,
  sessionId: number,
): CachedSessionState | undefined {
  const cached = sessionStateCache.get(cacheKey(projectId, sessionId));
  if (cached) {
    cached.lastAccessTime = Date.now();
  }
  return cached;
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

function findEvictionKey(): string | null {
  let oldestUnprotectedKey: string | null = null;
  let oldestUnprotectedTime = Infinity;
  let oldestAnyKey: string | null = null;
  let oldestAnyTime = Infinity;
  for (const [id, cached] of sessionStateCache.entries()) {
    if (cached.lastAccessTime < oldestAnyTime) {
      oldestAnyTime = cached.lastAccessTime;
      oldestAnyKey = id;
    }
    if (
      !isProtectedCacheKey(id) &&
      cached.lastAccessTime < oldestUnprotectedTime
    ) {
      oldestUnprotectedTime = cached.lastAccessTime;
      oldestUnprotectedKey = id;
    }
  }
  return oldestUnprotectedKey ?? oldestAnyKey;
}

export function updateCachedSessionState(
  projectId: number,
  sessionId: number,
  state: MessageStreamState,
  readOnly: boolean,
): void {
  const key = cacheKey(projectId, sessionId);
  // LRU 清理：优先淘汰未受保护最旧项，全部受保护时回退淘汰全局最旧项。
  if (
    !sessionStateCache.has(key) &&
    sessionStateCache.size >= MAX_CACHED_SESSIONS
  ) {
    const oldestKey = findEvictionKey();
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
  activeProtectedSessionId = null;
  keptAliveSessionIds = new Set();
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
