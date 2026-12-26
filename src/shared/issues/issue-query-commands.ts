// 单条 Issue 只读查询与短 TTL 缓存（LRU + in-flight 去重 + epoch 防陈旧回写）。
//
// 供侧栏 `SessionIssuePanel` / `SessionIssueDrawer` 消费，避免跨 feature 引用
// `features/issues/issue-commands.ts` 或全量拉取 `list_issues`。

import { invokeCommand } from "../commands/command-client";
import { evictLruEntries, touchLruEntry } from "../workspace/lru-map";
import type { IssueRecord } from "./issue-record-types";

export const ISSUE_SYNC_CHANGED_EVENT = "issue-sync-changed";
export const ISSUE_DETAIL_CHANGED_EVENT = "issue-detail-changed";

/** 单条 Issue 查询缓存 TTL（30 秒）。 */
export const ISSUE_QUERY_CACHE_TTL_MS = 30_000;
/** 单条 Issue 查询缓存 LRU 容量上限（保留最近访问的 200 条）。 */
export const MAX_ISSUE_QUERY_CACHE_ENTRIES = 200;

export interface GetIssueInput {
  projectId: number;
  issueId: number;
}

interface CachedIssueEntry {
  value: IssueRecord;
  cachedAt: number;
}

interface InFlightIssueEntry {
  promise: Promise<IssueRecord>;
}

const issueCache = new Map<string, CachedIssueEntry>();
const inFlightIssues = new Map<string, InFlightIssueEntry>();
/** 按 `(projectId, issueId)` 记录最新请求代际；失效或 LRU 淘汰时移除，拦截陈旧回写。 */
const latestVersionByKey = new Map<string, number>();
let nextRequestVersion = 0;

function cacheKeyOf(input: GetIssueInput): string {
  return `${input.projectId}:${input.issueId}`;
}

function writeIssueCacheEntry(key: string, value: IssueRecord): void {
  touchLruEntry(issueCache, key, { value, cachedAt: Date.now() });
  evictLruEntries(
    issueCache,
    MAX_ISSUE_QUERY_CACHE_ENTRIES,
    () => false,
    (evictedKey) => {
      latestVersionByKey.delete(evictedKey);
    },
  );
}

function clearByPredicate(matchesKey: (key: string) => boolean): void {
  for (const key of [...issueCache.keys()]) {
    if (matchesKey(key)) {
      issueCache.delete(key);
    }
  }
  for (const key of [...inFlightIssues.keys()]) {
    if (matchesKey(key)) {
      inFlightIssues.delete(key);
    }
  }
  for (const key of [...latestVersionByKey.keys()]) {
    if (matchesKey(key)) {
      latestVersionByKey.delete(key);
    }
  }
}

/** 直接调用 Rust `get_issue` 命令读取单条未删除 Issue（含 labels 与 attachments）。 */
export function getIssue(input: GetIssueInput): Promise<IssueRecord> {
  return invokeCommand<IssueRecord>("get_issue", { input });
}

/** 读取单条 Issue：命中新鲜 TTL 缓存或复用同 `(projectId, issueId)` 的在途请求。 */
export function fetchIssueByIdCached(
  input: GetIssueInput,
): Promise<IssueRecord> {
  const key = cacheKeyOf(input);
  const cached = issueCache.get(key);
  if (cached) {
    if (Date.now() - cached.cachedAt < ISSUE_QUERY_CACHE_TTL_MS) {
      touchLruEntry(issueCache, key, cached);
      return Promise.resolve(cached.value);
    }
    issueCache.delete(key);
  }

  const existing = inFlightIssues.get(key);
  if (existing) {
    return existing.promise;
  }

  const version = ++nextRequestVersion;
  latestVersionByKey.set(key, version);

  const entry = {} as InFlightIssueEntry;
  entry.promise = getIssue(input)
    .then((record) => {
      if (latestVersionByKey.get(key) === version) {
        writeIssueCacheEntry(key, record);
      }
      return record;
    })
    .finally(() => {
      if (inFlightIssues.get(key) === entry) {
        inFlightIssues.delete(key);
      }
      if (latestVersionByKey.get(key) === version && !issueCache.has(key)) {
        latestVersionByKey.delete(key);
      }
    });

  inFlightIssues.set(key, entry);
  return entry.promise;
}

/** 失效指定项目的全部单条 Issue 缓存与在途记录，并拦截失效前请求的陈旧回写。 */
export function invalidateIssueQueryCacheForProject(projectId: number): void {
  const prefix = `${projectId}:`;
  clearByPredicate((key) => key.startsWith(prefix));
}

/** 失效指定 `(projectId, issueId)` 的缓存与在途记录，并拦截失效前请求的陈旧回写。 */
export function invalidateIssueQueryCacheEntry(input: GetIssueInput): void {
  const targetKey = cacheKeyOf(input);
  clearByPredicate((key) => key === targetKey);
}

/** 清空全部单条 Issue 缓存与在途记录；仅供测试隔离使用。 */
export function clearIssueQueryCacheForTest(): void {
  issueCache.clear();
  inFlightIssues.clear();
  latestVersionByKey.clear();
}

/** 返回版本跟踪表当前条目数；仅供测试核对清理行为。 */
export function getIssueQueryVersionEntryCountForTest(): number {
  return latestVersionByKey.size;
}
