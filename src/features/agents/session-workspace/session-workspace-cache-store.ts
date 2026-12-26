import { useEffect } from "react";

import type { CommandError } from "../../../shared/commands/command-error";
import {
  createInFlightRequests,
  type InFlightRequests,
  workspaceRequestKey,
} from "../../../shared/workspace/in-flight-requests";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import { registerWorkspaceCacheCleaner } from "../../../shared/workspace/workspace-cache-invalidation";
import { clearAgentModelsCacheForSession } from "../composer/agent-models-cache";
import { clearAgentSlashCommandsCacheForSession } from "../composer/agent-slash-commands-cache";
import { syncProtectedMessageStreamSessionIds } from "../message-stream/message-stream-cache";
import { clearWorkspaceFileExistenceCacheForSession } from "../message-stream/use-workspace-file-existence";
import { clearSessionSkillReceiptsCacheForSession } from "../session-side-panel/session-skill-receipts-cache";
import { clearSessionFileReadingPositions } from "./session-file-reading-position";
import type { SessionWorkspaceCache } from "./session-workspace-cache-types";
import {
  clearSessionChangeRefreshStateForSession,
  resetSessionChangeRefreshStateForTests,
} from "./session-workspace-change-tab";
import { trimHeavySessionWorkspacePayloads } from "./session-workspace-payload-trim";

/** 模块级 Session 工作区缓存容量上限（保留最近访问的 20 条）。 */
export const MAX_SESSION_WORKSPACE_CACHE_ENTRIES = 20;

interface TrackedInFlightRequests extends InFlightRequests {
  hasAny: () => boolean;
}

const sessionWorkspaceCacheBySessionId = new Map<
  number,
  SessionWorkspaceCache
>();
const inFlightRequestsBySessionId = new Map<number, TrackedInFlightRequests>();
const fileTreeListingSequenceByKey = new Map<string, number>();
const changesRequestSequenceBySessionId = new Map<number, number>();
const commitHistoryRequestSequenceBySessionId = new Map<number, number>();
const sessionGenerationById = new Map<number, number>();
const multiDiffGenerationBySessionId = new Map<number, number>();

let activeProtectedSessionId: number | null = null;
let keptAliveSessionIds: ReadonlySet<number> = new Set();

function createTrackedInFlightRequests(): TrackedInFlightRequests {
  const inner = createInFlightRequests();
  const activeKeys = new Set<string>();
  return {
    tryBegin(key: string) {
      if (!inner.tryBegin(key)) {
        return false;
      }
      activeKeys.add(key);
      return true;
    },
    settle(key: string) {
      activeKeys.delete(key);
      inner.settle(key);
    },
    isInFlight(key: string) {
      return inner.isInFlight(key);
    },
    waitForIdle(key: string) {
      return inner.waitForIdle(key);
    },
    hasAny() {
      return activeKeys.size > 0;
    },
  };
}

function hasInFlightSessionRequests(sessionId: number): boolean {
  const tracked = inFlightRequestsBySessionId.get(sessionId);
  return tracked != null && tracked.hasAny();
}

function isProtectedSessionId(
  sessionId: number,
  transientProtectedSessionId: number | null,
): boolean {
  return (
    sessionId === transientProtectedSessionId ||
    sessionId === activeProtectedSessionId ||
    keptAliveSessionIds.has(sessionId) ||
    hasInFlightSessionRequests(sessionId)
  );
}

function bumpSessionGeneration(sessionId: number): number {
  const next = (sessionGenerationById.get(sessionId) ?? 0) + 1;
  sessionGenerationById.set(sessionId, next);
  return next;
}

