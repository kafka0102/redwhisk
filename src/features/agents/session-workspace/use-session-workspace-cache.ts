import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  getCommandErrorMessage,
  toCommandError,
} from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import {
  appendUniqueCommitsByHash,
  commitHistoryRefreshLimit,
} from "../../../shared/workspace/commit-history-pagination";
import { buildFileTreeDecorations } from "../../../shared/workspace/file-tree-git-decorations";
import {
  ROOT_FILE_TREE_DIRECTORY,
  assembleFileTree,
  fileTreeDirectoryPathsToLoad,
  isFileTreeDirectoryLoaded,
  normalizeFileTreeDirectoryPath,
  upsertFileTreeListing,
} from "../../../shared/workspace/file-tree-listings";
import {
  applyMultiDiffBatch,
  createInitialMultiDiffFiles,
  loadMultiDiffPatch,
  runBatchedMultiDiffLoad,
} from "../../../shared/workspace/multi-diff-batch-loader";
import type { MultiDiffViewMode } from "../../../shared/workspace/multi-diff-types";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import {
  bumpFileTreeListingSequence,
  bumpMultiDiffGeneration,
  clearSessionWorkspaceCache as clearSessionWorkspaceCacheInStore,
  clearSessionWorkspaceCacheForTest as clearSessionWorkspaceCacheForTestInStore,
  defaultWorkspaceCache,
  getChangesRequestSequence,
  getCommitHistoryRequestSequence,
  getSessionGeneration,
  getSessionWorkspaceCache,
  inFlightRequestsForSession,
  isCurrentFileTreeListingSequence,
  isCurrentMultiDiffGeneration,
  isSessionGenerationCurrent,
  isWorkspaceRootInaccessibleError,
  nextChangesRequestSequence,
  nextCommitHistoryRequestSequence,
  peekSessionWorkspaceCache,
  reconcileResourceLoading,
  sessionWorkspaceRequestKey,
  writeSessionWorkspaceCache,
} from "./session-workspace-cache-store";
import type {
  SessionCacheUpdater,
  SessionWorkspaceCache,
} from "./session-workspace-cache-types";
import {
  openWorkspaceChangePathTab,
  useSessionActiveChangeRefresh,
  type SessionChangePresence,
} from "./session-workspace-change-tab";
import {
  COMMIT_HISTORY_PAGE_SIZE,
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  getProjectWorktreeFileTree,
  readProjectWorktreeDiff,
  type WorkspaceChangedFile,
  type WorkspaceCommitChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceFileTreeNode,
} from "./session-workspace-commands";
import {
  openWorkspaceFileTab,
  useSessionActiveFileRefresh,
} from "./session-workspace-file-tab";
import {
  formatCommitChangeTabLabel,
  getSubagentIdFromWorkspaceTab,
  isSingleFileChangeTab,
  toSubagentWorkspaceTab,
  type SessionSidePanelTab,
  type SessionWorkspaceChangeTab,
  type SessionWorkspaceFileTab,
  type SessionWorkspaceMultiDiffChangeTab,
  type SessionWorkspaceTabKind,
} from "./session-workspace-types";
import { useSessionChangesRefreshPolicy } from "./use-session-changes-refresh-policy";
import { useSessionWorkspaceChangesInvalidation } from "./use-session-workspace-changes-invalidation";
import { useSessionWorkspacePayloadRehydrate } from "./use-session-workspace-payload-rehydrate";

const COMMIT_HISTORY_POLL_INTERVAL_MS = 5_000;
const FILE_TREE_POLL_INTERVAL_MS = 5_000;
/** 提交全部更改多文件 diff 有界并发上限。 */
const MULTI_DIFF_CONCURRENCY = 5;
/** 在途登记簿的资源名（配合项目 + 会话组成 key）。 */
const CHANGES_REQUEST_RESOURCE = "session-workspace-changes";
const COMMIT_HISTORY_REQUEST_RESOURCE = "session-workspace-commit-history";

interface UseSessionWorkspaceCacheInput {
  projectId: number;
  sessionId: number | null;
  isSidePanelOpen: boolean;
  isWorkspaceVisible?: boolean;
  /** 可选：跨项目实例池下按 sessionId 解析所属 projectId；未传时回退 projectId。 */
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
}

/**
 * 单个 session 的 workspace tab 状态快照（只读）。
 *
 * 供实例池中非当前 session 的 `SessionWorkspacePane` 渲染自己冻结的 tab 选中态、
 * file / change tab 内容。
 */
export interface SessionWorkspaceTabState {
  activeWorkspaceTab: SessionWorkspaceTabKind;
  fileTab: SessionWorkspaceFileTab | null;
  changeTab: SessionWorkspaceChangeTab | null;
  openSubagentIds: string[];
}

/**
 * 清除指定 sessionId 的 workspace tab 缓存。
 *
 * 供 Session 删除流程调用：agent_sessions.id 无 AUTOINCREMENT，删除后可能被复用，
 * 不清则旧 file / change tab 会串入复用该 id 的新 Session。
 */
export function clearSessionWorkspaceCache(sessionId: number): void {
  clearSessionWorkspaceCacheInStore(sessionId);
}

/**
 * 清空全部 session workspace cache。仅供测试隔离使用：module-level 单例会跨用例残留。
 */
export function clearSessionWorkspaceCacheForTest(): void {
  clearSessionWorkspaceCacheForTestInStore();
}

