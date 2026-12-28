// 结构化消息流的进程内 LRU 缓存与订阅过期标记辅助。

import type { TimelineViewScope } from "../agent-stream-types";
import {
  estimateEntriesBytes,
  MAX_TOTAL_CACHE_BYTES,
} from "./message-stream-memory";
import type { MessageStreamState } from "./message-stream-types";

export interface CachedSessionState {
  state: MessageStreamState;
  lastAccessTime: number;
  /** 估算内存字节数，用于全局 32 MiB 缓存池预算控制。 */
  estimatedBytes: number;
  /** 这份消息流已经覆盖到的会话日志字节。没有则切回时不补读。 */
  logOffset?: number;
  /** 上次订阅失败，下次进入必须再补齐。 */
  subscriptionStale?: boolean;
  /** 是否在只读归档模式下缓存；从运行态切到只读态时需作废旧偏移并全量重水合。 */
  readOnly?: boolean;
}

// 最大缓存的 session 数量（LRU 策略），保留多于 DOM 保活池硬上限的近期会话内存态。
const MAX_CACHED_SESSIONS = 8;

// 全局的 session 状态缓存。键为 projectId:sessionId:viewScope:subagentId。
const sessionStateCache = new Map<string, CachedSessionState>();
const staleSubscriptions = new Set<string>();
let activeProtectedSessionId: number | null = null;
let keptAliveSessionIds: ReadonlySet<number> = new Set();

function sessionKeyPrefix(projectId: number, sessionId: number): string {
  return `${projectId}:${sessionId}:`;
}

function cacheKey(
  projectId: number,
  sessionId: number,
  viewScope: TimelineViewScope = "all",
  subagentId: string | null = null,
): string {
  return `${sessionKeyPrefix(projectId, sessionId)}${viewScope}:${subagentId ?? ""}`;
}

function parseSessionIdFromKey(key: string): number {
  const firstColon = key.indexOf(":");
  const secondColon = key.indexOf(":", firstColon + 1);
  return Number(key.slice(firstColon + 1, secondColon));
}

function isProtectedCacheKey(key: string): boolean {
  const sessionId = parseSessionIdFromKey(key);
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
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): CachedSessionState | undefined {
  const cached = sessionStateCache.get(
    cacheKey(projectId, sessionId, viewScope, subagentId),
  );
  if (cached) {
    cached.lastAccessTime = Date.now();
  }
  return cached;
}

export function deleteCachedSessionState(
  projectId: number,
  sessionId: number,
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): void {
  const key = cacheKey(projectId, sessionId, viewScope, subagentId);
  sessionStateCache.delete(key);
  staleSubscriptions.delete(key);
}

/** 一次清除指定会话的全部 viewScope 与 subagentId 缓存及订阅过期标记。 */
export function deleteCachedSessionStatesForSession(
  projectId: number,
  sessionId: number,
): void {
  const prefix = sessionKeyPrefix(projectId, sessionId);
  for (const key of Array.from(sessionStateCache.keys())) {
    if (key.startsWith(prefix)) {
      sessionStateCache.delete(key);
    }
  }
  for (const key of Array.from(staleSubscriptions)) {
    if (key.startsWith(prefix)) {
      staleSubscriptions.delete(key);
    }
  }
}

export function markSubscriptionStale(
  projectId: number,
  sessionId: number,
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): void {
  const key = cacheKey(projectId, sessionId, viewScope, subagentId);
  staleSubscriptions.add(key);
  const cached = sessionStateCache.get(key);
  if (cached) {
    cached.subscriptionStale = true;
  }
}

export function clearSubscriptionStale(
  projectId: number,
  sessionId: number,
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): void {
  const key = cacheKey(projectId, sessionId, viewScope, subagentId);
  staleSubscriptions.delete(key);
  const cached = sessionStateCache.get(key);
  if (cached) {
    cached.subscriptionStale = false;
  }
}

export function coveredLogOffset(
  state: MessageStreamState,
): number | undefined {
  if (state.latestLogOffset != null) {
    return state.latestLogOffset;
  }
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
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): void {
  const cached = sessionStateCache.get(
    cacheKey(projectId, sessionId, viewScope, subagentId),
  );
  if (!cached) {
    return;
  }
  cached.logOffset = mergeMaxOffset(cached.logOffset, logOffset);
}

function totalCachedBytes(): number {
  let total = 0;
  for (const cached of sessionStateCache.values()) {
    total += cached.estimatedBytes;
  }
  return total;
}

function findEvictionKey(excludeKey: string): string | null {
  let oldestUnprotectedKey: string | null = null;
  let oldestUnprotectedTime = Infinity;
  let oldestAnyKey: string | null = null;
  let oldestAnyTime = Infinity;
  for (const [id, cached] of sessionStateCache.entries()) {
    if (id === excludeKey) {
      continue;
    }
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
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): void {
  const key = cacheKey(projectId, sessionId, viewScope, subagentId);
  const previous = sessionStateCache.get(key);
  const estimatedBytes =
    state.estimatedMemoryBytes ?? estimateEntriesBytes(state.entries);
  const logOffset = mergeMaxOffset(
    previous?.logOffset,
    coveredLogOffset(state),
  );
  sessionStateCache.set(key, {
    state,
    lastAccessTime: Date.now(),
    estimatedBytes,
    logOffset,
    subscriptionStale:
      previous?.subscriptionStale === true || staleSubscriptions.has(key),
    readOnly,
  });

  // LRU 驱逐：兼顾槽位数 <= 8 与总字节 <= 32 MiB，优先驱逐非保护会话，永不驱逐刚写入的当前 key。
  while (
    sessionStateCache.size > MAX_CACHED_SESSIONS ||
    totalCachedBytes() > MAX_TOTAL_CACHE_BYTES
  ) {
    const oldestKey = findEvictionKey(key);
    if (oldestKey === null) {
      break;
    }
    sessionStateCache.delete(oldestKey);
  }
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
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): boolean {
  const key = cacheKey(projectId, sessionId, viewScope, subagentId);
  return (
    staleSubscriptions.has(key) ||
    sessionStateCache.get(key)?.subscriptionStale === true
  );
}
