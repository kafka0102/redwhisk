// 行内代码里的工作区文件路径存在性探测。
//
// 检查走只读批量 command `stat_project_worktree_files`：同一 `(projectId, sessionId)`
// 在同一渲染微任务内合批、去重，并按 `MAX_BATCH_STAT_PATHS` 分片、`MAX_BATCH_STAT_CONCURRENCY`
// 限并发探测。结果按 `projectId:sessionId:path` 做模块级 LRU 缓存；单路径不存在返回
// `exists: false` 并缓存，工作区级 `Err` 不写入错误缓存以便后续重试。

import { useCallback, useEffect, useState } from "react";

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import { statProjectWorktreeFiles } from "../../../shared/workspace/workspace-commands";
import type { SessionFileLinks } from "./session-file-links";

/** 文件存在性缓存 LRU 容量上限（保留最近访问的 2000 条探测结果）。 */
export const MAX_FILE_EXISTENCE_CACHE_ENTRIES = 2000;
/** 单次批量 `stat_project_worktree_files` 请求最多携带的路径数。 */
export const MAX_BATCH_STAT_PATHS = 100;
/** 模块级批量 `stat_project_worktree_files` 并发请求上限。 */
export const MAX_BATCH_STAT_CONCURRENCY = 2;

interface QueuedPathEntry {
  promise: Promise<void>;
  resolve: () => void;
}

interface PendingScopeBatch {
  projectId: number;
  sessionId: number;
  items: Map<string, QueuedPathEntry>;
}

/** 缓存 key → 是否存在。 */
const fileExistenceCache = new Map<string, boolean>();
/** 在途探测：同一 key 只发一次请求，流式重渲染不重复发起。 */
const inFlightProbes = new Map<string, Promise<void>>();
/** 待合批队列：key 为 `${projectId}:${sessionId}`。 */
const pendingScopeBatches = new Map<string, PendingScopeBatch>();
/** 全局批量请求并发控制。 */
const pendingBatchTasks: Array<() => void> = [];
let activeBatchRequests = 0;
let batchSlotEpoch = 0;
/** 清理代际：防止清理前发出的在途探测结束后把旧值回写到缓存。 */
let fileExistenceEpoch = 0;

function scopeKeyOf(projectId: number, sessionId: number): string {
  return `${projectId}:${sessionId}`;
}

function cacheKey(
  projectId: number,
  sessionId: number,
  filePath: string,
): string {
  return `${projectId}:${sessionId}:${filePath}`;
}

function readFileExistenceCache(key: string): boolean | undefined {
  const value = fileExistenceCache.get(key);
  if (value !== undefined) {
    touchLruEntry(fileExistenceCache, key, value);
  }
  return value;
}

function writeFileExistenceCache(key: string, exists: boolean): void {
  touchLruEntry(fileExistenceCache, key, exists);
  evictLruEntries(
    fileExistenceCache,
    MAX_FILE_EXISTENCE_CACHE_ENTRIES,
    () => false,
  );
}

function resolveBatchEntries(entries: Iterable<QueuedPathEntry>): void {
  for (const entry of entries) {
    entry.resolve();
  }
}

function clearMapsByPredicate(matchesKey: (key: string) => boolean): void {
  for (const key of [...fileExistenceCache.keys()]) {
    if (matchesKey(key)) {
      fileExistenceCache.delete(key);
    }
  }
  for (const key of [...inFlightProbes.keys()]) {
    if (matchesKey(key)) {
      inFlightProbes.delete(key);
    }
  }
  for (const [scopeKey, batch] of [...pendingScopeBatches.entries()]) {
    if (matchesKey(scopeKey)) {
      pendingScopeBatches.delete(scopeKey);
      resolveBatchEntries(batch.items.values());
    }
  }
  fileExistenceEpoch += 1;
}

/** 清理指定项目的文件存在性缓存、挂起合批队列与在途探测；递增 epoch 防止旧探测回写。 */
export function clearWorkspaceFileExistenceCacheForProject(
  projectId: number,
): void {
  const prefix = `${projectId}:`;
  clearMapsByPredicate((key) => key.startsWith(prefix));
}