function purgeSessionAuxiliaryState(sessionId: number): void {
  inFlightRequestsBySessionId.delete(sessionId);
  changesRequestSequenceBySessionId.delete(sessionId);
  commitHistoryRequestSequenceBySessionId.delete(sessionId);
  const listingPrefix = `${sessionId}::`;
  for (const key of [...fileTreeListingSequenceByKey.keys()]) {
    if (key.startsWith(listingPrefix)) {
      fileTreeListingSequenceByKey.delete(key);
    }
  }
  bumpSessionGeneration(sessionId);
  bumpMultiDiffGeneration(sessionId);
  clearSessionFileReadingPositions(sessionId);
  clearSessionChangeRefreshStateForSession(sessionId);
  clearWorkspaceFileExistenceCacheForSession(sessionId);
  clearAgentModelsCacheForSession(sessionId);
  clearAgentSlashCommandsCacheForSession(sessionId);
  clearSessionSkillReceiptsCacheForSession(sessionId);
}

function evictOverflowSessionWorkspaceCaches(
  transientProtectedSessionId: number | null,
): void {
  evictLruEntries(
    sessionWorkspaceCacheBySessionId,
    MAX_SESSION_WORKSPACE_CACHE_ENTRIES,
    (sessionId) => isProtectedSessionId(sessionId, transientProtectedSessionId),
    (evictedSessionId) => {
      purgeSessionAuxiliaryState(evictedSessionId);
    },
  );
}

export function defaultWorkspaceCache(
  projectId: number | null = null,
): SessionWorkspaceCache {
  return {
    projectId,
    activeWorkspaceTab: "session",
    changeTab: null,
    changes: [],
    changesErrorMessage: null,
    // Session 侧默认两个面板均展开（进程内默认值，不落盘，与 code-workspace 侧持久化于
    // codeWorkspaceStateCache 的两个默认展开值观感一致）：进入「变更」Tab 即看到提交历史，
    // 并触发已提交历史首次拉取与后续 5s 轮询；收起面板 / 切走 Tab / 关闭侧栏即停止轮询。
    committedChangesExpanded: true,
    uncommittedChangesExpanded: true,
    expandedCommitHashes: new Set(),
    fileTreeOpenFolders: {},
    commitHistory: [],
    isCommitFromWorktree: false,
    baseBranch: null,
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    commitHistoryErrorMessage: null,
    fileTab: null,
    fileTree: [],
    fileTreeListings: {},
    fileTreeErrorMessage: null,
    hasChangesDisplay: false,
    hasCommitHistoryDisplay: false,
    isChangesLoading: false,
    isChangesUnavailable: false,
    isCommitHistoryLoading: false,
    isFileTreeLoading: false,
    lastCommitHistorySignature: null,
    lastChangesSignature: null,
    lastFileTreeSignature: null,
    openSubagentIds: [],
    sidePanelTab: "changes",
  };
}

/** 释放全部非当前活跃会话的重型文件正文与 diff 载荷，保留轻量 UI 元信息。 */
export function trimInactiveSessionWorkspacePayloads(
  activeSessionId: number | null,
): number {
  let trimmedCount = 0;
  for (const [sessionId, cache] of sessionWorkspaceCacheBySessionId.entries()) {
    if (sessionId === activeSessionId) {
      continue;
    }
    const { cache: nextCache, trimmedMultiDiff } =
      trimHeavySessionWorkspacePayloads(cache);
    if (nextCache === cache) {
      continue;
    }
    sessionWorkspaceCacheBySessionId.set(sessionId, nextCache);
    if (trimmedMultiDiff) {
      bumpMultiDiffGeneration(sessionId);
    }
    trimmedCount += 1;
  }
  return trimmedCount;
}

function setProtectedSessionWorkspaceIds(
  activeSessionId: number | null,
  cachedSessionIds: readonly number[],
): void {
  activeProtectedSessionId = activeSessionId;
  keptAliveSessionIds = new Set(cachedSessionIds);
  syncProtectedMessageStreamSessionIds(activeSessionId, cachedSessionIds);
}

