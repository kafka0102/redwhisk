// 行内代码里的工作区文件路径存在性探测。
//
// 检查走现有只读 command `stat_project_worktree_file`：成功 = 存在，失败 = 不存在。
// 结果按 `projectId:sessionId:path` 做模块级缓存（同一路径只探测一次，流式重渲染不
// 重复 IPC）；探测在 effect 里批量发起，渲染期只读已有的探测结果，不发请求、不写 ref。

import { useCallback, useEffect, useState } from "react";

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import { statProjectWorktreeFile } from "../../../shared/workspace/workspace-commands";
import type { SessionFileLinks } from "./session-file-links";

/** 文件存在性缓存 LRU 容量上限（保留最近访问的 2000 条探测结果）。 */
export const MAX_FILE_EXISTENCE_CACHE_ENTRIES = 2000;

/** 缓存 key → 是否存在。 */
const fileExistenceCache = new Map<string, boolean>();
/** 在途探测：同一 key 只发一次请求，流式重渲染不重复发起。 */
const inFlightProbes = new Map<string, Promise<void>>();
/** 清理代际：防止清理前发出的在途探测结束后把旧值回写到缓存。 */
let fileExistenceEpoch = 0;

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

/** 清理指定项目的文件存在性缓存与在途探测；递增 epoch 防止旧探测回写。 */
export function clearWorkspaceFileExistenceCacheForProject(
  projectId: number,
): void {
  const prefix = `${projectId}:`;
  for (const key of [...fileExistenceCache.keys()]) {
    if (key.startsWith(prefix)) {
      fileExistenceCache.delete(key);
    }
  }
  for (const key of [...inFlightProbes.keys()]) {
    if (key.startsWith(prefix)) {
      inFlightProbes.delete(key);
    }
  }
  fileExistenceEpoch += 1;
}

/** 清理指定会话的文件存在性缓存与在途探测；递增 epoch 防止旧探测回写。 */
export function clearWorkspaceFileExistenceCacheForSession(
  sessionId: number,
): void {
  const expectedSession = String(sessionId);
  for (const key of [...fileExistenceCache.keys()]) {
    if (key.split(":", 2)[1] === expectedSession) {
      fileExistenceCache.delete(key);
    }
  }
  for (const key of [...inFlightProbes.keys()]) {
    if (key.split(":", 2)[1] === expectedSession) {
      inFlightProbes.delete(key);
    }
  }
  fileExistenceEpoch += 1;
}

/** 清理模块级缓存；仅供测试使用。 */
export function clearWorkspaceFileExistenceCacheForTest(): void {
  fileExistenceCache.clear();
  inFlightProbes.clear();
  fileExistenceEpoch += 1;
}

function probeFileExistence(
  projectId: number,
  sessionId: number,
  filePath: string,
): Promise<void> {
  const key = cacheKey(projectId, sessionId, filePath);
  const inFlight = inFlightProbes.get(key);
  if (inFlight !== undefined) {
    return inFlight;
  }

  const probeEpoch = fileExistenceEpoch;
  const request = statProjectWorktreeFile({ projectId, sessionId, filePath })
    .then(() => {
      if (fileExistenceEpoch === probeEpoch) {
        writeFileExistenceCache(key, true);
      }
    })
    .catch(() => {
      if (fileExistenceEpoch === probeEpoch) {
        writeFileExistenceCache(key, false);
      }
    })
    .finally(() => {
      if (inFlightProbes.get(key) === request) {
        inFlightProbes.delete(key);
      }
    });
  inFlightProbes.set(key, request);
  return request;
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
      void Promise.all(
        unknownPaths.map((filePath) =>
          probeFileExistence(projectId, sessionId, filePath),
        ),
      ).then(() => {
        if (!isCancelled) {
          updateExistingPaths(
            collectExistingPaths(projectId, sessionId, candidatePaths),
          );
        }
      });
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
