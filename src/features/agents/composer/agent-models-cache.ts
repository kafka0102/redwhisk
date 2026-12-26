// 按 `(projectId, sessionId)` 缓存 `listAgentModels` 响应（短 TTL + LRU + in-flight 去重）。
//
// 供 `useAgentModels` 与 `useAgentTuiSessionResume` 共享，消除 JSON↔TUI 切换及活跃 TUI
// 切回时的重复 `list_agent_models` IPC。失败不缓存；`forceRefresh` 穿透读取与在途复用；
// `primeAgentModelsCache` 供 `listAgentProfileModels` 刷新同步回写；`clear*` 递增 epoch
// 防止清理前发起的在途请求完成后陈旧回写。

import { listAgentModels } from "../agent-session-commands";
import type { ListAgentModelsResult } from "../agent-stream-types";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

/** 模型列表缓存 TTL（30 秒）。 */
export const AGENT_MODELS_CACHE_TTL_MS = 30_000;
/** 模型列表缓存 LRU 容量上限（保留最近访问的 200 个会话作用域）。 */
export const MAX_AGENT_MODELS_CACHE_ENTRIES = 200;

export interface AgentModelsCacheScope {
  projectId: number;
  sessionId: number;
}

export interface FetchAgentModelsOptions {
  /** 为 true 时跳过缓存读取与已有在途复用，强制重发并在未过期 epoch 下覆写缓存。 */
  forceRefresh?: boolean;
}

interface CachedModelsEntry {
  value: ListAgentModelsResult;
  cachedAt: number;
}

interface InFlightModelsEntry {
  promise: Promise<ListAgentModelsResult>;
}

const modelsCache = new Map<string, CachedModelsEntry>();
const inFlightModels = new Map<string, InFlightModelsEntry>();
/** 按作用域记录最新有效 epoch/version；清理时删除键、重发或 prime 时递增，拦截陈旧回写。 */
const latestVersionByKey = new Map<string, number>();
let nextRequestVersion = 0;

function scopeKeyOf(scope: AgentModelsCacheScope): string {
  return `${scope.projectId}:${scope.sessionId}`;
}

function writeModelsCacheEntry(
  key: string,
  value: ListAgentModelsResult,
): void {
  touchLruEntry(modelsCache, key, { value, cachedAt: Date.now() });
  evictLruEntries(
    modelsCache,
    MAX_AGENT_MODELS_CACHE_ENTRIES,
    () => false,
    (evictedKey) => {
      latestVersionByKey.delete(evictedKey);
    },
  );
}

function clearByPredicate(matchesKey: (key: string) => boolean): void {
  for (const key of [...modelsCache.keys()]) {
    if (matchesKey(key)) {
      modelsCache.delete(key);
    }
  }
  for (const key of [...inFlightModels.keys()]) {
    if (matchesKey(key)) {
      inFlightModels.delete(key);
    }
  }
  for (const key of [...latestVersionByKey.keys()]) {
    if (matchesKey(key)) {
      latestVersionByKey.delete(key);
    }
  }
}

/**
 * 读取指定会话作用域的模型列表与 UI 能力：命中新鲜缓存或复用同作用域在途请求。
 */
export function fetchAgentModelsCached(
  scope: AgentModelsCacheScope,
  options?: FetchAgentModelsOptions,
): Promise<ListAgentModelsResult> {
  const key = scopeKeyOf(scope);
  const forceRefresh = options?.forceRefresh === true;

  if (!forceRefresh) {
    const cached = modelsCache.get(key);
    if (cached) {
      if (Date.now() - cached.cachedAt < AGENT_MODELS_CACHE_TTL_MS) {
        touchLruEntry(modelsCache, key, cached);
        return Promise.resolve(cached.value);
      }
      modelsCache.delete(key);
    }

    const existing = inFlightModels.get(key);
    if (existing) {
      return existing.promise;
    }
  }

  const version = ++nextRequestVersion;
  latestVersionByKey.set(key, version);

  const entry = {} as InFlightModelsEntry;
  entry.promise = listAgentModels({
    projectId: scope.projectId,
    sessionId: scope.sessionId,
  })
    .then((response) => {
      if (latestVersionByKey.get(key) === version) {
        writeModelsCacheEntry(key, response);
      }
      return response;
    })
    .finally(() => {
      if (inFlightModels.get(key) === entry) {
        inFlightModels.delete(key);
      }
      if (latestVersionByKey.get(key) === version && !modelsCache.has(key)) {
        latestVersionByKey.delete(key);
      }
    });

  inFlightModels.set(key, entry);
  return entry.promise;
}

/**
 * 将 `listAgentProfileModels` 刷新得到的结果同步写入指定会话缓存并刷新 TTL。
 */
export function primeAgentModelsCache(
  scope: AgentModelsCacheScope,
  response: ListAgentModelsResult,
): void {
  const key = scopeKeyOf(scope);
  latestVersionByKey.set(key, ++nextRequestVersion);
  writeModelsCacheEntry(key, response);
}

/** 清理指定项目的模型缓存与在途记录，递增 epoch 拦截陈旧回写。 */
export function clearAgentModelsCacheForProject(projectId: number): void {
  const prefix = `${projectId}:`;
  clearByPredicate((key) => key.startsWith(prefix));
}

/** 清理指定会话的模型缓存与在途记录，递增 epoch 拦截陈旧回写。 */
export function clearAgentModelsCacheForSession(sessionId: number): void {
  const expectedSession = String(sessionId);
  clearByPredicate((key) => key.split(":", 2)[1] === expectedSession);
}

/** 清空全部模型缓存与在途记录；仅供测试隔离使用。 */
export function clearAgentModelsCacheForTest(): void {
  modelsCache.clear();
  inFlightModels.clear();
  latestVersionByKey.clear();
}

/** 返回版本跟踪表当前条目数；仅供测试核对清理行为。 */
export function getAgentModelsVersionEntryCountForTest(): number {
  return latestVersionByKey.size;
}