/** 同步当前活跃会话与保活池 ID，避免正在使用的会话被 LRU 淘汰。 */
export function syncProtectedSessionWorkspaceIds(
  activeSessionId: number | null,
  cachedSessionIds: readonly number[],
): void {
  setProtectedSessionWorkspaceIds(activeSessionId, cachedSessionIds);
  trimInactiveSessionWorkspacePayloads(activeSessionId);
}

/** 将当前活跃会话与实例池保活 ID 同步到工作区缓存保护集，卸载时自动释放。 */
export function useProtectedSessionWorkspaceIds(
  activeSessionId: number | null,
  cachedSessionIds: readonly number[],
): void {
  useEffect(() => {
    syncProtectedSessionWorkspaceIds(activeSessionId, cachedSessionIds);
    return () => setProtectedSessionWorkspaceIds(null, []);
  }, [activeSessionId, cachedSessionIds]);
}

/** 获取指定 session 的当前写回代际；清理或被 LRU 淘汰后递增。 */
export function getSessionGeneration(sessionId: number): number {
  return sessionGenerationById.get(sessionId) ?? 0;
}

/** 校验在途异步响应发起时的 session 代际是否仍有效。 */
export function isSessionGenerationCurrent(
  sessionId: number,
  expectedGeneration: number,
): boolean {
  return getSessionGeneration(sessionId) === expectedGeneration;
}

export function bumpMultiDiffGeneration(sessionId: number): number {
  const next = (multiDiffGenerationBySessionId.get(sessionId) ?? 0) + 1;
  multiDiffGenerationBySessionId.set(sessionId, next);
  return next;
}

export function isCurrentMultiDiffGeneration(
  sessionId: number,
  expectedGeneration: number,
): boolean {
  return multiDiffGenerationBySessionId.get(sessionId) === expectedGeneration;
}

export function nextChangesRequestSequence(sessionId: number): number {
  const next = (changesRequestSequenceBySessionId.get(sessionId) ?? 0) + 1;
  changesRequestSequenceBySessionId.set(sessionId, next);
  return next;
}

export function getChangesRequestSequence(sessionId: number): number {
  return changesRequestSequenceBySessionId.get(sessionId) ?? 0;
}

export function nextCommitHistoryRequestSequence(sessionId: number): number {
  const next =
    (commitHistoryRequestSequenceBySessionId.get(sessionId) ?? 0) + 1;
  commitHistoryRequestSequenceBySessionId.set(sessionId, next);
  return next;
}

export function getCommitHistoryRequestSequence(sessionId: number): number {
  return commitHistoryRequestSequenceBySessionId.get(sessionId) ?? 0;
}

export function sessionWorkspaceRequestKey(
  resource: string,
  projectId: number,
  sessionId: number,
): string {
  return workspaceRequestKey(resource, projectId, `session:${sessionId}`);
}

export function inFlightRequestsForSession(
  sessionId: number,
): InFlightRequests {
  const existing = inFlightRequestsBySessionId.get(sessionId);
  if (existing) {
    return existing;
  }
  const next = createTrackedInFlightRequests();
  inFlightRequestsBySessionId.set(sessionId, next);
  return next;
}

export type ResourceLoadingField =
  | "isChangesLoading"
  | "isCommitHistoryLoading";

export function reconcileResourceLoading(
  cache: SessionWorkspaceCache,
  loadingField: ResourceLoadingField,
  hasDisplay: boolean,
  inFlightRequests: InFlightRequests,
  requestKey: string,
): SessionWorkspaceCache {
  const isLoading = !hasDisplay && inFlightRequests.isInFlight(requestKey);
  return cache[loadingField] === isLoading
    ? cache
    : { ...cache, [loadingField]: isLoading };
}

function fileTreeListingSeqKey(
  sessionId: number,
  directoryPath: string,
): string {
  return `${sessionId}::${directoryPath}`;
}