/** 清理指定会话的文件存在性缓存、挂起合批队列与在途探测；递增 epoch 防止旧探测回写。 */
export function clearWorkspaceFileExistenceCacheForSession(
  sessionId: number,
): void {
  const expectedSession = String(sessionId);
  clearMapsByPredicate((key) => key.split(":", 2)[1] === expectedSession);
}

/** 清理模块级缓存、合批队列与并发槽位；仅供测试使用。 */
export function clearWorkspaceFileExistenceCacheForTest(): void {
  fileExistenceCache.clear();
  inFlightProbes.clear();
  for (const batch of pendingScopeBatches.values()) {
    resolveBatchEntries(batch.items.values());
  }
  pendingScopeBatches.clear();
  pendingBatchTasks.length = 0;
  activeBatchRequests = 0;
  batchSlotEpoch += 1;
  fileExistenceEpoch += 1;
}

function pumpBatchQueue(): void {
  while (activeBatchRequests < MAX_BATCH_STAT_CONCURRENCY) {
    const next = pendingBatchTasks.shift();
    if (!next) {
      return;
    }
    next();
  }
}

function runWithBatchConcurrency(task: () => Promise<void>): void {
  const execute = () => {
    const slotEpoch = batchSlotEpoch;
    activeBatchRequests += 1;
    void task().finally(() => {
      if (slotEpoch === batchSlotEpoch) {
        activeBatchRequests -= 1;
        pumpBatchQueue();
      }
    });
  };
  if (activeBatchRequests < MAX_BATCH_STAT_CONCURRENCY) {
    execute();
  } else {
    pendingBatchTasks.push(execute);
  }
}

function dispatchBatchChunk(
  projectId: number,
  sessionId: number,
  chunk: Array<[string, QueuedPathEntry]>,
  probeEpoch: number,
): void {
  runWithBatchConcurrency(() => {
    if (fileExistenceEpoch !== probeEpoch) {
      for (const [filePath, entry] of chunk) {
        const key = cacheKey(projectId, sessionId, filePath);
        if (inFlightProbes.get(key) === entry.promise) {
          inFlightProbes.delete(key);
        }
        entry.resolve();
      }
      return Promise.resolve();
    }

    const filePaths = chunk.map(([filePath]) => filePath);
    return statProjectWorktreeFiles({ projectId, sessionId, filePaths })
      .then((response) => {
        if (fileExistenceEpoch === probeEpoch) {
          for (const item of response.entries) {
            writeFileExistenceCache(
              cacheKey(projectId, sessionId, item.filePath),
              item.exists,
            );
          }
        }
      })
      .catch(() => {
        // 工作区级错误不写入错误缓存，以便后续挂载或刷新时重试。
      })
      .finally(() => {
        for (const [filePath, entry] of chunk) {
          const key = cacheKey(projectId, sessionId, filePath);
          if (inFlightProbes.get(key) === entry.promise) {
            inFlightProbes.delete(key);
          }
          entry.resolve();
        }
      });
  });
}

function flushScopeBatch(scopeKey: string, batch: PendingScopeBatch): void {
  if (pendingScopeBatches.get(scopeKey) !== batch) {
    return;
  }
  pendingScopeBatches.delete(scopeKey);
  const entries = Array.from(batch.items.entries());
  const probeEpoch = fileExistenceEpoch;

  for (const [filePath, entry] of entries) {
    inFlightProbes.set(
      cacheKey(batch.projectId, batch.sessionId, filePath),
      entry.promise,
    );
  }

  for (let start = 0; start < entries.length; start += MAX_BATCH_STAT_PATHS) {
    dispatchBatchChunk(
      batch.projectId,
      batch.sessionId,
      entries.slice(start, start + MAX_BATCH_STAT_PATHS),
      probeEpoch,
    );
  }
}

