// 按作用域缓存 `listAgentSlashCommands` 响应（短 TTL + LRU + in-flight 去重）。
//
// 作用域键：`projectId::sessionId|draft::agentProfileId|none::workspacePath|none`。
// `availability === "pending_connection"` 与失败响应均不缓存；收到
// `available_commands_updated` 流式事件时经 `writeAgentSlashCommandsCache` 覆写并刷新 TTL。

import {
  listAgentSlashCommands,
  type ListAgentSlashCommandsResponse,
} from "../agent-slash-commands";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

/** Slash 命令缓存 TTL（30 秒）。 */
export const AGENT_SLASH_COMMANDS_CACHE_TTL_MS = 30_000;
/** Slash 命令缓存 LRU 容量上限（保留最近访问的 200 个作用域）。 */
export const MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES = 200;

export interface AgentSlashCommandsCacheScope {
  projectId: number;
  sessionId?: number | null;
  agentProfileId?: number | null;
  workspacePath?: string | null;
}

interface CachedSlashEntry {
  value: ListAgentSlashCommandsResponse;
  cachedAt: number;
}

interface InFlightSlashEntry {
  promise: Promise<ListAgentSlashCommandsResponse>;
}

const slashCache = new Map<string, CachedSlashEntry>();
const inFlightSlash = new Map<string, InFlightSlashEntry>();
/** 按作用域记录最新有效 epoch/version；清理时删除键、重发或实时覆写时递增，拦截陈旧回写。 */
const latestVersionByKey = new Map<string, number>();
let nextRequestVersion = 0;

function scopeKeyOf(scope: AgentSlashCommandsCacheScope): string {
  return `${scope.projectId}::${scope.sessionId ?? "draft"}::${scope.agentProfileId ?? "none"}::${scope.workspacePath ?? "none"}`;
}

function writeSlashCacheEntry(
  key: string,
  value: ListAgentSlashCommandsResponse,
): void {
  touchLruEntry(slashCache, key, { value, cachedAt: Date.now() });
  evictLruEntries(
    slashCache,
    MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES,
    () => false,
    (evictedKey) => {
      latestVersionByKey.delete(evictedKey);
    },
  );
}

function clearByPredicate(matchesKey: (key: string) => boolean): void {
  for (const key of [...slashCache.keys()]) {
    if (matchesKey(key)) {
      slashCache.delete(key);
    }
  }
  for (const key of [...inFlightSlash.keys()]) {
    if (matchesKey(key)) {
      inFlightSlash.delete(key);
    }
  }
  for (const key of [...latestVersionByKey.keys()]) {
    if (matchesKey(key)) {
      latestVersionByKey.delete(key);
    }
  }
}

/**
 * 读取指定作用域的 Slash 命令列表：命中新鲜缓存或复用同作用域在途请求。
 */
export function fetchAgentSlashCommandsCached(
  scope: AgentSlashCommandsCacheScope,
): Promise<ListAgentSlashCommandsResponse> {
  const key = scopeKeyOf(scope);
  const cached = slashCache.get(key);
  if (cached) {
    if (Date.now() - cached.cachedAt < AGENT_SLASH_COMMANDS_CACHE_TTL_MS) {
      touchLruEntry(slashCache, key, cached);
      return Promise.resolve(cached.value);
    }
    slashCache.delete(key);
  }

  const existing = inFlightSlash.get(key);
  if (existing) {
    return existing.promise;
  }

  const version = ++nextRequestVersion;
  latestVersionByKey.set(key, version);

  const entry: InFlightSlashEntry = {
    promise: listAgentSlashCommands({
      projectId: scope.projectId,
      sessionId: scope.sessionId ?? null,
      agentProfileId: scope.agentProfileId ?? null,
      workspacePath: scope.workspacePath ?? null,
    })
      .then((response) => {
        if (
          latestVersionByKey.get(key) === version &&
          response.availability !== "pending_connection"
        ) {
          writeSlashCacheEntry(key, response);
        }
        return response;
      })
      .finally(() => {
        if (inFlightSlash.get(key) === entry) {
          inFlightSlash.delete(key);
        }
        if (latestVersionByKey.get(key) === version && !slashCache.has(key)) {
          latestVersionByKey.delete(key);
        }
      }),
  };

  inFlightSlash.set(key, entry);
  return entry.promise;
}

/**
 * 用流式 `available_commands_updated` 等实时结果覆写指定作用域缓存并刷新时间戳。
 */
export function writeAgentSlashCommandsCache(
  scope: AgentSlashCommandsCacheScope,
  response: ListAgentSlashCommandsResponse,
): void {
  if (response.availability === "pending_connection") {
    return;
  }
  const key = scopeKeyOf(scope);
  latestVersionByKey.set(key, ++nextRequestVersion);
  writeSlashCacheEntry(key, response);
}

/** 清理指定项目的 Slash 命令缓存与在途记录，递增 epoch 拦截陈旧回写。 */
export function clearAgentSlashCommandsCacheForProject(
  projectId: number,
): void {
  const prefix = `${projectId}::`;
  clearByPredicate((key) => key.startsWith(prefix));
}

/** 清理指定会话的 Slash 命令缓存与在途记录，递增 epoch 拦截陈旧回写。 */
export function clearAgentSlashCommandsCacheForSession(
  sessionId: number,
): void {
  const expectedSession = String(sessionId);
  clearByPredicate((key) => key.split("::", 2)[1] === expectedSession);
}

/** 清空全部 Slash 命令缓存与在途记录；仅供测试隔离使用。 */
export function clearAgentSlashCommandsCacheForTest(): void {
  slashCache.clear();
  inFlightSlash.clear();
  latestVersionByKey.clear();
}

/** 返回版本跟踪表当前条目数；仅供测试核对清理行为。 */
export function getAgentSlashCommandsVersionEntryCountForTest(): number {
  return latestVersionByKey.size;
}