export function bumpFileTreeListingSequence(
  sessionId: number,
  directoryPath: string,
): number {
  const key = fileTreeListingSeqKey(sessionId, directoryPath);
  const next = (fileTreeListingSequenceByKey.get(key) ?? 0) + 1;
  fileTreeListingSequenceByKey.set(key, next);
  return next;
}

export function isCurrentFileTreeListingSequence(
  sessionId: number,
  directoryPath: string,
  requestSequence: number,
): boolean {
  return (
    fileTreeListingSequenceByKey.get(
      fileTreeListingSeqKey(sessionId, directoryPath),
    ) === requestSequence
  );
}

/** 只读读取已有 session 缓存；不存在时不创建占位条目。 */
export function peekSessionWorkspaceCache(
  sessionId: number,
): SessionWorkspaceCache | undefined {
  return sessionWorkspaceCacheBySessionId.get(sessionId);
}

/** 读取或初始化 session 缓存，同时刷新 LRU 顺序并淘汰超出上限的未受保护条目。 */
export function getSessionWorkspaceCache(
  sessionId: number,
  projectId: number | null = null,
  transientProtectedSessionId: number | null = null,
): SessionWorkspaceCache {
  const existing = sessionWorkspaceCacheBySessionId.get(sessionId);
  if (existing) {
    const resolved =
      existing.projectId == null && projectId != null
        ? { ...existing, projectId }
        : existing;
    touchLruEntry(sessionWorkspaceCacheBySessionId, sessionId, resolved);
    evictOverflowSessionWorkspaceCaches(transientProtectedSessionId);
    return resolved;
  }

  const created = defaultWorkspaceCache(projectId);
  touchLruEntry(sessionWorkspaceCacheBySessionId, sessionId, created);
  evictOverflowSessionWorkspaceCaches(transientProtectedSessionId);
  return created;
}

/** 写入 session 缓存，刷新 LRU 顺序并淘汰超出上限的未受保护条目。 */
export function writeSessionWorkspaceCache(
  sessionId: number,
  cache: SessionWorkspaceCache,
  projectId: number | null = null,
  transientProtectedSessionId: number | null = null,
): void {
  const normalized =
    cache.projectId == null && projectId != null
      ? { ...cache, projectId }
      : cache;
  touchLruEntry(sessionWorkspaceCacheBySessionId, sessionId, normalized);
  evictOverflowSessionWorkspaceCaches(transientProtectedSessionId);
}

/** 清除指定 sessionId 的 workspace 缓存及全部关联状态，并递增代际拦截在途回写。 */
export function clearSessionWorkspaceCache(sessionId: number): void {
  sessionWorkspaceCacheBySessionId.delete(sessionId);
  purgeSessionAuxiliaryState(sessionId);
}

/** 按项目清理全部属于 `projectId` 的 session 工作区缓存。 */
export function clearSessionWorkspaceCachesForProject(projectId: number): void {
  for (const [sessionId, cache] of [
    ...sessionWorkspaceCacheBySessionId.entries(),
  ]) {
    if (cache.projectId === projectId) {
      clearSessionWorkspaceCache(sessionId);
    }
  }
}

/** 清空全部 session workspace cache；仅供测试隔离使用。 */
export function clearSessionWorkspaceCacheForTest(): void {
  sessionWorkspaceCacheBySessionId.clear();
  inFlightRequestsBySessionId.clear();
  changesRequestSequenceBySessionId.clear();
  commitHistoryRequestSequenceBySessionId.clear();
  fileTreeListingSequenceByKey.clear();
  sessionGenerationById.clear();
  multiDiffGenerationBySessionId.clear();
  activeProtectedSessionId = null;
  keptAliveSessionIds = new Set();
  resetSessionChangeRefreshStateForTests();
}

export function isWorkspaceRootInaccessibleError(error: CommandError): boolean {
  return (error.details ?? []).some(
    (detail) => detail["@type"] === "WorkspaceRoot",
  );
}

registerWorkspaceCacheCleaner({
  clearProject: clearSessionWorkspaceCachesForProject,
});