function enqueueFileExistenceProbes(
  projectId: number,
  sessionId: number,
  unknownPaths: readonly string[],
): Promise<void[]> {
  const scopeKey = scopeKeyOf(projectId, sessionId);
  const waitPromises: Array<Promise<void>> = [];
  let batch = pendingScopeBatches.get(scopeKey);

  for (const filePath of unknownPaths) {
    const key = cacheKey(projectId, sessionId, filePath);
    const inFlight = inFlightProbes.get(key);
    if (inFlight !== undefined) {
      waitPromises.push(inFlight);
      continue;
    }

    if (!batch) {
      const createdBatch: PendingScopeBatch = {
        projectId,
        sessionId,
        items: new Map<string, QueuedPathEntry>(),
      };
      pendingScopeBatches.set(scopeKey, createdBatch);
      batch = createdBatch;
      queueMicrotask(() => {
        flushScopeBatch(scopeKey, createdBatch);
      });
    }

    const existing = batch.items.get(filePath);
    if (existing !== undefined) {
      waitPromises.push(existing.promise);
      continue;
    }

    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
      resolve = res;
    });
    batch.items.set(filePath, { promise, resolve });
    waitPromises.push(promise);
  }

  return Promise.all(waitPromises);
}

/** 收集候选路径里当前已确认存在的部分；只读模块级缓存并刷新命中项 LRU 顺序。 */
function collectExistingPaths(
  projectId: number,
  sessionId: number,
  candidatePaths: readonly string[],
): Set<string> {
  const existing = new Set<string>();
  for (const filePath of candidatePaths) {
    if (readFileExistenceCache(cacheKey(projectId, sessionId, filePath))) {
      existing.add(filePath);
    }
  }
  return existing;
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  if (left.size !== right.size) {
    return false;
  }
  for (const value of left) {
    if (!right.has(value)) {
      return false;
    }
  }
  return true;
}

/**
 * 批量探测候选路径的存在性，返回「该工作区相对路径是否存在」的判定函数。
 *
 * `sessionFileLinks` 缺失（Issue 时间轴、TUI 归档回看）时不发任何请求，判定恒为 false。
 * 流式输出可传入 `debounceMs > 0` 延迟未命中缓存的探测，避免半成品路径频发 IPC。
 */
export function useWorkspaceFileExistence(
  sessionFileLinks: SessionFileLinks | undefined,
  candidatePaths: readonly string[],
  debounceMs = 0,
): (relativePath: string) => boolean {
  const projectId = sessionFileLinks?.projectId;
  const sessionId = sessionFileLinks?.sessionId;
  const [existingPaths, setExistingPaths] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  useEffect(() => {
    if (projectId === undefined || sessionId === undefined) {
      return;
    }
    // 已缓存过的路径（前一条消息探测过）直接同步进状态，不再发请求。
    const cachedExisting = collectExistingPaths(
      projectId,
      sessionId,
      candidatePaths,
    );
    const updateExistingPaths = (next: Set<string>) => {
      setExistingPaths((previous) =>
        setsEqual(previous, next) ? previous : next,
      );
    };
    updateExistingPaths(cachedExisting);

    const unknownPaths = candidatePaths.filter(
      (filePath) =>
        !fileExistenceCache.has(cacheKey(projectId, sessionId, filePath)),
    );
    if (unknownPaths.length === 0) {
      return;
    }

    let isCancelled = false;
    const runProbes = () => {
      void enqueueFileExistenceProbes(projectId, sessionId, unknownPaths).then(
        () => {
          if (!isCancelled) {
            updateExistingPaths(
              collectExistingPaths(projectId, sessionId, candidatePaths),
            );
          }
        },
      );
    };

    if (debounceMs > 0) {
      const timerId = setTimeout(runProbes, debounceMs);
      return () => {
        isCancelled = true;
        clearTimeout(timerId);
      };
    }

    runProbes();
    return () => {
      isCancelled = true;
    };
  }, [candidatePaths, debounceMs, projectId, sessionId]);

  return useCallback(
    (relativePath: string) => existingPaths.has(relativePath),
    [existingPaths],
  );
}
