// 按 `sessionId` 缓存会话技能交付回执（短 TTL + LRU + in-flight 去重 + epoch 防陈旧回写）。
//
// 技能交付回执在会话启动时一次性落库；缓存 60 秒可消除切卡与抽屉重开时的重复 IPC。
// 条目可附带可选 `projectId` 供项目清理时精准清除（即使尚未建立 workspace 缓存）。

import {
  listSessionSkillReceipts,
  type SessionSkillReceiptsResponse,
} from "../../../shared/agent-skills/managed-skill-commands";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

/** 技能回执缓存 TTL（60 秒）。 */
export const SESSION_SKILL_RECEIPTS_CACHE_TTL_MS = 60_000;
/** 技能回执缓存 LRU 容量上限（保留最近访问的 200 个会话）。 */
export const MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES = 200;

export interface FetchSessionSkillReceiptsOptions {
  projectId?: number | null;
}

interface CachedReceiptsEntry {
  value: SessionSkillReceiptsResponse;
  cachedAt: number;
  projectId: number | null;
}

interface InFlightReceiptsEntry {
  promise: Promise<SessionSkillReceiptsResponse>;
  projectId: number | null;
}

const receiptsCache = new Map<string, CachedReceiptsEntry>();
const inFlightReceipts = new Map<string, InFlightReceiptsEntry>();
/** 按 `sessionId` 记录最新请求代际；清理或 LRU 淘汰时移除，拦截陈旧回写。 */
const latestVersionByKey = new Map<string, number>();
let nextRequestVersion = 0;

function writeReceiptsCacheEntry(
  key: string,
  value: SessionSkillReceiptsResponse,
  projectId: number | null,
): void {
  touchLruEntry(receiptsCache, key, { value, cachedAt: Date.now(), projectId });
  evictLruEntries(
    receiptsCache,
    MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES,
    () => false,
    (evictedKey) => {
      latestVersionByKey.delete(evictedKey);
    },
  );
}

/**
 * 读取指定会话的技能交付回执：命中新鲜 TTL 缓存或复用同 `sessionId` 的在途请求。
 */
export function fetchSessionSkillReceiptsCached(
  sessionId: number,
  options?: FetchSessionSkillReceiptsOptions,
): Promise<SessionSkillReceiptsResponse> {
  const key = String(sessionId);
  const projectId = options?.projectId ?? null;

  const cached = receiptsCache.get(key);
  if (cached) {
    if (Date.now() - cached.cachedAt < SESSION_SKILL_RECEIPTS_CACHE_TTL_MS) {
      if (cached.projectId == null) {
        cached.projectId = projectId;
      }
      touchLruEntry(receiptsCache, key, cached);
      return Promise.resolve(cached.value);
    }
    receiptsCache.delete(key);
  }

  const existing = inFlightReceipts.get(key);
  if (existing) {
    if (existing.projectId == null) {
      existing.projectId = projectId;
    }
    return existing.promise;
  }

  const version = ++nextRequestVersion;
  latestVersionByKey.set(key, version);

  const entry = { projectId } as InFlightReceiptsEntry;
  entry.promise = listSessionSkillReceipts({ sessionId })
    .then((response) => {
      if (latestVersionByKey.get(key) === version) {
        writeReceiptsCacheEntry(key, response, entry.projectId);
      }
      return response;
    })
    .finally(() => {
      if (inFlightReceipts.get(key) === entry) {
        inFlightReceipts.delete(key);
      }
      if (latestVersionByKey.get(key) === version && !receiptsCache.has(key)) {
        latestVersionByKey.delete(key);
      }
    });

  inFlightReceipts.set(key, entry);
  return entry.promise;
}

/** 清理指定会话的技能回执缓存与在途记录，并拦截清理前请求的陈旧回写。 */
export function clearSessionSkillReceiptsCacheForSession(
  sessionId: number,
): void {
  const key = String(sessionId);
  receiptsCache.delete(key);
  inFlightReceipts.delete(key);
  latestVersionByKey.delete(key);
}

/** 清理已关联到指定 `projectId` 的全部技能回执缓存与在途记录。 */
export function clearSessionSkillReceiptsCacheForProject(
  projectId: number,
): void {
  const keysToClear = new Set<string>();
  for (const [key, entry] of receiptsCache.entries()) {
    if (entry.projectId === projectId) {
      keysToClear.add(key);
    }
  }
  for (const [key, entry] of inFlightReceipts.entries()) {
    if (entry.projectId === projectId) {
      keysToClear.add(key);
    }
  }
  for (const key of keysToClear) {
    receiptsCache.delete(key);
    inFlightReceipts.delete(key);
    latestVersionByKey.delete(key);
  }
}

/** 清空全部技能回执缓存与在途记录；仅供测试隔离使用。 */
export function clearSessionSkillReceiptsCacheForTest(): void {
  receiptsCache.clear();
  inFlightReceipts.clear();
  latestVersionByKey.clear();
}

/** 返回版本跟踪表当前条目数；仅供测试核对清理行为。 */
export function getSessionSkillReceiptsVersionEntryCountForTest(): number {
  return latestVersionByKey.size;
}