export function useSessionWorkspaceCache({
  projectId,
  sessionId,
  isSidePanelOpen,
  isWorkspaceVisible = true,
  resolveProjectIdForSession,
}: UseSessionWorkspaceCacheInput) {
  const { t } = useI18n();
  const scopeContextRef = useRef({
    projectId,
    sessionId,
    resolveProjectIdForSession,
  });
  useEffect(() => {
    scopeContextRef.current = {
      projectId,
      sessionId,
      resolveProjectIdForSession,
    };
  }, [projectId, resolveProjectIdForSession, sessionId]);

  // 失焦窗口（多窗口后台窗口）不轮询侧栏数据：2s 变更 + 5s 文件树 / 提交历史会按
  // 窗口数线性叠加；重新聚焦由 useConditionalPolling 的 refreshOnActivate 补拉。
  const isWindowFocused = useWindowFocus();
  const [cacheVersion, setCacheVersion] = useState(0);

  const activeResolvedProjectId =
    sessionId == null
      ? null
      : (resolveProjectIdForSession?.(sessionId) ?? projectId);
  const nullSessionCache = useMemo(() => defaultWorkspaceCache(), []);
  const currentCache =
    sessionId == null
      ? nullSessionCache
      : getSessionWorkspaceCache(sessionId, activeResolvedProjectId, sessionId);
  const renderedCacheRef = useRef<SessionWorkspaceCache | null>(currentCache);
  useLayoutEffect(() => {
    renderedCacheRef.current = currentCache;
  }, [currentCache]);

  // 按指定 sessionId 更新其 workspace cache。
  //
  // 与 `updateCurrentCache` 的区别：它不依赖当前 `sessionId` 闭包，可被实例池中
  // 非当前 session 的 `SessionWorkspacePane` 用来操作自己的 tab 状态（切换/关闭
  // terminal、browser 等）。由于 sessionId 来自外部参数且通过 ref 读取上下文，
  // 该回调身份稳定（空依赖），不会因 currentSessionId 切换而变化。
  const updateSessionCache = useCallback(
    (
      targetSessionId: number,
      updater: (cache: SessionWorkspaceCache) => SessionWorkspaceCache,
    ) => {
      const {
        projectId: currentProjectId,
        sessionId: currentSessionId,
        resolveProjectIdForSession: resolveProjectId,
      } = scopeContextRef.current;
      const resolvedProjectId =
        resolveProjectId?.(targetSessionId) ?? currentProjectId;
      const existing = peekSessionWorkspaceCache(targetSessionId);
      const baseCache = existing ?? defaultWorkspaceCache(resolvedProjectId);
      const nextCache = updater(baseCache);
      // 引用未变时跳过写入与 setState，避免流式重渲染 / 轮询无变化时刷掉侧栏，
      // 也避免已删除或淘汰的 session 在空更新中被插回 Map。
      // 若当前 session 已被其他实例（如卸载前在途请求）写入新快照，则仅同步本地 cacheVersion。
      if (nextCache === baseCache) {
        if (
          targetSessionId === currentSessionId &&
          existing != null &&
          existing !== renderedCacheRef.current
        ) {
          setCacheVersion((currentVersion) => currentVersion + 1);
        }
        return;
      }
      writeSessionWorkspaceCache(
        targetSessionId,
        nextCache,
        resolvedProjectId,
        currentSessionId,
      );
      setCacheVersion((currentVersion) => currentVersion + 1);
    },
    [],
  );

  const updateSessionCacheIfGeneration = useCallback(
    (
      targetSessionId: number,
      expectedGeneration: number,
      updater: (cache: SessionWorkspaceCache) => SessionWorkspaceCache,
    ) => {
      if (!isSessionGenerationCurrent(targetSessionId, expectedGeneration)) {
        return;
      }
      updateSessionCache(targetSessionId, updater);
    },
    [updateSessionCache],
  );

  const createGuardedSessionUpdater = useCallback(
    (targetSessionId: number): SessionCacheUpdater => {
      const expectedGeneration = getSessionGeneration(targetSessionId);
      return (sid, updater) =>
        updateSessionCacheIfGeneration(sid, expectedGeneration, updater);
    },
    [updateSessionCacheIfGeneration],
  );

  const updateCurrentCache = useCallback(
    (updater: (cache: SessionWorkspaceCache) => SessionWorkspaceCache) => {
      if (sessionId == null) {
        return;
      }
      updateSessionCache(sessionId, updater);
    },
    [sessionId, updateSessionCache],
  );

  // 读取任意 sessionId 的 workspace tab 状态（只读快照）。
  const getWorkspaceTabState = useCallback(
    (targetSessionId: number): SessionWorkspaceTabState => {
      const cache = peekSessionWorkspaceCache(targetSessionId);
      if (!cache) {
        const fallback = defaultWorkspaceCache();
        return {
          activeWorkspaceTab: fallback.activeWorkspaceTab,
          fileTab: fallback.fileTab,
          changeTab: fallback.changeTab,
          openSubagentIds: fallback.openSubagentIds,
        };
      }
      return {
        activeWorkspaceTab: cache.activeWorkspaceTab,
        fileTab: cache.fileTab,
        changeTab: cache.changeTab,
        openSubagentIds: cache.openSubagentIds,
      };
    },
    [],
  );

  const refreshChanges = useCallback(async () => {
    if (sessionId == null) {
      return;
    }

    const requestSessionId = sessionId;
    const guardedUpdate = createGuardedSessionUpdater(requestSessionId);
    const requestKey = sessionWorkspaceRequestKey(
      CHANGES_REQUEST_RESOURCE,
      projectId,
      requestSessionId,
    );
    const inFlightRequests = inFlightRequestsForSession(requestSessionId);
    if (!inFlightRequests.tryBegin(requestKey)) {
      return;
    }

    const requestSequence = nextChangesRequestSequence(requestSessionId);
    guardedUpdate(requestSessionId, (cache) => {
      const nextCache =
        cache.changesErrorMessage === null
          ? cache
          : { ...cache, changesErrorMessage: null };
      return reconcileResourceLoading(
        nextCache,
        "isChangesLoading",
        nextCache.hasChangesDisplay,
        inFlightRequests,
        requestKey,
      );
    });

    try {
      const response = await getProjectWorktreeChanges({
        projectId,
        sessionId: requestSessionId,
      });

      guardedUpdate(requestSessionId, (cache) => {
        if (getChangesRequestSequence(requestSessionId) !== requestSequence) {
          return cache;
        }
        const isSameSignature =
          cache.lastChangesSignature === response.signature;
        if (
          isSameSignature &&
          cache.hasChangesDisplay &&
          cache.changesErrorMessage === null &&
          !cache.isChangesUnavailable
        ) {
          return cache;
        }
        return {
          ...cache,
          changes: isSameSignature ? cache.changes : response.files,
          hasChangesDisplay: true,
          isChangesLoading: false,
          changesErrorMessage: null,
          isChangesUnavailable: false,
          lastChangesSignature: response.signature,
        };
      });
    } catch (error) {
      const commandError = toCommandError(error);
      const isUnavailable = isWorkspaceRootInaccessibleError(commandError);
      const errorMessage = getCommandErrorMessage(error, t);
      guardedUpdate(requestSessionId, (cache) => {
        if (getChangesRequestSequence(requestSessionId) !== requestSequence) {
          return cache;
        }
        const nextChanges =
          isUnavailable && cache.changes.length > 0 ? [] : cache.changes;
        const nextHasChangesDisplay = isUnavailable
          ? false
          : cache.hasChangesDisplay;
        const nextLastChangesSignature = isUnavailable
          ? null
          : cache.lastChangesSignature;
        if (
          cache.changes === nextChanges &&
          cache.hasChangesDisplay === nextHasChangesDisplay &&
          cache.lastChangesSignature === nextLastChangesSignature &&
          cache.changesErrorMessage === errorMessage &&
          cache.isChangesUnavailable === isUnavailable
        ) {
          return cache;
        }
        return {
          ...cache,
          changes: nextChanges,
          hasChangesDisplay: nextHasChangesDisplay,
          lastChangesSignature: nextLastChangesSignature,
          isChangesLoading: false,
          changesErrorMessage: errorMessage,
          isChangesUnavailable: isUnavailable,
        };
      });
    } finally {
      inFlightRequests.settle(requestKey);
      guardedUpdate(requestSessionId, (cache) =>
        reconcileResourceLoading(
          cache,
          "isChangesLoading",
          cache.hasChangesDisplay,
          inFlightRequests,
          requestKey,
        ),
      );
    }
  }, [createGuardedSessionUpdater, projectId, sessionId, t]);

  const fetchFileTreeDirectory = useCallback(
    async (targetSessionId: number, directoryPath: string, force: boolean) => {
      const pathKey = normalizeFileTreeDirectoryPath(directoryPath);
      const cache = peekSessionWorkspaceCache(targetSessionId);
      if (
        !force &&
        cache != null &&
        isFileTreeDirectoryLoaded(
          cache.fileTreeListings,
          cache.fileTree,
          pathKey,
        )
      ) {
        return;
      }
      const guardedUpdate = createGuardedSessionUpdater(targetSessionId);
      const requestSequence = bumpFileTreeListingSequence(
        targetSessionId,
        pathKey,
      );
      try {
        const response = await getProjectWorktreeFileTree({
          projectId,
          sessionId: targetSessionId,
          directoryPath:
            pathKey === ROOT_FILE_TREE_DIRECTORY ? undefined : pathKey,
        });
        if (
          !isCurrentFileTreeListingSequence(
            targetSessionId,
            pathKey,
            requestSequence,
          )
        ) {
          return;
        }
        guardedUpdate(targetSessionId, (current) => {
          const listings = upsertFileTreeListing(
            current.fileTreeListings,
            pathKey,
            { nodes: response.nodes, signature: response.signature },
          );
          if (
            listings === current.fileTreeListings &&
            !current.isFileTreeLoading &&
            current.fileTreeErrorMessage == null
          ) {
            return current;
          }
          const fileTree = assembleFileTree(listings);
          const rootSignature =
            listings[ROOT_FILE_TREE_DIRECTORY]?.signature ??
            current.lastFileTreeSignature;
          return {
            ...current,
            fileTree,
            fileTreeListings: listings,
            isFileTreeLoading: false,
            fileTreeErrorMessage: null,
            lastFileTreeSignature: rootSignature,
          };
        });
      } catch (error) {
        if (
          !isCurrentFileTreeListingSequence(
            targetSessionId,
            pathKey,
            requestSequence,
          )
        ) {
          return;
        }
        if (pathKey !== ROOT_FILE_TREE_DIRECTORY) {
          return;
        }
        guardedUpdate(targetSessionId, (current) => ({
          ...current,
          isFileTreeLoading: false,
          fileTreeErrorMessage: getCommandErrorMessage(error, t),
        }));
      }
    },
    [createGuardedSessionUpdater, projectId, t],
  );

  const loadDirectory = useCallback(
    (directoryPath: string) => {
      if (sessionId == null) {
        return;
      }
      void fetchFileTreeDirectory(sessionId, directoryPath, false);
    },
    [fetchFileTreeDirectory, sessionId],
  );

  const refreshFileTree = useCallback(async () => {
    if (sessionId == null) {
      return;
    }

    const existingCache =
      peekSessionWorkspaceCache(sessionId) ?? defaultWorkspaceCache();
    const directoryPaths = fileTreeDirectoryPathsToLoad(
      existingCache.fileTreeListings,
    );

    // 仅在尚无树数据时进入 loading；后台轮询不写 cache，避免侧栏无意义重渲染。
    updateCurrentCache((cache) => {
      if (cache.fileTree.length > 0) {
        return cache;
      }
      return {
        ...cache,
        isFileTreeLoading: true,
        fileTreeErrorMessage: null,
      };
    });

    await Promise.all(
      directoryPaths.map((directoryPath) =>
        fetchFileTreeDirectory(sessionId, directoryPath, true),
      ),
    );
  }, [fetchFileTreeDirectory, sessionId, updateCurrentCache]);

  const refreshCommitHistory = useCallback(async () => {
    if (sessionId == null) {
      return;
    }

    const requestSessionId = sessionId;
    const guardedUpdate = createGuardedSessionUpdater(requestSessionId);
    const requestKey = sessionWorkspaceRequestKey(
      COMMIT_HISTORY_REQUEST_RESOURCE,
      projectId,
      requestSessionId,
    );
    const inFlightRequests = inFlightRequestsForSession(requestSessionId);
    if (!inFlightRequests.tryBegin(requestKey)) {
      return;
    }

    const requestSequence = nextCommitHistoryRequestSequence(requestSessionId);
    const loadedCount =
      peekSessionWorkspaceCache(requestSessionId)?.commitHistory.length ?? 0;
    guardedUpdate(requestSessionId, (cache) => {
      const nextCache =
        cache.commitHistoryErrorMessage === null
          ? cache
          : { ...cache, commitHistoryErrorMessage: null };
      return reconcileResourceLoading(
        nextCache,
        "isCommitHistoryLoading",
        nextCache.hasCommitHistoryDisplay,
        inFlightRequests,
        requestKey,
      );
    });

    try {
      const response = await getProjectWorktreeCommitHistory({
        projectId,
        sessionId: requestSessionId,
        limit: commitHistoryRefreshLimit(loadedCount),
        offset: 0,
      });

      guardedUpdate(requestSessionId, (cache) => {
        if (
          getCommitHistoryRequestSequence(requestSessionId) !== requestSequence
        ) {
          return cache;
        }
        const isSameSignature =
          cache.lastCommitHistorySignature === response.signature;
        const nextBaseBranch = response.baseBranch ?? null;
        if (
          isSameSignature &&
          cache.isCommitFromWorktree === response.isWorktree &&
          cache.baseBranch === nextBaseBranch &&
          cache.hasCommitHistoryDisplay &&
          cache.commitHistoryErrorMessage === null &&
          cache.loadMoreCommitHistoryErrorMessage === null
        ) {
          return cache;
        }
        return {
          ...cache,
          commitHistory: isSameSignature
            ? cache.commitHistory
            : response.commits,
          isCommitFromWorktree: response.isWorktree,
          baseBranch: nextBaseBranch,
          hasMoreCommitHistory: isSameSignature
            ? cache.hasMoreCommitHistory
            : response.hasMore,
          hasCommitHistoryDisplay: true,
          isCommitHistoryLoading: false,
          commitHistoryErrorMessage: null,
          loadMoreCommitHistoryErrorMessage: null,
          lastCommitHistorySignature: response.signature,
        };
      });
    } catch (error) {
      const errorMessage = getCommandErrorMessage(error, t);
      guardedUpdate(requestSessionId, (cache) => {
        if (
          getCommitHistoryRequestSequence(requestSessionId) !== requestSequence
        ) {
          return cache;
        }
        if (cache.commitHistoryErrorMessage === errorMessage) {
          return cache;
        }
        return {
          ...cache,
          isCommitHistoryLoading: false,
          commitHistoryErrorMessage: errorMessage,
        };
      });
    } finally {
      inFlightRequests.settle(requestKey);
      guardedUpdate(requestSessionId, (cache) =>
        reconcileResourceLoading(
          cache,
          "isCommitHistoryLoading",
          cache.hasCommitHistoryDisplay,
          inFlightRequests,
          requestKey,
        ),
      );
    }
  }, [createGuardedSessionUpdater, projectId, sessionId, t]);

  const loadMoreCommitHistory = useCallback(async () => {
    if (sessionId == null) {
      return;
    }

    const requestSessionId = sessionId;
    const guardedUpdate = createGuardedSessionUpdater(requestSessionId);
    const requestKey = sessionWorkspaceRequestKey(
      COMMIT_HISTORY_REQUEST_RESOURCE,
      projectId,
      requestSessionId,
    );
    const inFlightRequests = inFlightRequestsForSession(requestSessionId);
    if (!inFlightRequests.tryBegin(requestKey)) {
      return;
    }

    let requestSequence = 0;
    let loadedCount = 0;
    let shouldRequest = false;
    guardedUpdate(requestSessionId, (cache) => {
      if (!cache.hasMoreCommitHistory) {
        return cache;
      }
      shouldRequest = true;
      requestSequence = nextCommitHistoryRequestSequence(requestSessionId);
      loadedCount = cache.commitHistory.length;
      return {
        ...cache,
        isLoadingMoreCommitHistory: true,
        loadMoreCommitHistoryErrorMessage: null,
      };
    });
    if (!shouldRequest) {
      inFlightRequests.settle(requestKey);
      return;
    }

    try {
      const response = await getProjectWorktreeCommitHistory({
        projectId,
        sessionId: requestSessionId,
        limit: COMMIT_HISTORY_PAGE_SIZE,
        offset: loadedCount,
      });

      guardedUpdate(requestSessionId, (cache) =>
        getCommitHistoryRequestSequence(requestSessionId) === requestSequence
          ? {
              ...cache,
              commitHistory: appendUniqueCommitsByHash(
                cache.commitHistory,
                response.commits,
              ),
              isCommitFromWorktree: response.isWorktree,
              baseBranch: response.baseBranch ?? null,
              hasMoreCommitHistory: response.hasMore,
              lastCommitHistorySignature: null,
              hasCommitHistoryDisplay: true,
              isLoadingMoreCommitHistory: false,
              loadMoreCommitHistoryErrorMessage: null,
            }
          : cache,
      );
    } catch (error) {
      guardedUpdate(requestSessionId, (cache) =>
        getCommitHistoryRequestSequence(requestSessionId) === requestSequence
          ? {
              ...cache,
              isLoadingMoreCommitHistory: false,
              loadMoreCommitHistoryErrorMessage: getCommandErrorMessage(
                error,
                t,
              ),
            }
          : cache,
      );
    } finally {
      inFlightRequests.settle(requestKey);
    }
  }, [createGuardedSessionUpdater, projectId, sessionId, t]);

  const setSidePanelTab = useCallback(
    (tab: SessionSidePanelTab) => {
      updateCurrentCache((cache) => ({ ...cache, sidePanelTab: tab }));
    },
    [updateCurrentCache],
  );

  const setSidePanelTabForSession = useCallback(
    (targetSessionId: number, tab: SessionSidePanelTab) => {
      updateSessionCache(targetSessionId, (cache) => ({
        ...cache,
        sidePanelTab: tab,
      }));
    },
    [updateSessionCache],
  );

  const selectWorkspaceTabForSession = useCallback(
    (targetSessionId: number, tab: SessionWorkspaceTabKind) => {
      updateSessionCache(targetSessionId, (cache) => ({
        ...cache,
        activeWorkspaceTab: tab,
      }));
    },
    [updateSessionCache],
  );

  const selectWorkspaceTab = useCallback(
    (tab: SessionWorkspaceTabKind) => {
      if (sessionId == null) {
        return;
      }
      selectWorkspaceTabForSession(sessionId, tab);
    },
    [sessionId, selectWorkspaceTabForSession],
  );

  const openSubagentTabForSession = useCallback(
    (targetSessionId: number, subagentId: string) => {
      const trimmed = subagentId.trim();
      if (!trimmed) return;
      const nextTab = toSubagentWorkspaceTab(trimmed);
      updateSessionCache(targetSessionId, (cache) => ({
        ...cache,
        openSubagentIds: cache.openSubagentIds.includes(trimmed)
          ? cache.openSubagentIds
          : [...cache.openSubagentIds, trimmed],
        activeWorkspaceTab: nextTab,
      }));
    },
    [updateSessionCache],
  );

  const closeWorkspaceTabForSession = useCallback(
    (
      targetSessionId: number,
      tab: Exclude<SessionWorkspaceTabKind, "session">,
    ) => {
      if (tab === "changes") {
        bumpMultiDiffGeneration(targetSessionId);
      }
      updateSessionCache(targetSessionId, (cache) => {
        const subagentId = getSubagentIdFromWorkspaceTab(tab);
        const nextCache = {
          ...cache,
          changeTab: tab === "changes" ? null : cache.changeTab,
          fileTab: tab === "file" ? null : cache.fileTab,
          openSubagentIds: subagentId
            ? cache.openSubagentIds.filter((id) => id !== subagentId)
            : cache.openSubagentIds,
        };

        return {
          ...nextCache,
          activeWorkspaceTab:
            cache.activeWorkspaceTab === tab
              ? "session"
              : cache.activeWorkspaceTab,
        };
      });
    },
    [updateSessionCache],
  );

  const closeWorkspaceTab = useCallback(
    (tab: Exclude<SessionWorkspaceTabKind, "session">) => {
      if (sessionId == null) {
        return;
      }
      closeWorkspaceTabForSession(sessionId, tab);
    },
    [sessionId, closeWorkspaceTabForSession],
  );

  const openChange = useCallback(
    async (change: WorkspaceChangedFile) => {
      if (sessionId == null) {
        return;
      }

      const requestSessionId = sessionId;
      const guardedUpdate = createGuardedSessionUpdater(requestSessionId);
      bumpMultiDiffGeneration(requestSessionId);
      guardedUpdate(requestSessionId, (cache) => ({
        ...cache,
        activeWorkspaceTab: "changes",
        changeTab: {
          mode: "file",
          fileName: change.fileName,
          filePath: change.filePath,
          change,
          commitHash: null,
          diff:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash == null
              ? cache.changeTab.diff
              : null,
          errorMessage: null,
          isLoading: true,
        },
      }));

      try {
        const diff = await readProjectWorktreeDiff({
          projectId,
          sessionId: requestSessionId,
          filePath: change.filePath,
        });

        guardedUpdate(requestSessionId, (cache) => ({
          ...cache,
          changeTab:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash == null &&
            cache.changeTab.isLoading &&
            !cache.changeTab.needsRehydrate
              ? {
                  ...cache.changeTab,
                  diff,
                  errorMessage: null,
                  isLoading: false,
                }
              : cache.changeTab,
        }));
      } catch (error) {
        guardedUpdate(requestSessionId, (cache) => ({
          ...cache,
          changeTab:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash == null &&
            cache.changeTab.isLoading &&
            !cache.changeTab.needsRehydrate
              ? {
                  ...cache.changeTab,
                  errorMessage: getCommandErrorMessage(error, t),
                  isLoading: false,
                }
              : cache.changeTab,
        }));
      }
    },
    [createGuardedSessionUpdater, projectId, sessionId, t],
  );

  const openCommittedChange = useCallback(
    async (commitHash: string, change: WorkspaceCommitChangedFile) => {
      if (sessionId == null) {
        return;
      }

      const requestSessionId = sessionId;
      const guardedUpdate = createGuardedSessionUpdater(requestSessionId);
      bumpMultiDiffGeneration(requestSessionId);
      guardedUpdate(requestSessionId, (cache) => ({
        ...cache,
        activeWorkspaceTab: "changes",
        changeTab: {
          mode: "file",
          fileName: change.fileName,
          filePath: change.filePath,
          change,
          commitHash,
          diff:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash === commitHash
              ? cache.changeTab.diff
              : null,
          errorMessage: null,
          isLoading: true,
        },
      }));

      try {
        const diff = await readProjectWorktreeDiff({
          projectId,
          sessionId: requestSessionId,
          filePath: change.filePath,
          commitHash,
        });

        guardedUpdate(requestSessionId, (cache) => ({
          ...cache,
          changeTab:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash === commitHash &&
            cache.changeTab.isLoading &&
            !cache.changeTab.needsRehydrate
              ? {
                  ...cache.changeTab,
                  diff,
                  errorMessage: null,
                  isLoading: false,
                }
              : cache.changeTab,
        }));
      } catch (error) {
        guardedUpdate(requestSessionId, (cache) => ({
          ...cache,
          changeTab:
            isSingleFileChangeTab(cache.changeTab) &&
            cache.changeTab.filePath === change.filePath &&
            cache.changeTab.commitHash === commitHash &&
            cache.changeTab.isLoading &&
            !cache.changeTab.needsRehydrate
              ? {
                  ...cache.changeTab,
                  errorMessage: getCommandErrorMessage(error, t),
                  isLoading: false,
                }
              : cache.changeTab,
        }));
      }
    },
    [createGuardedSessionUpdater, projectId, sessionId, t],
  );

  const openCommitChanges = useCallback(
    (commit: WorkspaceCommitRecord, mode: MultiDiffViewMode) => {
      if (sessionId == null) {
        return;
      }

      const requestSessionId = sessionId;
      const generation = bumpMultiDiffGeneration(requestSessionId);

      updateSessionCache(requestSessionId, (cache) => ({
        ...cache,
        activeWorkspaceTab: "changes",
        changeTab: {
          mode: "multi",
          label: formatCommitChangeTabLabel(
            commit.shortHash,
            commit.message,
            mode === "summary"
              ? t("agentsFeature.commitChangeSummaryTabLabel")
              : null,
          ),
          commitHash: commit.hash,
          multiDiff: {
            commitHash: commit.hash,
            mode,
            files: createInitialMultiDiffFiles(commit.files),
          },
        },
      }));

      // clearSessionWorkspaceCache 与 LRU 淘汰均会递增 multiDiffGeneration，
      // 因此单一 generation 检查即可同时覆盖取消、切 Tab 与缓存清理/淘汰。
      const isCancelled = (): boolean =>
        !isCurrentMultiDiffGeneration(requestSessionId, generation);

      void runBatchedMultiDiffLoad({
        items: commit.files,
        concurrency: MULTI_DIFF_CONCURRENCY,
        isCancelled,
        loadItem: (file) =>
          loadMultiDiffPatch(
            file.filePath,
            () =>
              readProjectWorktreeDiff({
                projectId,
                sessionId: requestSessionId,
                filePath: file.filePath,
                commitHash: commit.hash,
              }),
            (error) => getCommandErrorMessage(error, t),
          ),
        onFlush: (batch) => {
          updateSessionCache(requestSessionId, (cache) => {
            // 同一 multiDiffGeneration 下 changeTab 必为当前 commitHash 的 multi 态
            const changeTab =
              cache.changeTab as SessionWorkspaceMultiDiffChangeTab;
            return {
              ...cache,
              changeTab: {
                ...changeTab,
                multiDiff: {
                  ...changeTab.multiDiff,
                  files: applyMultiDiffBatch(changeTab.multiDiff.files, batch),
                },
              },
            };
          });
        },
      });
    },
    [projectId, sessionId, updateSessionCache, t],
  );

  // 命令错误 → 侧栏文案。抽出稳定引用，使 `openFile` / `openFilePathForSession`
  // 不因尺寸变化以外的原因换身份。
  const translateError = useCallback(
    (error: unknown): string => getCommandErrorMessage(error, t),
    [t],
  );

  const openFile = useCallback(
    async (file: WorkspaceFileTreeNode) => {
      if (sessionId == null || file.kind !== "file") {
        return;
      }

      await openWorkspaceFileTab({
        projectId,
        sessionId,
        filePath: file.path,
        updateSessionCache: createGuardedSessionUpdater(sessionId),
        translateError,
      });
    },
    [createGuardedSessionUpdater, projectId, sessionId, translateError],
  );

  const { openFilePathForSession, openChangePathForSession } = useMemo(
    () => ({
      openFilePathForSession: (
        targetSessionId: number,
        filePath: string,
        readSessionId?: number | null,
      ) => {
        void openWorkspaceFileTab({
          projectId:
            scopeContextRef.current.resolveProjectIdForSession?.(
              readSessionId ?? targetSessionId,
            ) ?? scopeContextRef.current.projectId,
          sessionId: targetSessionId,
          readSessionId,
          filePath,
          updateSessionCache: createGuardedSessionUpdater(targetSessionId),
          translateError,
        });
      },
      openChangePathForSession: (
        targetSessionId: number,
        filePath: string,
        readSessionId?: number | null,
      ) => {
        bumpMultiDiffGeneration(targetSessionId);
        void openWorkspaceChangePathTab({
          projectId:
            scopeContextRef.current.resolveProjectIdForSession?.(
              readSessionId ?? targetSessionId,
            ) ?? scopeContextRef.current.projectId,
          sessionId: targetSessionId,
          readSessionId,
          filePath,
          updateSessionCache: createGuardedSessionUpdater(targetSessionId),
          translateError,
        });
      },
    }),
    [createGuardedSessionUpdater, translateError],
  );

  const {
    changesRefreshSessionId,
    changesPollIntervalMs,
    commitHistoryRefreshSessionId,
    isFileTreeRefreshActive,
  } = useSessionChangesRefreshPolicy({
    sessionId,
    isWorkspaceVisible,
    isWindowFocused,
    isSidePanelOpen,
    sidePanelTab: currentCache.sidePanelTab,
    committedChangesExpanded: currentCache.committedChangesExpanded,
    isChangesUnavailable: currentCache.isChangesUnavailable,
  });

  useConditionalPolling({
    refresh: refreshChanges,
    intervalMs: changesPollIntervalMs,
    isActive: changesRefreshSessionId !== null,
  });

  useConditionalPolling({
    refresh: refreshCommitHistory,
    intervalMs: COMMIT_HISTORY_POLL_INTERVAL_MS,
    isActive: commitHistoryRefreshSessionId !== null,
  });

  useConditionalPolling({
    refresh: refreshFileTree,
    intervalMs: FILE_TREE_POLL_INTERVAL_MS,
    isActive: isFileTreeRefreshActive,
  });

  useSessionWorkspacePayloadRehydrate({
    projectId,
    sessionId,
    isWorkspaceVisible,
    activeWorkspaceTab: currentCache.activeWorkspaceTab,
    fileTab: currentCache.fileTab,
    changeTab: currentCache.changeTab,
    createGuardedSessionUpdater,
    translateError,
    multiDiffConcurrency: MULTI_DIFF_CONCURRENCY,
  });

  const activeFileTab =
    currentCache.activeWorkspaceTab === "file" ? currentCache.fileTab : null;
  useSessionActiveFileRefresh({
    projectId,
    sessionId,
    fileTab: activeFileTab,
    enabled:
      isWorkspaceVisible &&
      sessionId != null &&
      currentCache.activeWorkspaceTab === "file" &&
      activeFileTab != null &&
      !activeFileTab.needsRehydrate,
    updateSessionCache,
    resolveErrorMessage: translateError,
  });

  const activeUncommittedChangeTab =
    currentCache.activeWorkspaceTab === "changes" &&
    isSingleFileChangeTab(currentCache.changeTab) &&
    currentCache.changeTab.commitHash == null
      ? currentCache.changeTab
      : null;
  const activeChangePresence: SessionChangePresence =
    activeUncommittedChangeTab == null || !currentCache.hasChangesDisplay
      ? "unknown"
      : currentCache.changes.some(
            (item) => item.filePath === activeUncommittedChangeTab.filePath,
          )
        ? "present"
        : "absent";
  useSessionActiveChangeRefresh({
    projectId,
    sessionId,
    changeTab: activeUncommittedChangeTab,
    enabled:
      isWorkspaceVisible &&
      sessionId != null &&
      currentCache.activeWorkspaceTab === "changes" &&
      activeUncommittedChangeTab != null &&
      !activeUncommittedChangeTab.needsRehydrate,
    changesPresence: activeChangePresence,
    updateSessionCache,
    resolveErrorMessage: translateError,
  });

  useSessionWorkspaceChangesInvalidation({
    projectId,
    sessionId,
    inFlightRequests:
      sessionId == null ? null : inFlightRequestsForSession(sessionId),
    changesRequestKey:
      changesRefreshSessionId !== null
        ? sessionWorkspaceRequestKey(
            CHANGES_REQUEST_RESOURCE,
            projectId,
            changesRefreshSessionId,
          )
        : null,
    commitHistoryRequestKey:
      commitHistoryRefreshSessionId !== null
        ? sessionWorkspaceRequestKey(
            COMMIT_HISTORY_REQUEST_RESOURCE,
            projectId,
            commitHistoryRefreshSessionId,
          )
        : null,
    refreshChanges,
    refreshCommitHistory,
  });

  const toggleUncommittedChangesExpanded = useCallback(() => {
    updateCurrentCache((cache) => ({
      ...cache,
      uncommittedChangesExpanded: !cache.uncommittedChangesExpanded,
    }));
  }, [updateCurrentCache]);

  const toggleCommittedChangesExpanded = useCallback(() => {
    updateCurrentCache((cache) => ({
      ...cache,
      committedChangesExpanded: !cache.committedChangesExpanded,
    }));
  }, [updateCurrentCache]);

  const toggleCommitExpanded = useCallback(
    (hash: string) => {
      updateCurrentCache((cache) => {
        const next = new Set(cache.expandedCommitHashes);
        if (!next.delete(hash)) next.add(hash);
        return { ...cache, expandedCommitHashes: next };
      });
    },
    [updateCurrentCache],
  );

  const setFileTreeOpenFolders = useCallback(
    (openFolders: Record<string, boolean>) => {
      updateCurrentCache((cache) => {
        const prev = cache.fileTreeOpenFolders;
        const keys = Object.keys(openFolders);
        return prev === openFolders ||
          (keys.length === Object.keys(prev).length &&
            keys.every((k) => prev[k] === openFolders[k]))
          ? cache
          : { ...cache, fileTreeOpenFolders: openFolders };
      });
    },
    [updateCurrentCache],
  );

  const fileTreeDecorations = useMemo(
    () => buildFileTreeDecorations(currentCache.changes),
    [currentCache.changes],
  );

  return useMemo(
    () => ({
      activeWorkspaceTab: currentCache.activeWorkspaceTab,
      cacheVersion,
      changeTab: currentCache.changeTab,
      changes: currentCache.changes,
      changedFileKinds: fileTreeDecorations.fileKinds,
      directoryKinds: fileTreeDecorations.directoryKinds,
      changesErrorMessage: currentCache.changesErrorMessage,
      closeWorkspaceTab,
      closeWorkspaceTabForSession,
      committedChangesExpanded: currentCache.committedChangesExpanded,
      expandedCommitHashes: currentCache.expandedCommitHashes,
      commitHistory: currentCache.commitHistory,
      isCommitFromWorktree: currentCache.isCommitFromWorktree,
      baseBranch: currentCache.baseBranch,
      hasMoreCommitHistory: currentCache.hasMoreCommitHistory,
      isLoadingMoreCommitHistory: currentCache.isLoadingMoreCommitHistory,
      loadMoreCommitHistoryErrorMessage:
        currentCache.loadMoreCommitHistoryErrorMessage,
      commitHistoryErrorMessage: currentCache.commitHistoryErrorMessage,
      fileTab: currentCache.fileTab,
      fileTree: currentCache.fileTree,
      fileTreeErrorMessage: currentCache.fileTreeErrorMessage,
      fileTreeOpenFolders: currentCache.fileTreeOpenFolders,
      loadDirectory,
      getWorkspaceTabState,
      isChangesLoading: currentCache.isChangesLoading,
      isCommitHistoryLoading: currentCache.isCommitHistoryLoading,
      isFileTreeLoading: currentCache.isFileTreeLoading,
      openChange,
      openChangePathForSession,
      openCommittedChange,
      openCommitChanges,
      openFile,
      openFilePathForSession,
      openSubagentIds: currentCache.openSubagentIds,
      openSubagentTabForSession,
      refreshCommitHistory,
      loadMoreCommitHistory,
      refreshChanges,
      selectWorkspaceTab,
      selectWorkspaceTabForSession,
      setFileTreeOpenFolders,
      setSidePanelTab,
      setSidePanelTabForSession,
      sidePanelTab: currentCache.sidePanelTab,
      toggleCommitExpanded,
      toggleCommittedChangesExpanded,
      toggleUncommittedChangesExpanded,
      uncommittedChangesExpanded: currentCache.uncommittedChangesExpanded,
    }),
    [
      cacheVersion,
      closeWorkspaceTab,
      closeWorkspaceTabForSession,
      currentCache,
      fileTreeDecorations,
      getWorkspaceTabState,
      loadDirectory,
      loadMoreCommitHistory,
      openChange,
      openChangePathForSession,
      openCommitChanges,
      openCommittedChange,
      openFile,
      openFilePathForSession,
      openSubagentTabForSession,
      refreshChanges,
      refreshCommitHistory,
      selectWorkspaceTab,
      selectWorkspaceTabForSession,
      setFileTreeOpenFolders,
      setSidePanelTab,
      setSidePanelTabForSession,
      toggleCommitExpanded,
      toggleCommittedChangesExpanded,
      toggleUncommittedChangesExpanded,
    ],
  );
}
